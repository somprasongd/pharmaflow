package stock

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const backordersOnPage = 50

var errBackorderPage = problem.Wrong(problem.Field{Name: "page", Message: "เปิดหน้านี้ไม่ได้ เริ่มดูใหม่ตั้งแต่หน้าแรก"})

// whys are in the order in which the first one that is true is told, as BackorderWhy in openapi.yaml.
var whys = []stockapi.BackorderWhy{stockapi.BackorderWhyMerged, stockapi.BackorderWhyNotReceived, stockapi.BackorderWhyOnlyHeld, stockapi.BackorderWhyUndoneByHand, stockapi.BackorderWhyNamedOtherLot, stockapi.BackorderWhyNamedLotWasHeld, stockapi.BackorderWhyBoxDayDiffers, stockapi.BackorderWhyLotDayUnknown,
	stockapi.BackorderWhyExpiredBeforeSale, stockapi.BackorderWhyReceivedAfterSale, stockapi.BackorderWhyNotEnough, stockapi.BackorderWhyFitsNow}

// Bills gives the bill of each of these lines of bills, by Sale.Ref: nothing of one that the caller of the request may not open.
type Bills func(ctx context.Context, r db.Reader, refs []string) (map[string]Bill, error)

type Bill struct {
	ID int64
	No *string // nil: not known
}

// Naming is the service that also tells which bill a backorder is of. Bills belong to a module that this one does not know.
func (s *Service) Naming(bills Bills) *Service {
	return &Service{s.db, s.returns, s.sources, bills, s.back, s.receipts}
}

// waitingOne is a backorder, and why it still is one.
type waitingOne struct {
	stockdb.WaitingForRow
	why  stockapi.BackorderWhy
	fits int32                 // so many would be filled now, if all that was sold before it came first
	lots []stockdb.LotsHereRow // with how many of what waits are in each
}

// waitingNow gives all that waits of these products, what was sold first in front. It reads as often for one as for a thousand.
func waitingNow(ctx context.Context, r db.Reader, products []int64) ([]waitingOne, error) {
	units, err := catalog.UnitsOf(ctx, r, products)
	if err != nil {
		return nil, err
	}
	own, merged, mains := []int64{}, []catalog.Merged{}, []int64{}
	for _, product := range products {
		main, factor := mainOf(product, units)
		if mains = append(mains, main); main == product {
			own = append(own, product)
		} else {
			merged = append(merged, catalog.Merged{Product: product, Into: main, Factor: factor})
		}
	}
	waiting, err := waitingFor(ctx, r, own, merged)
	if err != nil || len(waiting) == 0 {
		return nil, err
	}
	here, err := stockdb.New(r).LotsHere(ctx, stockdb.LotsHereParams{Shop: r.Actor().Shop, Products: mains})
	if err != nil {
		return nil, err
	}
	lots, toShare, given := map[int64][]stockdb.LotsHereRow{}, []stockdb.LotsToFillRow{}, map[int64]int32{}
	for _, l := range here {
		lots[l.ProductID], toShare = append(lots[l.ProductID], l), append(toShare, toFill(l))
	}
	share(waiting, toShare, fits, func(b stockdb.WaitingForRow, _ int64, qty int32) { given[b.ID] += qty })
	all := make([]waitingOne, len(waiting))
	for i, b := range waiting {
		one := waitingOne{WaitingForRow: b, fits: given[b.ID], why: stockapi.BackorderWhyMerged}
		if isHere := len(lots[b.ProductID]) > 0; isHere || b.ProductID == b.OwnID {
			one.lots = slices.DeleteFunc(slices.Clone(lots[b.ProductID]), func(l stockdb.LotsHereRow) bool { return l.Qty == 0 })
			for n := range one.lots {
				one.lots[n].Qty = canFill(b, one.lots[n].ID, one.lots[n].Qty)
			}
			one.why = whyWaiting(one, isHere)
		}
		all[i] = one
	}
	return all, nil
}

// whyWaiting is not for goods that are merged when nothing of the main product is here. Each reason leaves the lots that it is not true of, so the lot that comes furthest says what stands in the way. isHere: also when nothing may be sold.
func whyWaiting(b waitingOne, isHere bool) stockapi.BackorderWhy {
	if len(b.lots) == 0 && isHere {
		return stockapi.BackorderWhyOnlyHeld
	}
	furthest := stockapi.BackorderWhyNotReceived
	for _, l := range b.lots {
		why := stockapi.BackorderWhy(unfit(b.WaitingForRow, toFill(l)))
		if why == "" && b.fits < b.Qty {
			return stockapi.BackorderWhyNotEnough
		} else if why == "" {
			return stockapi.BackorderWhyFitsNow
		}
		if slices.Index(whys, why) > slices.Index(whys, furthest) {
			furthest = why
		}
	}
	return furthest
}

func toFill(l stockdb.LotsHereRow) stockdb.LotsToFillRow {
	return stockdb.LotsToFillRow{ID: l.ID, ProductID: l.ProductID, LotNo: l.LotNo, Expires: l.Expires, ReceivedOn: l.ReceivedOn, Qty: l.Qty}
}

// told is as the API says it.
func (s *Service) told(ctx context.Context, r db.Reader, all []waitingOne) ([]stockapi.Backorder, error) {
	products, refs, bills := []int64{}, []string{}, map[string]Bill{}
	for _, b := range all {
		products, refs = append(products, b.OwnID, b.ProductID), append(refs, b.Ref)
	}
	shelf, err := catalog.OnShelf(ctx, r, products)
	if err != nil {
		return nil, err
	}
	if s.bills != nil && len(refs) > 0 {
		if bills, err = s.bills(ctx, r, refs); err != nil {
			return nil, err
		}
	}
	out := make([]stockapi.Backorder, len(all))
	for i, b := range all {
		product, ok := shelf[b.OwnID]
		if !ok { // one that is left out would look as if nothing waited
			return nil, fmt.Errorf("stock: nobody knows product %d of backorder %d", b.OwnID, b.ID)
		}
		out[i] = stockapi.Backorder{Id: b.ID, ProductId: b.OwnID, TradeName: product.TradeName, StrengthText: product.Strength, BaseUnit: product.BaseUnit, Qty: b.Qty, SoldAt: b.SoldAt.Time, BoxExpiresOn: known(b.OnBox), Why: b.why}
		out[i].Main = asMain(b.OwnID, b.ProductID, shelf, b.Qty, b.Factor)
		if bill, is := bills[b.Ref]; is {
			out[i].Bill = &stockapi.BackorderBill{BillId: bill.ID, BillNo: bill.No}
		}
	}
	return out, nil
}

// asMain says how much qty of a product is of the one that its lots are of. Nil: it is the same one.
func asMain(own, main int64, shelf map[int64]catalog.Shelved, qty, factor int32) *stockapi.BackorderMain {
	its, is := shelf[main]
	if own == main || !is {
		return nil
	}
	return &stockapi.BackorderMain{TradeName: its.TradeName, StrengthText: its.Strength, BaseUnit: its.BaseUnit, Qty: int64(qty) * int64(factor)}
}

// backorders reads one page. A page is named after the last one before it and when that was sold, so it goes on from there also when that one was filled since.
func (s *Service) backorders(ctx context.Context, who db.Actor, p stockapi.ListBackordersParams) (out stockapi.BackorderPage, err error) {
	var after, id int64
	if p.Page != nil {
		if _, err := fmt.Sscanf(*p.Page, "%d.%d", &after, &id); err != nil || *p.Page != backordersAfter(after, id) {
			return out, errBackorderPage
		}
	}
	if p.Why != nil && !p.Why.Valid() {
		return out, problem.Wrong(problem.Field{Name: "why", Message: "ไม่รู้จักเหตุนี้"})
	}
	out.Counts = []stockapi.BackorderCount{}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		products, err := stockdb.New(r).WaitingProducts(ctx, who.Shop)
		if err != nil {
			return err
		}
		if p.Q != nil {
			if products, err = called(ctx, r, products, *p.Q); err != nil {
				return err
			}
		}
		all, err := waitingNow(ctx, r, products)
		if err != nil {
			return err
		}
		counts, page := map[stockapi.BackorderWhy]int32{}, []waitingOne{}
		for _, b := range all {
			counts[b.why]++
			at := b.SoldAt.Time.UnixMicro()
			if (p.Why == nil || *p.Why == b.why) && (p.Page == nil || at > after || at == after && b.ID > id) {
				page = append(page, b)
			}
		}
		for _, why := range whys {
			if counts[why] > 0 {
				out.Counts = append(out.Counts, stockapi.BackorderCount{Why: why, Count: counts[why]})
			}
		}
		if len(page) > backordersOnPage {
			page = page[:backordersOnPage]
			last := page[backordersOnPage-1]
			out.Next = new(backordersAfter(last.SoldAt.Time.UnixMicro(), last.ID))
		}
		out.Backorders, err = s.told(ctx, r, page)
		return err
	})
	return out, err
}

func backordersAfter(at, id int64) string { return fmt.Sprintf("%d.%d", at, id) }

// CountBackorders is how many wait since before today, and how many of today have goods here that somebody could choose. Without the others of today, as their receipt may
// only not be typed yet.
func CountBackorders(ctx context.Context, r db.Reader) (n int64, err error) {
	products, err := stockdb.New(r).WaitingProducts(ctx, r.Actor().Shop)
	if err != nil {
		return 0, err
	}
	today, err := org.Today(ctx, r)
	if err != nil {
		return 0, err
	}
	all, err := waitingNow(ctx, r, products)
	for _, b := range all {
		if b.SoldOn < today || len(b.lots) > 0 && (b.why != stockapi.BackorderWhyNotEnough || b.fits > 0) {
			n++
		}
	}
	return n, err
}

// productOf is of a backorder of the shop of r.
func productOf(ctx context.Context, r db.Reader, id int64) ([]int64, error) {
	rows, err := stockdb.New(r).ReadBackorder(ctx, stockdb.ReadBackorderParams{Shop: r.Actor().Shop, ID: id})
	if err != nil {
		return nil, err
	} else if len(rows) == 0 {
		return nil, ErrNoBackorder
	}
	return []int64{rows[0].ProductID}, nil
}

// waitingBy is one of waitingNow.
func waitingBy(ctx context.Context, r db.Reader, products []int64, id int64) (waitingOne, error) {
	all, err := waitingNow(ctx, r, products)
	if err != nil {
		return waitingOne{}, err
	}
	i := slices.IndexFunc(all, func(b waitingOne) bool { return b.ID == id })
	if i < 0 {
		return waitingOne{}, ErrFilled
	}
	return all[i], nil
}

func (s *Service) backorderLots(ctx context.Context, who db.Actor, id int64) (out stockapi.BackorderLots, err error) {
	out.Lots = []stockapi.BackorderLot{}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		products, err := productOf(ctx, r, id)
		if err != nil {
			return err
		}
		b, err := waitingBy(ctx, r, products, id)
		if err != nil {
			return err
		}
		all, err := s.told(ctx, r, []waitingOne{b})
		if err != nil {
			return err
		}
		out.Backorder = all[0]
		for _, l := range b.lots {
			if l.Qty == 0 { // less than one of what waits
				continue
			}
			out.Lots = append(out.Lots, stockapi.BackorderLot{LotId: l.ID, LotNo: known(l.LotNo), ExpiresOn: known(l.Expires), IsExpired: l.IsExpired, ReceivedOn: known(l.SaidReceivedOn), RecordedOn: l.RecordedOn, Qty: l.Qty, Unfit: unfitOf(b, l)})
		}
		return nil
	})
	return out, err
}

// unfitOf is never null in JSON.
func unfitOf(b waitingOne, l stockdb.LotsHereRow) []stockapi.LotUnfit {
	all := []stockapi.LotUnfit{}
	for _, why := range unfits(b.WaitingForRow, toFill(l)) {
		all = append(all, stockapi.LotUnfit(why))
	}
	return all
}

// notFilled is a refusal that says how it is now.
type notFilled struct{ stockapi.BackorderConflict }

func (e *notFilled) Error() string { return "stock: " + e.Code }

func refuses(code, message string) *notFilled {
	return &notFilled{stockapi.BackorderConflict{Code: code, Message: message}}
}

// fillByHand fills a backorder from the lot that somebody chose. Locks: the caller, the product in the catalog, its stock and that of the one that it counts as, and then the lot.
func (s *Service) fillByHand(ctx context.Context, who db.Actor, id int64, event [16]byte, in stockapi.BackorderFillRequest) (out stockapi.BackorderFilled, err error) {
	key, seen := pgtype.UUID{Bytes: event, Valid: true}, []string{}
	wrong := []problem.Field{}
	if in.Qty < 1 {
		wrong = append(wrong, problem.Field{Name: "qty", Message: "ใส่จำนวนตั้งแต่ 1 ขึ้นไป"})
	}
	for _, why := range in.Unfit {
		if seen = append(seen, string(why)); !why.Valid() {
			wrong = append(wrong, problem.Field{Name: "unfit", Message: "ไม่รู้จักเหตุนี้"})
		}
	}
	slices.Sort(seen)
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ReceiveGoods); err != nil {
			return err
		}
		products, err := productOf(ctx, tx, id)
		if err != nil {
			return err
		} else if len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		units, err := catalog.KeepUnits(ctx, tx, products) // nobody merges or splits it now
		if err != nil {
			return err
		}
		main, _ := mainOf(products[0], units)
		if err := Lock(ctx, tx, []int64{products[0], main}); err != nil {
			return err
		}
		q := stockdb.New(tx)
		reused := refuses("request_reused", "คำขอนี้ซ้ำกับการเลือกล็อตอื่น ยังไม่ได้บันทึก โหลดหน้าใหม่แล้วลองอีกครั้ง")
		if was, err := q.FindBackorderFill(ctx, stockdb.FindBackorderFillParams{Shop: who.Shop, Event: key}); err == nil {
			if was.BackorderID != id || was.LotID != in.LotId || was.Qty != in.Qty || !slices.Equal(was.Unfit, seen) {
				return reused
			} else if was.Undone { // as when the receipt of the lot was voided. To say that it is filled would not be true
				no := refuses("fill_undone", fmt.Sprintf("การเลือกล็อตนี้บันทึกไปแล้วแต่ถูกถอนในภายหลัง ตอนนี้ยังค้าง %d ไม่ได้ตัดซ้ำ โหลดหน้าใหม่แล้วดูอีกครั้ง", was.Waits))
				no.Available = &was.Waits
				return no
			}
			out, err = s.filledByHand(ctx, tx, in.LotId, was.ID, was.CreatedAt.Time)
			return err
		} else if !db.NoRow(err) {
			return err
		} else if in.StaffId != who.Staff { // who works here now sends again what somebody else asked for
			return refuses("asked_before", "คำขอนี้เลิกใช้แล้ว เพราะมีคนอื่นใช้เครื่องต่อ ยังไม่ได้บันทึก โหลดหน้าใหม่แล้วเลือกล็อตอีกครั้ง")
		}
		if err := q.LockLots(ctx, stockdb.LockLotsParams{Shop: who.Shop, Lots: []int64{in.LotId}}); err != nil { // nobody changes its last day now
			return err
		}
		if err := s.mayFill(ctx, tx, products, id, in, seen); err != nil {
			return err
		}
		added, err := q.AddBackorderFill(ctx, stockdb.AddBackorderFillParams{Event: key, Backorder: id, Lot: in.LotId, Qty: in.Qty, Unfit: seen})
		if db.NoRow(err) { // of another product, at the same moment
			return reused
		} else if err != nil {
			return err
		}
		if _, err = s.FillBackorder(ctx, tx, Fill{Backorder: id, By: fillRef(added.ID), Lot: in.LotId, Qty: in.Qty}); err != nil {
			return err
		}
		out, err = s.filledByHand(ctx, tx, in.LotId, added.ID, added.CreatedAt.Time)
		return err
	})
	return out, err
}

// filledByHand is the answer to who chose a lot, also when they ask again.
func (s *Service) filledByHand(ctx context.Context, tx *db.Tx, lot, fill int64, at time.Time) (stockapi.BackorderFilled, error) {
	of, err := stockdb.New(tx).ProductsOfLots(ctx, stockdb.ProductsOfLotsParams{Shop: tx.Actor().Shop, Lots: []int64{lot}})
	if err != nil || len(of) == 0 {
		return stockapi.BackorderFilled{}, err
	}
	apart, err := ToKeepApart(ctx, tx, []int64{of[0].ProductID}, []string{fillRef(fill)}, s.sources)
	return stockapi.BackorderFilled{FillId: fill, At: at, ToKeepApart: apart[of[0].ProductID]}, err
}

// mayFill says how it is now when that is not what somebody saw. seen: what they accept, sorted.
func (s *Service) mayFill(ctx context.Context, tx *db.Tx, products []int64, id int64, in stockapi.BackorderFillRequest, seen []string) error {
	b, err := waitingBy(ctx, tx, products, id)
	if err != nil && !errors.Is(err, ErrFilled) {
		return err
	} else if b.why == stockapi.BackorderWhyMerged {
		return refuses("backorder_merged", "สินค้านี้รวมเข้ากับสินค้าอื่นแล้ว ยังเลือกล็อตไม่ได้")
	} else if in.Qty > b.Qty { // also when nothing waits
		no := refuses(ErrFilled.Code, ErrFilled.Message)
		no.Available = &b.Qty
		return no
	}
	of, err := stockdb.New(tx).ProductsOfLots(ctx, stockdb.ProductsOfLotsParams{Shop: tx.Actor().Shop, Lots: []int64{in.LotId}})
	if err != nil {
		return err
	} else if len(of) == 0 || of[0].ProductID != b.ProductID {
		return ErrNoLot
	}
	var lot stockdb.LotsHereRow
	if i := slices.IndexFunc(b.lots, func(l stockdb.LotsHereRow) bool { return l.ID == in.LotId }); i >= 0 {
		lot = b.lots[i]
	}
	if in.Qty > lot.Qty {
		no := refuses("not_enough", fmt.Sprintf("ล็อตนี้มีของที่ขายได้แค่ %d ยังไม่ได้บันทึก", lot.Qty))
		no.Available = &lot.Qty
		return no
	}
	now, whys := unfitOf(b, lot), []string{}
	for _, why := range now {
		whys = append(whys, string(why))
	}
	if slices.Sort(whys); !slices.Equal(whys, seen) {
		no := refuses("unfit_other", "ข้อที่ต้องดูของล็อตนี้ไม่ตรงกับที่รับทราบไว้ ยังไม่ได้บันทึก ดูล็อตแล้วเลือกอีกครั้ง")
		no.Unfit = &now
		return no
	}
	return nil
}
