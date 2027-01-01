package sale

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// What devices gave back while they had no server (test/scenarios/BIL-03.md, from S68 on). The customer has the money, so nothing here refuses it: returnGoods is for what the server decides first.

const (
	longestReturn = 100_000 // bytes
	mostReturned  = 1000    // lines of one
	mostWays      = 10      // in which its money went back
)

// offlineReturn is OfflineReturns.returns in openapi.yaml, which says what each field is.
type offlineReturn struct {
	EventID     string                   `json:"eventId"`
	BillEventID string                   `json:"billEventId"`
	BillNo      *string                  `json:"billNo"`
	Series      *string                  `json:"series"`
	Seq         *int64                   `json:"seq"`
	At          *string                  `json:"at"`
	Staff       *int64                   `json:"staffId"`
	Epoch       *string                  `json:"epoch"`
	SetAt       *string                  `json:"setAt"`
	Reason      *string                  `json:"reason"`
	Amount      *int64                   `json:"amountSatang"`
	IsVoid      bool                     `json:"isVoid"`
	Lines       []saleapi.BillReturnLine `json:"lines"`
	Payments    []saleapi.BillReturnPaid `json:"payments"`

	event, bill pgtype.UUID
	hash        [sha256.Size]byte
	hasMore     bool // it says something that this program does not know
}

// asOfflineReturn reads what a device sent. Not read: it is no return, or says what cannot have happened. Then r has what could be read.
func asOfflineReturn(said string) (r offlineReturn, isRead bool) {
	err := json.Unmarshal([]byte(said), &r)
	again, _ := json.Marshal(r) // of numbers and texts, which cannot fail
	all := tree([]byte(said))
	isAll, hasMore := compare(all, tree(again), new(bool))
	plain, _ := json.Marshal(all)
	r.hash, r.hasMore = sha256.Sum256(plain), hasMore
	if r.event.Scan(r.EventID) != nil || r.bill.Scan(r.BillEventID) != nil || err != nil || !isAll {
		return r, false
	}
	qty := int64(0)
	for _, l := range r.Lines {
		if qty += int64(l.Qty); l.Line < 1 || l.Qty < 1 || !l.Condition.Valid() {
			return r, false
		}
	}
	return r, len(r.Lines) > 0 && len(r.Lines) <= mostReturned && qty <= math.MaxInt32 && len(r.Payments) <= mostWays
}

// money is what went back, in all and each way. What cannot be right is null, as it is not known. isOther: the ways do not make the amount. Then a way of which
// nothing is known stands for the rest, so that no shift says that it knows all of its cash.
func (r offlineReturn) money() (total *int64, ways []saledb.AddReturnPaymentParams, cash int64, isOther bool) {
	right := func(satang *int64, least int64) *int64 {
		if satang == nil || *satang < least || *satang > mostCash {
			return nil
		}
		return satang
	}
	total = right(r.Amount, 0)
	sum, isWhole := int64(0), true
	for _, p := range r.Payments {
		way := saledb.AddReturnPaymentParams{Channel: shortText(p.Channel), Amount: right(p.AmountSatang, 1)}
		if p.Method != nil && p.Method.Valid() {
			way.Method = new(string(*p.Method))
		}
		isWhole = isWhole && way.Method != nil && way.Amount != nil
		sum += orZero(way.Amount)
		if way.Method != nil && *way.Method == inCash {
			cash += orZero(way.Amount)
		}
		ways = append(ways, way)
	}
	isOther = !isWhole || total != nil && sum != *total
	if isWhole && isOther {
		ways = append(ways, saledb.AddReturnPaymentParams{})
	}
	return total, ways, cash, isOther
}

// cash is what went back in cash, or nil when nobody knows, as return_cash of QueueChecks is for one that was recorded.
func (r offlineReturn) cash() *int64 {
	total, ways, cash, _ := r.money()
	if len(ways) == 0 && (total == nil || *total != 0) || slices.ContainsFunc(ways, func(w saledb.AddReturnPaymentParams) bool {
		return w.Method == nil || *w.Method == inCash && w.Amount == nil
	}) {
		return nil
	}
	return &cash
}

func (h handlers) SendOfflineReturns(ctx context.Context, r saleapi.SendOfflineReturnsRequestObject) (saleapi.SendOfflineReturnsResponseObject, error) {
	all, err := h.s.takeOfflineReturns(ctx, org.CallerOf(ctx).Actor, *cmp.Or(r.Body.Clock, new("")), r.Body.Returns)
	return saleapi.SendOfflineReturns200JSONResponse{Results: all}, err
}

// takeOfflineReturns says for each what became of it. Each has its own transaction, so one that fails takes nothing from the others. Of who only the shop and the device count: nobody has to stand there.
func (s *Service) takeOfflineReturns(ctx context.Context, who db.Actor, clock string, texts []string) ([]saleapi.OfflineReturnResult, error) {
	who = db.Actor{Shop: who.Shop, Device: who.Device, Job: "offline-returns"}
	at, isMoment := moment(time.RFC3339, clock)
	isClockOther := clock != "" && (!isMoment || time.Since(at).Abs() > fastClock)
	all := make([]saleapi.OfflineReturnResult, len(texts))
	for i, said := range texts {
		all[i] = saleapi.ReturnNotKept
		if len(said) > longestReturn {
			continue
		}
		said = string(tidy([]byte(said))) // as of a bill: what somebody answered must never be kept
		r, isRead := asOfflineReturn(said)
		try := func(do func(context.Context, *db.Tx) (saleapi.OfflineReturnResult, error)) (err error) {
			defer func() {
				if r := recover(); r != nil {
					err = log.Caught(r)
				}
			}()
			return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
				is, err := do(ctx, tx)
				if err == nil {
					all[i] = is
				}
				return err
			})
		}
		keep := func(why string) func(context.Context, *db.Tx) (saleapi.OfflineReturnResult, error) {
			return func(ctx context.Context, tx *db.Tx) (saleapi.OfflineReturnResult, error) {
				return r.keep(ctx, tx, said, why, isClockOther)
			}
		}
		err := try(func(ctx context.Context, tx *db.Tx) (saleapi.OfflineReturnResult, error) {
			if !isRead {
				return keep(ReturnUnreadable)(ctx, tx)
			}
			return s.takeOfflineReturn(ctx, tx, r, said, isClockOther, time.Now())
		})
		isOver := func() bool {
			_, isBusy := errors.AsType[*db.Unavailable](err)
			return isBusy || ctx.Err() != nil
		}
		if err != nil && !isOver() && !errors.Is(err, errNotKept) {
			log.Error(ctx, "a return of a device could not be recorded", log.Err(err)) // the next one has to get through
			err = try(keep(ReturnFailed))
		}
		if err != nil {
			all[i] = saleapi.ReturnNotKept
			if isOver() {
				return nil, err
			}
		}
	}
	return all, nil
}

// keep leaves all of it to people. It moves nothing.
func (r offlineReturn) keep(ctx context.Context, tx *db.Tx, said, why string, isClockOther bool) (saleapi.OfflineReturnResult, error) {
	if err := saledb.New(tx).LockDevice(ctx, saledb.LockDeviceParams{Shop: tx.Actor().Shop, Device: tx.Actor().Device}); err != nil {
		return "", err
	}
	isStranger, err := r.by().namesStranger(ctx, tx)
	if err != nil {
		return "", err
	}
	row := saledb.AddSentParams{Event: r.event, Why: &why, Body: []byte(said), Parties: []int64{}}
	if r.isNumbered() {
		row.Series, row.Seq = r.Series, r.Seq
	}
	if r.Staff != nil && !isStranger {
		row.Parties = append(row.Parties, *r.Staff)
	}
	if why != ReturnFailed { // asking may be what failed
		by, err := r.whoGave(ctx, tx, row, isClockOther)
		if err != nil {
			return "", err
		}
		row.Parties, row.HasAllParties = append(row.Parties, by.users...), len(row.Parties) > 0 && !by.isUnknown
	}
	return saleapi.ReturnKept, addKept(ctx, tx, row)
}

// whoGave compares the return with the unlocks of its device, as whoSold does with a bill. After LockDevice.
func (r offlineReturn) whoGave(ctx context.Context, tx *db.Tx, row saledb.AddSentParams, isClockOther bool) (proof, error) {
	by, err := whoSold(ctx, tx, Bill{Seller: r.Staff, SoldAt: *cmp.Or(r.At, new(""))}, SoldWith{*cmp.Or(r.Epoch, new("")), *cmp.Or(r.SetAt, new(""))}, row, isClockOther)
	by.users = slices.DeleteFunc(by.users, func(one int64) bool { return one == *r.Staff })
	return by, err
}

// by is for lookAtStaff and namesStranger: who may give money back may say that a number is unused.
func (r offlineReturn) by() shiftEvent {
	return shiftEvent{Kind: numberUnused, Staff: r.Staff, Epoch: r.Epoch, SetAt: r.SetAt}
}

func (r offlineReturn) isNumbered() bool {
	return r.Series != nil && seriesForm.MatchString(*r.Series) && r.Seq != nil && *r.Seq >= 1 && *r.Seq <= mostSeq
}

// reason is what can be kept of what somebody typed.
func (r offlineReturn) reason() *string {
	if r.Reason == nil {
		return nil
	}
	letters := []rune(strings.TrimSpace(*text(r.Reason)))
	clean, _ := org.Detail(new(string(letters[:min(len(letters), 200)])), 200)
	return clean
}

// takeOfflineReturn records what came back of a bill, and why people have to look at it. Locks: as returnGoods, without a caller.
func (s *Service) takeOfflineReturn(ctx context.Context, tx *db.Tx, r offlineReturn, said string, isClockOther bool, now time.Time) (saleapi.OfflineReturnResult, error) {
	q, me := saledb.New(tx), tx.Actor()
	bill, err := q.BillToReturn(ctx, saledb.BillToReturnParams{Shop: me.Shop, Device: me.Device, Event: r.bill})
	switch {
	case err != nil:
		return "", err
	case bill.ID == 0 && !bill.HasCome:
		return saleapi.ReturnNoBill, nil
	case bill.ID == 0:
		return r.keep(ctx, tx, said, ReturnBillUnread, isClockOther)
	case !bill.IsOwn:
		return r.keep(ctx, tx, said, ReturnBillElsewhere, isClockOther)
	}
	if err := q.LockReturns(ctx, saledb.LockReturnsParams{Shop: me.Shop, Sale: bill.ID}); err != nil {
		return "", err
	}
	if was, err := q.FindReturn(ctx, saledb.FindReturnParams{Shop: me.Shop, Event: r.event}); err == nil {
		if slices.Equal(was.ContentHash, r.hash[:]) {
			return saleapi.ReturnOk, nil
		}
		return r.keep(ctx, tx, said, ReturnOther, isClockOther)
	} else if !db.NoRow(err) {
		return "", err
	}
	if err := q.LockDevice(ctx, saledb.LockDeviceParams{Shop: me.Shop, Device: me.Device}); err != nil {
		return "", err
	}

	checks := saledb.AddReturnChecksParams{Sale: bill.ID}
	look := func(is bool, line int64, why string, qty int32) { // line 0: all of it
		if !is {
			return
		}
		for i := range checks.Whys {
			if checks.Lines[i] == line && checks.Whys[i] == why {
				checks.Qtys[i] = atMost(int64(checks.Qtys[i]) + int64(qty))
				return
			}
		}
		checks.Lines, checks.Whys, checks.Qtys = append(checks.Lines, line), append(checks.Whys, why), append(checks.Qtys, qty)
	}
	row := saledb.AddReturnParams{Sale: bill.ID, Event: r.event, ContentHash: r.hash[:], Reason: r.reason(), Content: []byte(said), ReturnedBy: r.Staff}
	at, isMoment := moment(time.RFC3339, *cmp.Or(r.At, new("")))
	isMoment = isMoment && !at.After(now.Add(fastClock))
	row.HappenedAt = pgtype.Timestamptz{Time: at, Valid: isMoment}
	look(!isMoment || bill.SoldAt.Valid && at.Before(bill.SoldAt.Time.Add(-fastClock)), 0, ReturnTimeWrong, 0)
	look(isClockOther, 0, ReturnClockOther, 0)
	isGood := r.isNumbered()
	if isGood {
		row.Series, row.Seq = r.Series, r.Seq
		if isGood, err = q.IsNumberGood(ctx, saledb.IsNumberGoodParams{Shop: me.Shop, Device: me.Device, Series: *r.Series, Seq: *r.Seq, Event: r.event}); err != nil {
			return "", err
		}
		isUsed, err := isTaken(ctx, tx, org.Use{Device: me.Device, Series: r.Series, Seq: *r.Seq})
		if err != nil {
			return "", err
		}
		isGood = isGood && !isUsed
	}
	look(!isGood, 0, ReturnNumberWrong, 0)
	why, isStranger := StaffNotHere, false
	if isStranger, err = r.by().namesStranger(ctx, tx); err == nil && !isStranger {
		why, err = lookAtStaff(ctx, tx, r.by(), row.HappenedAt, now)
	}
	if err != nil {
		return "", err
	}
	if why == StaffNotHere {
		row.ReturnedBy = nil
	}
	look(why != "", 0, "return_"+why, 0)
	by, err := r.whoGave(ctx, tx, saledb.AddSentParams{Event: r.event, Series: row.Series, Seq: row.Seq}, isClockOther)
	if err != nil {
		return "", err
	}
	row.UsedBy, row.IsUnproven = by.users, by.isUnknown
	look(by.why != "" && why != StaffNotHere, 0, "return_staff_"+strings.TrimPrefix(by.why, "seller_"), 0) // else that says it
	isSure := len(checks.Whys) == 0
	look(row.Reason == nil, 0, ReturnReasonMissing, 0)
	look(r.hasMore, 0, ReturnUnknownFields, 0)

	before, err := SoldWith{*cmp.Or(r.Epoch, new("")), *cmp.Or(r.SetAt, new(""))}.before(ctx, tx)
	if err != nil {
		return "", err
	}
	b, err := readReturnable(ctx, tx, bill.ID)
	if err != nil {
		return "", err
	} else if b, err = b.locked(ctx, tx, bill.ID); err != nil {
		return "", err
	}
	parts, without, products, room := []part{}, []part{}, []int64{}, make([]int32, len(b.lines)) // room: what of each line did not come back
	named, refs := []stock.UnfilledOf{}, []string{}
	for i, l := range b.lines {
		refs, products = append(refs, refOf(l.id)), append(products, amount(l.product))
		for _, lot := range l.lots {
			products = append(products, lot.Product)
		}
		if room[i] = l.qty - l.back; l.qty == 0 { // not known. All that came back can still be counted
			room[i] = math.MaxInt32 - l.back
		}
	}
	waits, err := stock.StillWaits(ctx, tx, refs)
	if err != nil {
		return "", err
	}
	out, err := stock.TakenOutSince(ctx, tx, products, at.Add(-fastClock)) // its clock may be ahead by so much
	if err != nil {
		return "", err
	}
	// maySell is what lockSellable asks, as of then. Not of a lot of which some is apart, or was since: whoever gave the money may not know of that.
	maySell := func(product int64, lot stock.SoldLot) (bool, error) {
		if !isSure || slices.Contains(out, lot.Lot) {
			return false, nil
		}
		isDrug, err := stock.MayBeDrug(ctx, tx, []int64{product, lot.Product})
		if err != nil || !isDrug {
			return err == nil, err
		}
		were, err := org.PeopleAt(ctx, tx, at, []int64{*r.Staff})
		return were[*r.Staff].May(org.Dispense), err
	}
	for _, a := range r.Lines {
		if int(a.Line) > len(b.lines) {
			look(true, 0, ReturnLineWrong, a.Qty)
			continue
		}
		at, l := int(a.Line)-1, b.lines[a.Line-1]
		rest := atMost(int64(a.Qty) * l.each) // the device counts in what it sold
		if before != nil {
			a.LotId = nil // the number may be of another lot since
		}
		lots := l.lots[:len(l.lots)-min(1, int(l.lacks))] // the last one is what waits for a lot, which people have to look at
		lot := slices.IndexFunc(lots, func(lot returnableLot) bool {
			return a.LotId != nil && lot.Lot == *a.LotId || a.LotId == nil && len(lots) == 1 && l.lacks == 0
		})
		if lot < 0 && a.LotId != nil && l.lacks > 0 { // nothing was left of it when the bill came, so what waits for it is what came back
			its, of := &l.lots[len(lots)], *a.LotId
			if some := min(rest, its.Qty-its.back, waits[refOf(l.id)].For(of)); some > 0 {
				look(true, l.id, ReturnNoLot, some)
				look(its.IsExpired && a.Condition == saleapi.ReturnedSellable, l.id, ReturnHeld, some)
				named = append(named, stock.UnfilledOf{Unfilled: stock.Unfilled{Ref: refOf(l.id), Qty: some, Apart: some}, Lot: of})
				without = append(without, part{line: at, qty: waits[refOf(l.id)].Drop(of, some)})
				its.back, rest, room[at] = its.back+some, rest-some, room[at]-some
			}
		}
		from := []*returnableLot{}
		for i := range lots {
			if lot < 0 || i == lot {
				from = append(from, &lots[i])
			}
		}
		if lot >= 0 && l.lacks > 0 { // the device sold more of the lot than there was. What is over that came back too, so it waits no longer, but for what waits for another lot
			from = append(from, &l.lots[len(lots)])
		}
		for _, its := range from {
			one := part{at, its.Lot, min(rest, its.Qty-its.back), a.Condition}
			if its.Lot == 0 {
				one.qty = waits[refOf(l.id)].Drop(lots[lot].Lot, one.qty)
			}
			if one.qty <= 0 {
				continue
			}
			look(lot < 0, l.id, ReturnLotUnsure, one.qty)
			if one.condition == saleapi.ReturnedSellable {
				may := false
				if lot >= 0 && !lots[lot].IsExpired && !its.IsExpired {
					if may, err = maySell(amount(l.product), lots[lot].SoldLot); err != nil {
						return "", err
					}
				}
				if !may {
					one.condition = saleapi.ReturnedUnchecked
					look(true, l.id, ReturnHeld, one.qty)
				}
			}
			if its.Lot == 0 {
				of := stock.UnfilledOf{Unfilled: stock.Unfilled{Ref: refOf(l.id), Qty: one.qty}, Lot: lots[lot].Lot}
				if one.condition != saleapi.ReturnedSellable {
					of.Apart = one.qty
				}
				named = append(named, of)
			}
			its.back, rest, room[at] = its.back+one.qty, rest-one.qty, room[at]-one.qty
			if same := slices.IndexFunc(parts, func(p part) bool { return p.line == at && p.lot == one.lot && p.condition == one.condition }); same >= 0 {
				parts[same].qty += one.qty
			} else {
				parts = append(parts, one)
			}
		}
		if some := min(rest, room[at]); lot < 0 && some > 0 {
			look(true, l.id, ReturnNoLot, some)
			look(l.lacks > 0 && l.lots[len(l.lots)-1].IsExpired && a.Condition == saleapi.ReturnedSellable, l.id, ReturnHeld, some)
			if l.lacks > 0 {
				its := &l.lots[len(lots)]
				its.back += min(some, its.Qty-its.back)
				waits[refOf(l.id)].Drop(0, some)
			}
			without, rest, room[at] = append(without, part{line: at, qty: some}), rest-some, room[at]-some
		}
		look(rest > 0, l.id, ReturnTooMany, rest)
	}
	row.IsVoid = r.IsVoid && !slices.ContainsFunc(room, func(left int32) bool { return left != 0 })
	look(r.IsVoid && !row.IsVoid, 0, ReturnNotWhole, 0)

	paid, payments, cash, isOther := r.money()
	row.Amount = paid
	look(paid == nil, 0, ReturnMoneyUnknown, 0)
	look(isOther, 0, ReturnPaidOther, 0)
	look(b.why != "", 0, ReturnAmountUnknown, 0)
	var each []int64
	if b.why == "" {
		total := int64(0)
		if total, each = b.comesTo(slices.Concat(parts, without)); paid != nil {
			up := *paid - total
			look(up != 0 && up != b.cashUp(cash-up, total), 0, ReturnAmountOther, 0)
		}
	}

	if err := audit.Do(ctx, tx, goodsReturned, ""); err != nil { // the return has the reason
		return "", err
	}
	added, _, err := s.addReturn(ctx, tx, b, row, payments, parts, without, each, named...)
	if errors.Is(err, errReused) { // of another bill, at the same moment
		return r.keep(ctx, tx, said, ReturnOther, isClockOther)
	} else if err != nil {
		return "", err
	}
	checks.Return = added.ID
	return saleapi.ReturnOk, q.AddReturnChecks(ctx, checks)
}

// atMost is n, or the most that can be kept. It is never below 0.
func atMost(n int64) int32 { return int32(max(0, min(n, math.MaxInt32))) }
