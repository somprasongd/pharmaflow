package sale

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

const (
	longestNumber = 100                 // of a bill. The database has the same limit
	fastClock     = 5 * time.Minute     // a device may be ahead of the server, or go back between two bills, by so much and nobody has to look
	longestHeld   = 30 * 24 * time.Hour // a bill that waited longer than this before it came is looked at. Nothing says that a device cannot keep one for longer: the 30 days of docs/design/06-offline-printing.md section 2 begin when the server has it
)

// Record keeps a bill that the device of tx made, and takes its goods from the stock, all in the transaction of the caller.
// event is the event_id that the device gave the bill. An error is never about what the bill says: the caller has to try
// again, and must not tell the device that the bill was refused. Of a bill with NewProducts the caller has said productsAdded with audit.Do. Locks: the device, the products, and then the stock.
func (s *Service) Record(ctx context.Context, tx *db.Tx, event [16]byte, b Bill, with SoldWith) (Recorded, error) {
	return s.record(ctx, tx, event, b, with, proof{})
}

func (s *Service) record(ctx context.Context, tx *db.Tx, event [16]byte, b Bill, with SoldWith, by proof) (Recorded, error) {
	content, err := json.Marshal(b)
	if err != nil {
		return Recorded{}, err
	}
	q, shop, device, id := saledb.New(tx), tx.Actor().Shop, tx.Actor().Device, pgtype.UUID{Bytes: event, Valid: true}
	if err := q.LockDevice(ctx, saledb.LockDeviceParams{Shop: shop, Device: device}); err != nil {
		return Recorded{}, err
	}
	now, no := time.Now(), []rune(*text(&b.No))
	at, isMoment := moment(time.RFC3339, b.SoldAt)
	before, err := with.before(ctx, tx)
	if err != nil {
		return Recorded{}, err
	}
	others, err := strangers(ctx, tx, before, content)
	if err != nil {
		return Recorded{}, err
	}
	seller, isStranger := b.Seller, b.Seller != nil && slices.Contains(others, *b.Seller)
	if isStranger {
		seller = nil
	}
	parties, isAll := by.parties(others, content)
	added, err := q.AddBill(ctx, saledb.AddBillParams{Event: id, Content: content, Parties: parties, HasAllParties: isAll, BillNo: string(no[:min(len(no), longestNumber)]), SoldAt: pgtype.Timestamptz{Time: at, Valid: isMoment}, Seller: seller, Total: b.Total, Rounding: b.Rounding,
		ShopName: text(b.Shop.Name), LegalName: text(b.Shop.LegalName), AddressShort: text(b.Shop.AddressShort), TaxAddress: text(b.Shop.TaxAddress), Phone: text(b.Shop.Phone), LicenseNo: text(b.Shop.LicenseNo),
		TaxID: text(b.Shop.TaxID), TaxBranch: text(b.Shop.TaxBranch), VatRegistered: b.Shop.VATRegistered, VatRate: b.Shop.VATRate})
	if db.NoRow(err) {
		return again(ctx, tx, id, content, others, by)
	} else if err != nil {
		return Recorded{}, err
	}

	bill, checks := added.ID, saledb.AddChecksParams{Sale: added.ID}
	add := func(is bool, line int64, why string) { // line 0: the whole bill
		if is {
			checks.Lines, checks.Whys = append(checks.Lines, line), append(checks.Whys, why)
		}
	}
	add(len(no) == 0 || len(no) > longestNumber, 0, NumberWrong)
	add(added.IsNumberUsed && len(no) > 0, 0, NumberUsed)
	add(!isMoment || at.After(now.Add(fastClock)), 0, SoldAtWrong)
	add(b.Seller == nil, 0, SellerUnknown)
	add(isStranger, 0, SellerNotHere) // lookAgain does not look when nobody knows when it was sold
	add(b.Total == nil, 0, TotalUnknown)
	add(b.sum() == nil, 0, NotPaid)
	add(len(b.Lines) == 0, 0, NoLines)
	for _, p := range b.paid() {
		row := p.row(bill)
		if b.Payments == nil {
			row.Amount = p.Amount // a bill from before is as it always was, right or wrong
		}
		if who := p.confirmer(); who != nil && slices.Contains(others, *who) {
			row.ConfirmedBy = nil
			add(!b.isSeller(*who), 0, ConfirmerNotHere) // as with the seller
		}
		if err := q.AddPayment(ctx, row); err != nil {
			return Recorded{}, err
		}
	}

	if err := keepCustomers(ctx, tx, bill, b); err != nil {
		return Recorded{}, err
	}

	products := []int64{}
	for _, l := range b.Lines {
		products = append(products, l.Product)
	}
	units, err := catalog.KeepUnits(ctx, tx, products)
	if err != nil {
		return Recorded{}, err
	}
	var other renumbered
	if before != nil {
		if other, err = goodsAfter(ctx, tx, *before, b); err != nil {
			return Recorded{}, err
		}
		units = other.known(units)
	}
	by.isRestored = before != nil
	news, err := s.addProducts(ctx, tx, b, units, now, others, by)
	if err != nil {
		return Recorded{}, err
	}
	b = news.Bill
	if news.main, news.units, err = asMain(ctx, tx, b, news.units); err != nil {
		return Recorded{}, err
	}
	units = news.units
	goods, lines := []stock.Sale{}, []int64{} // of each of the goods
	ids := []int64{0}                         // of the whole bill, and then of each line
	for i, l := range b.Lines {
		one := saledb.AddLineParams{Sale: bill, Position: int32(i + 1), Name: *text(&l.Name), UnitName: *text(&l.UnitName), Factor: l.Factor, Qty: l.Qty, Total: l.Total, Discount: l.Discount}
		its := news.main.Lines[i]
		if slices.ContainsFunc(units, func(u catalog.Unit) bool { return u.Product == its.Product }) {
			one.Product = &its.Product
		}
		one.QtyBase = inBase(its.Qty, its.Factor)
		line, err := q.AddLine(ctx, one)
		if err != nil {
			return Recorded{}, err
		}
		ids = append(ids, line)
		isOther := other.has(news.sent.Lines[i])
		add(isOther, line, GoodsOther)
		add(!isOther && one.Product == nil, line, ProductUnknown)
		add(!isOther && one.Product != nil && !isUnitOf(units, l), line, UnitOther)
		add(one.QtyBase == nil, line, QtyWrong)
		add(l.Total == nil, line, TotalUnknown)
		if _, isDay := moment(time.DateOnly, *cmp.Or(l.OnBox, new(""))); l.OnBox != nil && !isDay {
			add(true, line, OnBoxWrong)
			l.OnBox = nil
		}
		if !isOther && one.Product != nil && one.QtyBase != nil {
			picked, isRight := fit(l.Picked, *one.QtyBase)
			add(!isRight, line, PickedWrong)
			goods, lines = append(goods, stock.Sale{Ref: refOf(line), Product: its.Product, Qty: *one.QtyBase, Picked: picked, OnBox: l.OnBox}), append(lines, line)
		}
	}
	soldAt := at
	if !isMoment || at.After(now) { // a day that is still to come would make good lots look expired
		at = now
	}
	taken, err := s.stock.Take(ctx, tx, at, goods)
	if err != nil {
		return Recorded{}, err
	}
	for i, t := range taken {
		for _, lot := range t.Lots {
			if err := q.AddLineLot(ctx, saledb.AddLineLotParams{Line: lines[i], Lot: lot.Lot, Qty: lot.Qty, UnitCost: lot.Cost}); err != nil {
				return Recorded{}, err
			}
			add(lot.Look != "", lines[i], string(lot.Look))
		}
		for _, lacks := range t.Backorders {
			add(true, lines[i], string(lacks.Why))
		}
	}
	doubts, err := stock.Doubts(ctx, tx, at, goods, taken)
	if err != nil {
		return Recorded{}, err
	}
	for i, looks := range doubts {
		needs := slices.ContainsFunc(units, func(u catalog.Unit) bool { return u.Product == goods[i].Product && u.NeedsExpiry })
		for _, look := range looks {
			add(look != stock.LotDayUnknown || needs, lines[i], string(look))
		}
	}
	costs, err := CostsNow(ctx, tx, []int64{bill})
	if err != nil {
		return Recorded{}, err
	}
	news.paper = ofPaper(b, id, by.paper)
	asks, over, made := append(said(b), news.asks...), ofSetPrices(b), sums{}
	asks = addTo(asks, news.paper.why != "", 0, news.paper.why)
	if isMoment && !soldAt.After(now.Add(fastClock)) {
		more, err := lookAgain(ctx, tx, id, at, news, others)
		if err != nil {
			return Recorded{}, err
		}
		asks = append(asks, more.asks...)
		if more.needsDuty && by.duty != nil {
			of, err := by.ofDuty(ctx, tx, more.who)
			if err != nil {
				return Recorded{}, err
			}
			asks = append(asks, of...)
		}
		priced := saledb.AddPricedParams{Sale: bill, Lines: make([]int64, len(more.sums.lines)), Totals: more.sums.totals, Discounts: more.sums.shares, IsWhole: more.sums.isWhole}
		for i, line := range more.sums.lines {
			priced.Lines[i] = ids[line]
		}
		if err := q.AddPriced(ctx, priced); err != nil {
			return Recorded{}, err
		}
		over, made = more.given, more.sums
	}
	review := saledb.AddReviewsParams{Sale: bill}
	texts := []string{}
	for _, cost := range costs[bill] {
		texts = append(texts, *cmp.Or(cost.Satang, new("")))
	}
	list := func(topic saleapi.OwnerListTopic, all []given) {
		for _, g := range all {
			by := amount(g.by)
			if slices.Contains(others, by) {
				by = 0 // not whom the bill means
			}
			review.Topics, review.Lines, review.Staff, review.Amounts = append(review.Topics, string(topic)), append(review.Lines, ids[g.line]), append(review.Staff, by), append(review.Amounts, amount(g.satang))
		}
	}
	list(saleapi.Discount, over)
	list(saleapi.InDate, ofInDate(b))
	list(saleapi.BelowCost, ofCosts(news.main, texts, made))
	list(saleapi.NewProduct, news.list)
	if err := q.AddReviews(ctx, review); err != nil {
		return Recorded{}, err
	}
	for _, c := range asks {
		if why, is := unsure[c.why]; is && before != nil {
			c.why = why
		}
		add(true, ids[c.line], c.why)
	}
	if err := q.AddChecks(ctx, checks); err != nil {
		return Recorded{}, err
	}
	out, err := read(ctx, tx, bill)
	out.isNew, out.others, out.hasApproval, out.byClassPIN = true, others, len(b.Approvals) > 0, b.linesByClassPIN()
	return out, err
}

// refOf is what the stock calls a line of a bill.
func refOf(line int64) string { return fmt.Sprint(refOfLine, line) }

const refOfLine = "sale.sale_line:"

// again answers for an event that this shop has already, and keeps what came now when it is not the same bill.
func again(ctx context.Context, tx *db.Tx, event pgtype.UUID, content []byte, others []int64, by proof) (Recorded, error) {
	q := saledb.New(tx)
	was, err := q.FindBill(ctx, saledb.FindBillParams{Shop: tx.Actor().Shop, Event: event})
	if err != nil {
		return Recorded{}, err
	}
	first, isOther, err := isOtherThanKept(was.Content, was.First, content)
	if err != nil {
		return Recorded{}, err
	}
	if isOther {
		parties, isAll := by.parties(others, content)
		if err := q.AddOther(ctx, saledb.AddOtherParams{Sale: was.ID, Content: content, Parties: parties, HasAllParties: isAll}); err != nil {
			return Recorded{}, err
		}
	}
	out, err := read(ctx, tx, was.ID)
	out.IsOther, out.others, out.hasApproval, out.byClassPIN = isOther, others, len(first.Approvals) > 0, first.linesByClassPIN()
	return out, err
}

// isOtherThanKept is the one rule for whether content is another bill than the one that is here. was: its content. said: all that came first, when that was more than a Bill could hold then, or nil.
func isOtherThanKept(was, said, content []byte) (first Bill, isOther bool, err error) {
	first, isOther, err = isOtherBill(was, content)
	return first, isOther && (said == nil || isOtherThanSaid(said, content)), err
}

// isOtherBill compares two contents as this program reads them, which may know more fields than the one that kept the first.
func isOtherBill(was, content []byte) (first Bill, isOther bool, err error) {
	var now Bill
	err = errors.Join(json.Unmarshal(was, &first), json.Unmarshal(content, &now))
	return first, !reflect.DeepEqual(first, now), err
}

// isOtherThanSaid is isOtherBill with all that came first. The program of then may have had no field for some of it that this one has, such as
// whom the bill is for, and then its content lacks that. What no field holds now either is for isSame.
func isOtherThanSaid(first, content []byte) bool {
	said, why := understand(tidy(first))
	whole, _ := json.Marshal(said) // of numbers and texts, which cannot fail
	_, isOther, err := isOtherBill(whole, content)
	return isOther || err != nil || why != "" && why != UnknownFields
}

func read(ctx context.Context, r db.Reader, bill int64) (Recorded, error) {
	q, out := saledb.New(r), Recorded{ID: bill}
	costs, err := CostsNow(ctx, r, []int64{bill})
	if err != nil {
		return out, err
	}
	for _, cost := range costs[bill] {
		out.Costs = append(out.Costs, cost.Satang)
	}
	checks, err := q.ListChecks(ctx, saledb.ListChecksParams{Shop: r.Actor().Shop, Sale: bill})
	for _, c := range checks {
		if c.Why == BelowCost {
			out.Below = append(out.Below, c.Line)
		} else {
			out.Checks = append(out.Checks, Check(c))
		}
	}
	return out, err
}

// fit gives the stock lots that make up qty, whatever the seller typed, and only lots that the seller named: which one a
// customer got matters when it is recalled. The last one gets what is missing, and if it has too few that is a backorder of
// that lot. Not right: they do not make up qty, or a lot comes twice.
func fit(picked []Picked, qty int32) (all []stock.Picked, isRight bool) {
	isRight = true
	for i, p := range picked {
		some := max(0, min(p.Qty, qty))
		if i == len(picked)-1 {
			some = qty
		}
		at := slices.IndexFunc(all, func(one stock.Picked) bool { return one.Lot == p.Lot })
		isRight = isRight && some == p.Qty && some > 0 && at < 0
		if qty -= some; at >= 0 {
			all[at].Qty += some
		} else if some > 0 {
			all = append(all, stock.Picked{Lot: p.Lot, Qty: some})
		}
	}
	return all, isRight
}

// moment reads a time or a day of a device. The years are those that the stock takes for a lot, so not a Buddhist one.
func moment(layout, said string) (time.Time, bool) {
	at, err := time.Parse(layout, said)
	return at, err == nil && at.Year() >= 2000 && at.Year() < 2400
}

// text is what a column can hold: PostgreSQL refuses two things that a text of Go may have. The content has all of it.
func text(s *string) *string {
	if s == nil {
		return nil
	}
	return new(strings.ToValidUTF8(strings.ReplaceAll(*s, "\x00", ""), "\uFFFD"))
}
