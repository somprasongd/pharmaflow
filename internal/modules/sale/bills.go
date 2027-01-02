package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	daysShown = 90  // when nobody says from when
	mostDays  = 366 // that one may ask for: a search reads every bill of them
)

var (
	thai       = time.FixedZone("", 7*60*60)
	billPages  = regexp.MustCompile(`^([0-9]{1,16})\.([0-9]{1,18})$`) // the moment and the number of the last bill before it
	errNoBill  = problem.New(problem.NotFound, "not_found", "ไม่พบบิลนี้")
	everyDay   = [2]pgtype.Timestamptz{{InfinityModifier: pgtype.NegativeInfinity, Valid: true}, {InfinityModifier: pgtype.Infinity, Valid: true}}
	errBadPage = problem.Wrong(problem.Field{Name: "page", Message: "เปิดหน้านี้ไม่ได้ เริ่มดูใหม่ตั้งแต่หน้าแรก"})
)

func viewerOf(ctx context.Context) viewer {
	return viewing(org.CallerOf(ctx))
}

func viewing(who org.Caller) viewer {
	return viewer{who.Actor, who.May(org.ViewCost), who.OwnBillsOnly, who.May(org.Refund), who.May(org.Sell) || who.May(org.ViewHealth), who.May(org.ViewHealth)}
}

// maySeeBills refuses who may not open bills. The contract names one right for a request, so these ask here.
func maySeeBills(ctx context.Context) error {
	if org.CallerOf(ctx).SeesBills() {
		return nil
	}
	return org.ErrForbidden
}

func (h handlers) ListBills(ctx context.Context, r saleapi.ListBillsRequestObject) (saleapi.ListBillsResponseObject, error) {
	if err := maySeeBills(ctx); err != nil {
		return nil, err
	}
	out, err := h.s.bills(ctx, viewerOf(ctx), time.Now(), r.Params)
	if err != nil {
		return nil, err
	}
	return saleapi.ListBills200JSONResponse(out), nil
}

func (h handlers) GetBill(ctx context.Context, r saleapi.GetBillRequestObject) (saleapi.GetBillResponseObject, error) {
	if err := maySeeBills(ctx); err != nil {
		return nil, err
	}
	out, err := h.s.bill(ctx, viewerOf(ctx), r.Id)
	if err != nil {
		return nil, err
	}
	return saleapi.GetBill200JSONResponse(out), nil
}

// asks is what every question about bills begins with: only what who may see, left out by the database before anything is searched, sorted or cut into pages.
func (who viewer) asks() saledb.ListBillsParams {
	ask := saledb.ListBillsParams{Shop: who.Shop, Hidden: hiddenFrom(who.seesCosts)}
	if who.onlyOwn {
		ask.OnlyOf = &who.Staff
	}
	return ask
}

// bills reads one page of the bills in the shop of who. now is when they ask.
func (s *Service) bills(ctx context.Context, who viewer, now time.Time, p saleapi.ListBillsParams) (out saleapi.BillPage, err error) {
	if p.Waiting != nil && !who.seesQueue {
		return out, org.ErrForbidden // whatever it would find
	}
	ask, barcode := who.asks(), typed(p.Barcode)
	ask.No, ask.Printed, ask.Seller, ask.Device, ask.Waiting, ask.Most = typed(p.No), typed(p.Product), p.SellerId, p.DeviceId, p.Waiting, onPage+1
	if p.Method != nil {
		if !p.Method.Valid() {
			return out, problem.Wrong(problem.Field{Name: "method", Message: "ไม่รู้จักวิธีชำระนี้"})
		}
		ask.Method = new(string(*p.Method))
	}
	if ask.Before, ask.BeforeID, err = pageAfter(p.Page); err != nil {
		return out, err
	}
	if from, to := typed(p.From), typed(p.To); ask.No != nil && ask.Printed == nil && barcode == nil && from == nil && to == nil { // the customer has an old receipt
		ask.Since, ask.Until = everyDay[0], everyDay[1]
	} else {
		first, last, err := daysOf(now, from, to)
		if err != nil {
			return out, err
		}
		ask.Since, ask.Until = pgtype.Timestamptz{Time: first, Valid: true}, pgtype.Timestamptz{Time: last.AddDate(0, 0, 1), Valid: true}
		out.From, out.To = new(first.Format(time.DateOnly)), new(last.Format(time.DateOnly))
	}
	err = s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) error {
		if barcode != nil {
			if ask.Products, err = catalog.FindProductsByBarcode(ctx, r, *barcode); err != nil || len(ask.Products) == 0 {
				out.Bills = []saleapi.BillInList{}
				return err
			}
		}
		out.Bills, _, err = listBills(ctx, r, ask, who.seesQueue)
		if len(out.Bills) > onPage {
			out.Bills = out.Bills[:onPage]
			out.Next = new(pageOf(out.Bills[onPage-1].ListedAt, out.Bills[onPage-1].BillId))
		}
		return err
	})
	return out, err
}

// pageOf names the page after what has this moment and number, for pageAfter.
func pageOf(at time.Time, id int64) string { return fmt.Sprintf("%d.%d", at.UnixMicro(), id) }

// pageAfter reads which moment and number a page comes after. Not Valid: it is the first.
func pageAfter(page *string) (before pgtype.Timestamptz, id int64, err error) {
	if page == nil {
		return before, 0, nil
	}
	at := billPages.FindStringSubmatch(*page)
	if at == nil {
		return before, 0, errBadPage
	}
	micro, _ := strconv.ParseInt(at[1], 10, 64) // the pattern lets through only what fits
	id, _ = strconv.ParseInt(at[2], 10, 64)
	return pgtype.Timestamptz{Time: time.UnixMicro(micro), Valid: true}, id, nil
}

// listBills gives the bills as a list shows them, and what each was rounded by.
func listBills(ctx context.Context, r db.Reader, ask saledb.ListBillsParams, seesQueue bool) (all []saleapi.BillInList, roundings []*int64, err error) {
	if err := db.PlanEachTime(ctx, r); err != nil {
		return nil, nil, err
	}
	rows, err := saledb.New(r).ListBills(ctx, ask)
	if err != nil {
		return nil, nil, err
	}
	devices, err := org.DeviceNames(ctx, r)
	if err != nil {
		return nil, nil, err
	}
	all, sellers := make([]saleapi.BillInList, len(rows)), map[*int64]**string{}
	for i, b := range rows {
		all[i] = saleapi.BillInList{BillId: b.ID, No: orNull(b.BillNo), Series: orNull(b.Series), ListedAt: b.ListedAt.Time, SoldAt: when(b.SoldAt), ReceivedAt: b.CreatedAt.Time, DeviceId: b.DeviceID, DeviceName: devices[b.DeviceID],
			SellerId: b.SellerID, TotalSatang: b.Total, ItemCount: b.Items, Methods: make([]*string, len(b.Methods))}
		if seesQueue {
			all[i].Check = &saleapi.BillCheck{ServerTotalSatang: b.ServerTotal, IsWaiting: b.IsWaiting, IsShort: b.IsShort && !b.IsWaiting}
		}
		for k, method := range b.Methods {
			all[i].Methods[k] = orNull(method)
		}
		sellers[b.SellerID], roundings = &all[i].SellerName, append(roundings, b.Rounding)
	}
	return all, roundings, nameEach(ctx, r, sellers)
}

// nameEach puts the name of each of these people in its place. Nil: nobody knows who.
func nameEach(ctx context.Context, r db.Reader, places map[*int64]**string) error {
	ids := []int64{}
	for id := range places {
		if id != nil {
			ids = append(ids, *id)
		}
	}
	names, err := org.NamesHere(ctx, r, ids)
	for id, place := range places {
		if id != nil {
			*place = orNull(names[*id])
		}
	}
	return err
}

// find gives one bill as a list shows it, and what it was rounded by. Of one that who may not see it says the same as of none.
func (who viewer) find(ctx context.Context, r db.Reader, id int64) (one saleapi.BillInList, rounding *int64, err error) {
	ask := who.asks()
	ask.Bill, ask.Most = &id, 1
	ask.Since, ask.Until = everyDay[0], everyDay[1]
	found, roundings, err := listBills(ctx, r, ask, who.seesQueue)
	if err != nil {
		return one, nil, err
	} else if len(found) == 0 {
		return one, nil, errNoBill
	}
	return found[0], roundings[0], nil
}

// bill reads all of one bill.
func (s *Service) bill(ctx context.Context, who viewer, id int64) (out saleapi.BillDetails, err error) {
	err = s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) error {
		if out.Bill, out.RoundingSatang, err = who.find(ctx, r, id); err != nil {
			return err
		}
		q := saledb.New(r)
		if who.seesQueue {
			reasons, err := q.BillReasons(ctx, saledb.BillReasonsParams{Shop: who.Shop, Sale: id, Hidden: hiddenFrom(who.seesCosts)})
			if err != nil {
				return err
			}
			all := make([]saleapi.BillQueueReason, len(reasons))
			for i, c := range reasons {
				all[i] = saleapi.BillQueueReason{Line: c.Position, Why: c.Why}
			}
			out.Reasons = &all
			if out.Bill.Check.IsShort {
				if out.WaitsForLots, err = waitsForLots(ctx, r, q, id); err != nil {
					return err
				}
			}
		}
		paid, err := q.BillPayments(ctx, saledb.BillPaymentsParams{Shop: who.Shop, Sale: id})
		if err != nil {
			return err
		}
		out.Payments = make([]saleapi.BillPayment, len(paid))
		confirmers := map[*int64]**string{}
		for i, p := range paid {
			out.Payments[i] = saleapi.BillPayment{Method: p.Method, Channel: p.Channel, AmountSatang: p.Amount, TenderedSatang: p.Tendered, ChangeSatang: p.Change, ConfirmerId: p.ConfirmedBy}
			confirmers[p.ConfirmedBy] = &out.Payments[i].ConfirmerName
		}
		if err := nameEach(ctx, r, confirmers); err != nil {
			return err
		}
		if who.seesCosts {
			costs, err := CostsNow(ctx, r, []int64{id})
			if err != nil {
				return err
			}
			all, parts := make([]*string, len(costs[id])), make([]saleapi.BillCostPart, len(costs[id]))
			for i, cost := range costs[id] {
				all[i], parts[i] = cost.Satang, saleapi.BillCostPart{LaterQty: cost.Later, ReturnedQty: cost.Returned}
			}
			out.Costs, out.CostParts = &all, &parts
		}
		var isPast bool
		if out.Lines, out.Asked, isPast, err = s.linesOf(ctx, r, id, out.Bill.DeviceId, out.Reasons, who.seesCosts); err != nil {
			return err
		}
		if out.HasGateReasons, err = hasReasons(ctx, r, id, isPast); err != nil {
			return err
		}
		its, err := who.sheetOf(ctx, r, id)
		if errors.Is(err, errNoPaper) {
			return nil
		}
		out.Prescription = &saleapi.PrescriptionGlance{State: its.state, Missing: int64(len(its.missing()))}
		return err
	})
	return out, err
}

// waitsForLots says whether the stock still waits for a lot of something in this bill.
func waitsForLots(ctx context.Context, r db.Reader, q *saledb.Queries, id int64) (*bool, error) {
	lines, err := q.ShortLines(ctx, saledb.ShortLinesParams{Shop: r.Actor().Shop, Sale: id})
	if err != nil {
		return nil, err
	}
	refs := make([]string, len(lines))
	for i, line := range lines {
		refs[i] = refOf(line)
	}
	all, err := stock.StillWaits(ctx, r, refs)
	waits := false
	for _, one := range all {
		waits = waits || one.IsOpen()
	}
	return &waits, err
}

// linesOf reads the lines of a bill that this device sent. reasons: why people look at it. Nil: whoever asks does not see the queue.
func (s *Service) linesOf(ctx context.Context, r db.Reader, bill, device int64, reasons *[]saleapi.BillQueueReason, seesCosts bool) (all []saleapi.BillLine, asked *saleapi.BillDetailsAsked, isPast bool, err error) {
	q, shop := saledb.New(r), r.Actor().Shop
	rows, err := q.BillLines(ctx, saledb.BillLinesParams{Shop: shop, Sale: bill})
	if err != nil {
		return nil, nil, false, err
	}
	refs := make([]string, len(rows))
	for i, l := range rows {
		refs[i] = refOf(l.ID)
	}
	took, err := stock.TookBy(ctx, r, refs)
	var said Bill // only the prices that somebody set, how much was asked and what could not be compared go out: the rest of it may name a customer
	all = make([]saleapi.BillLine, len(rows))
	barcodes := map[int]string{} // by line, of what was added at the till and is no product
	unmade := map[int]catalog.FromTill{}
	ofProduct, compared := map[int]int64{}, map[int]bool{} // by line. compared: to say of its product what it is now
	classers := map[*int64]**string{}
	for i, l := range rows { // from line 1, and none is left out
		if i == 0 && json.Unmarshal(l.Content, &said) != nil {
			said.Lines = nil
		}
		if i == 0 && said.Checked != nil {
			asked = new(saleapi.BillDetailsAsked(said.Checked.Asked))
			if l.IsDoubted || said.Checked.Asked == "" {
				asked, said.Checked.Lines = new(saleapi.BillDetailsAsked("unknown")), nil
			}
		}
		all[i] = saleapi.BillLine{Line: l.Position, Name: l.PrintedName, UnitName: l.UnitName, Qty: l.Qty, QtyBase: l.QtyBase, TotalSatang: l.Total, DiscountSatang: l.Discount, Lots: lotsOf(took[refs[i]], seesCosts)}
		if reasons != nil {
			all[i].Check = &saleapi.BillLineCheck{ServerTotalSatang: l.ServerTotal, ServerDiscountSatang: l.ServerDiscount}
			if i < len(said.Lines) && l.ProductID == nil {
				if its := said.newOf(i); its != nil && its.Barcode != nil {
					barcodes[i] = *text(its.Barcode)
				}
			}
			if in := said.unmade(i, l); in != nil {
				unmade[i] = *in
			}
			if l.ProductID != nil {
				ofProduct[i], compared[i] = *l.ProductID, l.IsOtherClass || i < len(said.Lines) && said.hasClass(i)
			}
		}
		if c := said.Checked; c != nil && i < len(c.Lines) && c.Lines[i] != nil && !slices.Contains(c.Lines[i].Gates, 6) {
			all[i].IsNotCompared = new(true)
		}
		if i < len(said.Lines) {
			all[i].SetPriceSatang = said.Lines[i].Override
			if its := said.newOf(i); its != nil && its.Drug != nil {
				all[i].ClassSaid = &saleapi.ClassSaid{LegalClass: *text(&its.Drug.Class), SaidAt: pastOf(its.Drug.At, l.CreatedAt.Time)}
				if its.Drug.By != nil && slices.Contains(l.Parties, *its.Drug.By) { // else that number is of somebody else since a restore
					classers[new(*its.Drug.By)] = &all[i].ClassSaid.SaidBy // two lines may be of one product
				}
			}
		}
	}
	if len(barcodes) > 0 && err == nil {
		var called map[string]catalog.Called
		called, err = catalog.CalledByBarcode(ctx, r, slices.Collect(maps.Values(barcodes)))
		for i, barcode := range barcodes {
			if its, is := called[barcode]; is {
				all[i].Check.HasBarcode, all[i].Check.KindNow, all[i].Check.LegalClassNow = &its.Name, its.Kind, its.LegalClass
			}
		}
	}
	if len(ofProduct) > 0 && err == nil {
		var called map[int64]catalog.Called
		called, err = catalog.CalledNow(ctx, r, slices.Collect(maps.Values(ofProduct)))
		for i, product := range ofProduct {
			if all[i].Check.BarcodeOfDrug = called[product].BarcodeOf; compared[i] {
				all[i].Check.KindNow, all[i].Check.LegalClassNow = called[product].Kind, called[product].LegalClass
			}
		}
	}
	if len(unmade) > 0 && err == nil {
		err = s.tellUnmade(ctx, r, device, said, unmade, all)
	}
	if err == nil {
		err = nameEach(ctx, r, classers)
	}
	return all, asked, said.isPastHealth(), err
}

// lotsOf is what a line took. What filled the rest of it since is only for who sees costs (test/scenarios/BUY-04.md, S31).
func lotsOf(took []stock.Took, seesCosts bool) []saleapi.BillLot {
	all := []saleapi.BillLot{}
	for _, t := range took {
		if t.IsLater && !seesCosts {
			continue
		}
		one := saleapi.BillLot{LotId: t.Lot.ID, LotNo: t.Lot.LotNo, ExpiresOn: t.Lot.Expires, IsCorrected: t.Lot.IsCorrected, Qty: t.Qty}
		if t.IsLater {
			one.FilledAt = &t.At
		}
		if c := t.Change; c != nil {
			one.Change = &saleapi.BillLotChange{TakenAt: t.At, CorrectedAt: c.At}
			if c.Was != nil {
				one.Change.Was = &saleapi.BillLotWas{LotNo: c.Was.LotNo, ExpiresOn: c.Was.Expires}
			}
		}
		all = append(all, one)
	}
	return all
}

// daysOf gives the first and the last day to look at, each as when it begins in Thailand.
func daysOf(now time.Time, from, to *string) (first, last time.Time, err error) {
	y, m, d := now.In(thai).Date()
	last = time.Date(y, m, d, 0, 0, 0, 0, thai)
	read := func(name string, said *string, day *time.Time) {
		if said == nil || err != nil {
			return
		}
		at, isDay := moment(time.DateOnly, *said)
		if !isDay {
			err = problem.Wrong(problem.Field{Name: name, Message: "ไม่ใช่วันที่ ใช้ปี ค.ศ. เช่น 2026-12-31"})
			return
		}
		*day = time.Date(at.Year(), at.Month(), at.Day(), 0, 0, 0, 0, thai)
	}
	read("to", to, &last)
	first = last.AddDate(0, 0, 1-daysShown)
	read("from", from, &first)
	if err == nil && first.After(last) {
		err = problem.Wrong(problem.Field{Name: "from", Message: "วันแรกอยู่หลังวันสุดท้าย"})
	} else if err == nil && first.AddDate(0, 0, mostDays).Compare(last) <= 0 {
		err = problem.Wrong(problem.Field{Name: "from", Message: fmt.Sprintf("ดูได้ครั้งละไม่เกิน %d วัน", mostDays)})
	}
	return first, last, err
}

// typed is what somebody looks for. Nil: nothing.
func typed(said *string) *string {
	if said == nil {
		return nil
	}
	return orNull(strings.TrimSpace(*text(new(strings.ReplaceAll(*said, "\x00", "\uFFFD"))))) // no column has either, so it finds nothing
}
