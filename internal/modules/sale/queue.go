package sale

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// viewer is who reads the queue, and what of it they may see.
type viewer struct {
	db.Actor
	seesCosts, onlyOwn bool
	seesQueue          bool // for the bills, which others see too: they are not told what waits
	seesPeople         bool // for whom a printed label was
	seesHealth         bool // all of it. Who does not learns only that there is a reason of reasons.go
}

func (h handlers) ListBillQueue(ctx context.Context, r saleapi.ListBillQueueRequestObject) (saleapi.ListBillQueueResponseObject, error) {
	out, err := h.s.queue(ctx, viewerOf(ctx), r.Params.Page)
	if err != nil {
		return nil, err
	}
	return saleapi.ListBillQueue200JSONResponse(out), nil
}

const (
	onPage    = 50
	mostRead  = 64 << 10 // bytes of one thing that is kept. A list does not look into what is larger
	mostLines = 100      // of a bill, with a reason. One may have thousands, and every reason is counted
	longest   = 200      // letters of a name in a list. A device can send much more
)

// A page is named after the last entry before it: when the first of that came, and its event, or its number when it has none.
var pages = regexp.MustCompile(`^([0-9]{1,16})\.([0-9a-f-]{1,36})$`)

// queue reads one page of what people have to look at in the shop of who. What who may not see is left out by the database, before
// anything is counted, sorted or cut into pages, so nothing tells that it is there.
func (s *Service) queue(ctx context.Context, who viewer, page *string) (out saleapi.BillQueuePage, err error) {
	ask := saledb.ListQueueParams{Shop: who.Shop, Hidden: hiddenFrom(who.seesCosts), Most: onPage + 1}
	if who.onlyOwn {
		ask.Seller = &who.Staff
	}
	if page != nil {
		at := pages.FindStringSubmatch(*page)
		if at == nil {
			return out, errBadPage
		}
		micro, _ := strconv.ParseInt(at[1], 10, 64) // the pattern lets through only what fits
		ask.Before, ask.BeforeKey = pgtype.Timestamptz{Time: time.UnixMicro(micro), Valid: true}, at[2]
	}
	out.Entries = []saleapi.BillQueueEntry{}
	err = s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) error {
		q := saledb.New(r)
		rows, err := q.ListQueue(ctx, ask)
		if err != nil {
			return err
		}
		if len(rows) > onPage {
			rows = rows[:onPage]
			last := rows[onPage-1]
			out.Next = new(fmt.Sprintf("%d.%s", last.Since.Time.UnixMicro(), last.Key))
		}
		if page == nil { // once is enough, as it looks at all that waits
			total := int64(len(rows))
			if out.Next != nil {
				if total, err = q.CountQueue(ctx, saledb.CountQueueParams{Shop: who.Shop, Hidden: ask.Hidden, Seller: ask.Seller}); err != nil {
					return err
				}
			}
			out.Total = &total
		}
		bills, sents, closings, events := []int64{}, []int64{}, []int64{}, []pgtype.UUID{}
		for _, row := range rows {
			closings = append(closings, row.Closing)
			if row.Bill > 0 {
				bills = append(bills, row.Bill)
			} else {
				sents = append(sents, row.Sent)
				if event := idOf(row.Key); event.Valid {
					events = append(events, event)
				}
			}
		}
		recorded, err := q.QueueBills(ctx, saledb.QueueBillsParams{Shop: who.Shop, Bills: bills})
		if err != nil {
			return err
		}
		checks, err := q.QueueChecks(ctx, saledb.QueueChecksParams{Shop: who.Shop, Bills: bills, Hidden: ask.Hidden, Most: mostLines})
		if err != nil {
			return err
		}
		counts, err := q.QueueReasonCounts(ctx, saledb.QueueReasonCountsParams{Shop: who.Shop, Bills: bills, Hidden: ask.Hidden})
		if err != nil {
			return err
		}
		kept, err := q.QueueKept(ctx, saledb.QueueKeptParams{Shop: who.Shop, Bills: bills, Sents: sents, MostRead: mostRead})
		if err != nil {
			return err
		}
		reasoned, err := q.CountReasons(ctx, saledb.CountReasonsParams{Shop: who.Shop, Bills: events})
		if err != nil {
			return err
		}
		devices, err := org.DeviceNames(ctx, r)
		if err != nil {
			return err
		}
		closed, err := readClosings(ctx, r, closings...)
		if err != nil {
			return err
		}

		type thing struct{ bill, sent int64 }
		entries := map[thing]*saleapi.BillQueueEntry{}
		for _, row := range rows {
			out.Entries = append(out.Entries, saleapi.BillQueueEntry{Ref: seen{row.Key, row.Bill, row.Things}.String(), Since: row.Since.Time, LastClosing: closed[row.Closing].answer(),
				ReasonCounts: []saleapi.BillQueueReasonCount{}, Reasons: []saleapi.BillQueueReason{}, Lines: []saleapi.BillQueueLine{}, Kept: []saleapi.BillQueueKept{}})
		}
		for i, row := range rows { // after all of them have their place
			e := &out.Entries[i]
			entries[thing{row.Bill, row.Sent}] = e
			if at := slices.IndexFunc(reasoned, func(c saledb.CountReasonsRow) bool { return row.Bill == 0 && c.BillEventID == idOf(row.Key) }); at >= 0 {
				if e.HasGateReasons = new(true); who.seesHealth {
					e.GateReasonCount = &reasoned[at].N
				}
			}
		}
		for _, b := range recorded {
			e := entries[thing{b.ID, 0}]
			e.BillId, e.No, e.SoldAt, e.ReceivedAt, e.DeviceId, e.DeviceName = &b.ID, orNull(b.BillNo), when(b.SoldAt), b.CreatedAt.Time, b.DeviceID, devices[b.DeviceID]
			e.SellerId, e.Series, e.TotalSatang, e.ServerTotalSatang = b.SellerID, orNull(b.Series), b.Total, b.ServerTotal
		}
		for _, c := range counts {
			e := entries[thing{c.SaleID, 0}]
			e.ReasonCounts = append(e.ReasonCounts, saleapi.BillQueueReasonCount{Why: c.Why, Lines: c.Lines, IsOfBill: c.OfBill})
		}
		type place struct {
			bill int64
			line int32
		}
		has := map[place]bool{}
		for _, c := range checks {
			e := entries[thing{c.SaleID, 0}]
			e.LineCount = max(e.LineCount, c.LineCount) // 0 with what is about the whole bill
			reason := saleapi.BillQueueReason{Line: c.Position, Why: c.Why, ReturnNo: c.ReturnNo, Qty: c.ReturnQty}
			if c.ReturnCash >= 0 {
				reason.ReturnedCashSatang = &c.ReturnCash
			}
			e.Reasons = append(e.Reasons, reason)
			if c.Position != nil && !has[place{c.SaleID, *c.Position}] {
				has[place{c.SaleID, *c.Position}] = true
				e.Lines = append(e.Lines, saleapi.BillQueueLine{Line: *c.Position, Name: short(*c.PrintedName), UnitName: short(*c.UnitName), Qty: *c.Qty,
					TotalSatang: c.Total, DiscountSatang: c.Discount, ServerTotalSatang: c.ServerTotal, ServerDiscountSatang: c.ServerDiscount})
			}
		}
		for _, e := range entries {
			slices.SortFunc(e.Lines, func(a, b saleapi.BillQueueLine) int { return cmp.Compare(a.Line, b.Line) })
		}
		for _, k := range kept {
			e := entries[thing{k.Bill, k.Sent}]
			one := saleapi.BillQueueKept{Why: k.Why, ReceivedAt: k.CreatedAt.Time, DeviceId: k.DeviceID, DeviceName: devices[k.DeviceID], Series: orNull(k.Series), Seq: k.DeviceSeq, Bytes: k.Bytes}
			if glance(k.Body, &one); one.SellerId != nil && !slices.Contains(k.Parties, *one.SellerId) {
				one.SellerId = nil // it stood for somebody else when this came, and whoever has the number now did not sell it
			}
			if e.Kept = append(e.Kept, one); k.Bill == 0 && len(e.Kept) == 1 {
				e.No, e.SoldAt, e.ReceivedAt, e.DeviceId, e.DeviceName, e.SellerId, e.Series, e.TotalSatang = one.No, one.SoldAt, one.ReceivedAt, one.DeviceId, one.DeviceName, one.SellerId, one.Series, one.TotalSatang
			}
		}
		return nameSellers(ctx, r, out.Entries)
	})
	return out, err
}

// nameSellers says who the sellers are, now that the numbers of all of them are known.
func nameSellers(ctx context.Context, r db.Reader, all []saleapi.BillQueueEntry) error {
	ids := []int64{}
	each := func(do func(id *int64, name **string)) {
		for i := range all {
			do(all[i].SellerId, &all[i].SellerName)
			for k := range all[i].Kept {
				do(all[i].Kept[k].SellerId, &all[i].Kept[k].SellerName)
			}
		}
	}
	each(func(id *int64, _ **string) {
		if id != nil {
			ids = append(ids, *id)
		}
	})
	names, err := org.NamesHere(ctx, r, ids)
	each(func(id *int64, name **string) {
		if id == nil {
			return
		}
		if its, isKnown := names[*id]; isKnown {
			*name = &its
		}
	})
	return err
}

// glance takes from what was sent the few things that a list shows, each only when it is as in a Bill. Nothing else of it goes out: it
// may name a customer. It is read here, because PostgreSQL refuses some texts of JSON, and one would close the whole queue.
func glance(sent []byte, out *saleapi.BillQueueKept) {
	var fields map[string]json.RawMessage
	if json.Unmarshal(sent, &fields) != nil || fields == nil {
		return
	}
	out.IsReadable = true
	if fields["billEventId"] != nil { // a return of a bill
		fields["no"], fields["soldAt"], fields["seller"], fields["total"] = fields["billNo"], fields["at"], fields["staffId"], fields["amountSatang"]
		var ways []saleapi.BillReturnPaid
		if json.Unmarshal(fields["payments"], &ways) == nil {
			out.ReturnedCashSatang = offlineReturn{Amount: whole(fields["amountSatang"]), Payments: ways}.cash()
		}
	}
	var no, soldAt string
	if json.Unmarshal(fields["no"], &no) == nil {
		letters := []rune(*text(&no))
		out.No = orNull(string(letters[:min(len(letters), longestNumber)]))
	}
	if json.Unmarshal(fields["soldAt"], &soldAt) == nil {
		if at, isMoment := moment(time.RFC3339, soldAt); isMoment {
			out.SoldAt = new(at.UTC()) // JSON has no way to write some of the zones that can be read
		}
	}
	out.SellerId, out.TotalSatang = whole(fields["seller"]), whole(fields["total"])
}

func whole(sent json.RawMessage) *int64 {
	var n *int64
	if json.Unmarshal(sent, &n) != nil {
		return nil
	}
	return n
}

func orNull(said string) *string {
	if said == "" {
		return nil
	}
	return &said
}

// short is what a list shows of a name.
func short(name string) string {
	letters := []rune(name)
	if len(letters) <= longest {
		return name
	}
	return string(letters[:longest-1]) + "…"
}

func when(at pgtype.Timestamptz) *time.Time {
	if !at.Valid {
		return nil
	}
	return &at.Time
}
