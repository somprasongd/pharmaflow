package sale

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

func TestWhatIsSeenOfAReturn(t *testing.T) {
	s := withClosers(t)
	s.record(t, till, 1, bill(1, soaps(5, 1000)))
	unsaid, half := fields{"reason": nil}, []fields{{"method": inCash, "amountSatang": 400}, {"method": "transfer", "amountSatang": 600}}
	equal(t, "BIL-03/S87", s.brings(t, 1, "", took(1, 1, unsaid), took(2, 1, fields{"payments": half, "later": 1}), took(3, 1, fields{"payments": []fields{}, "amountSatang": nil})), "ok ok ok")

	for sees, want := range map[bool]string{true: `- true, "typed-reason" -, "typed-reason" -`, false: "- -, - -, - -"} {
		text, line := "", ""
		if err := dbtest.Within(t, "the returns", func(ctx context.Context) error {
			out, err := s.returns(ctx, manager, sees, 1)
			for _, r := range out.Returns {
				text += ", " + orDash(r.Reason) + " " + orDash(r.IsReasonUnknown)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		equal(t, "BIL-03/S87 the bill", text[2:], want)
		staff := map[bool]int64{true: 1, false: 6}[sees]
		if err := s.db.Read(t.Context(), of(staff).Actor, func(ctx context.Context, r db.Reader) error {
			all, err := org.Everyone(ctx, r)
			if err != nil {
				return err
			}
			back, err := ReturnsOf(org.WithCaller(ctx, all[staff]), r, []int64{1, 2, 3})
			for i := range int64(3) {
				line += ", " + orDash(back[i+1].Reason) + " " + orDash(back[i+1].IsReasonUnknown)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		equal(t, "BIL-03/S87 the lot", line[2:], want)
	}

	cash := ""
	for _, r := range s.page(t, owner, nil).Entries[0].Reasons {
		cash += *r.ReturnNo + " " + r.Why + " " + orDash(r.ReturnedCashSatang) + ", "
	}
	const no = "RF-RX-2569-12-A-000001-"
	equal(t, "BIL-03/S88", cash, no+"1 return_reason_missing 1000, "+no+"2 return_unknown_fields 400, "+no+"3 return_money_unknown -, ")
	s.record(t, till, 2, with(bill(2, soaps(1, 1000)), func(b *Bill) { b.Total = new(int64(1)) }))
	for _, e := range s.page(t, owner, nil).Entries {
		if *e.BillId == 2 && (len(e.Reasons) == 0 || e.Reasons[0].ReturnedCashSatang != nil) {
			t.Errorf("BIL-03/S88 a reason of a bill has no return: %+v", e.Reasons)
		}
	}
}

func TestReturnsWithoutALot(t *testing.T) {
	s := withClosers(t)
	s.record(t, till, 1, bill(1, soaps(2, 1000), pieces(1, 3))) // product 1 has not come in
	equal(t, "BIL-03/S96", s.brings(t, 1, "", took(1, 1, fields{"lines": lines(back(2, 0, 2, unchecked)), "amountSatang": 2000, "payments": inWays(2000)})), "ok")
	sees := func(when, want string) {
		is := s.returnsOf(t, 1)
		text := fmt.Sprintf("left %d", *is.LeftSatang)
		for _, l := range is.Lines {
			text += fmt.Sprintf(" | lacks %d no lot %s", l.LacksQty, orDash(l.ReturnedNoLotQty))
			for _, lot := range l.Lots {
				text += fmt.Sprintf(" lot %d back %d", lot.LotId, lot.ReturnedQty)
			}
		}
		equal(t, "BIL-03/S96 "+when, text, want)
	}
	sees("before the goods", "left 3000 | lacks 0 no lot - lot 1 back 0 | lacks 1 no lot 2 lot 0 back 0")
	s.run(t, "delete from stock.backorder_drop; update stock.backorder_left set qty = 3") // as one that came before 00115 was
	sees("before the goods, of an older server", "left 3000 | lacks 0 no lot - lot 1 back 0 | lacks 1 no lot 2 lot 0 back 0")
	s.receive(t, 2, 1, 5, nil, nil)
	for i, want := range []string{"left 3000 | lacks 0 no lot - lot 1 back 0 | lacks 0 no lot 2 lot 2 back 0", "left 3000 | lacks 0 no lot - lot 1 back 0 | lacks 0 no lot - lot 2 back 2"} {
		if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
			_, err := s.stock.FillBackorder(ctx, tx, stock.Fill{Backorder: 1, By: fmt.Sprint("purchase.goods_receipt_line:", i+2), Lot: 2, Qty: []int32{1, 2}[i]})
			return err
		}); err != nil {
			t.Fatal(err)
		}
		sees(fmt.Sprint("filled ", i+1), want)
	}
	equal(t, "BIL-03/S96 the amount of the page", s.gives(t, till, 1, 90, asks(1000, back(2, 2, 1, unchecked))), "RF-RX-2569-12-A-000001-2 1000")
}

func TestCancelsWhatIsLeftOfABill(t *testing.T) {
	s := withClosers(t)
	s.record(t, till, 1, bill(1, soaps(2, 1000), pieces(1, 3))) // product 1 has not come in
	all := voids(asks(2000, back(1, 1, 2, unchecked)))
	equal(t, "BIL-03/S96 some of it waits for its goods", s.gives(t, till, 1, 90, all), "bill_not_whole 2")
	equal(t, "BIL-03/S96 it came back", s.brings(t, 1, "", took(1, 1, fields{"lines": lines(back(2, 0, 3, unchecked)), "amountSatang": 3000, "payments": inWays(3000)})), "ok")
	equal(t, "BIL-03/S96 the rest", s.gives(t, till, 1, 91, all), "RF-RX-2569-12-A-000001-2 2000")
}

func TestCashOfWhatIsNoReturnYet(t *testing.T) {
	s := withClosers(t)
	s.record(t, till, 1, bill(1, soaps(5, 1000)))
	s.record(t, second, 2, bill(2, soaps(5, 1000)))
	want := ""
	for i, c := range []struct {
		cash     string
		amount   any
		payments any
	}{
		{"1000", 1000, inWays(1000)}, {"-", 1000, inWays(600)}, {"0", 0, []fields{}}, {"-", 1000, []fields{}}, {"-", nil, []fields{}}, {"1000", nil, inWays(1000)}, {"-", 1000, inWays(-1)},
		{"0", 1000, []fields{{"method": "transfer"}}}, {"-", 1000, []fields{{"method": "shells", "amountSatang": 1000}}},
	} {
		of := fields{"reason": nil, "amountSatang": c.amount, "payments": c.payments}
		equal(t, "BIL-03/S89", s.brings(t, 1, "", took(i+1, 1, of), took(i+21, 2, of)), "ok kept")
		want += fmt.Sprintf("%d %s, ", i+1, c.cash)
	}
	recorded, kept, seen := "", "", ""
	entries := s.page(t, owner, nil).Entries
	slices.SortFunc(entries, func(a, b saleapi.BillQueueEntry) int { return a.ReceivedAt.Compare(b.ReceivedAt) })
	for _, e := range entries {
		for _, r := range e.Reasons {
			if r.ReturnNo != nil && *r.ReturnNo != seen {
				seen = *r.ReturnNo
				recorded += seen[strings.LastIndex(seen, "-")+1:] + " " + orDash(r.ReturnedCashSatang) + ", "
			}
		}
		for _, k := range e.Kept {
			kept += fmt.Sprint(*k.Seq-20, " ", orDash(k.ReturnedCashSatang), ", ")
		}
	}
	equal(t, "BIL-03/S88 recorded", recorded, want)
	equal(t, "BIL-03/S89 kept", kept, want)
}

func TestCopiesOfARecordedReturn(t *testing.T) {
	s := withClosers(t)
	s.record(t, till, 1, bill(1, soaps(5, 1000)))
	for n, whys := range map[int][]string{1: {ReturnFailed, ReturnBillElsewhere, "unreadable"}, 2: {ReturnFailed}} {
		for i, why := range whys {
			s.run(t, fmt.Sprintf("insert into sale.sale_sent (shop_id, device_id, event_id, why, body) values (1, 1, '%s', '%s', convert_to('%s', 'UTF8'))", event(600+n), why, took(n, 1, fields{"amountSatang": 900 + i})))
		}
	}
	equal(t, "BIL-03/S89", s.brings(t, 1, "", took(1, 1, nil)), "ok")
	got := strings.Split(s.entries(t, owner), ", ")
	slices.Sort(got)
	equal(t, "BIL-03/S89 only what was recorded, and no bill", strings.Join(got, ", "), "-1 +return_failed, -1 +unreadable +return_other +return_other")
}

// orDash is the value as JSON, or - without one.
func orDash[T any](v *T) string {
	if v == nil {
		return "-"
	}
	return body(*v)
}

func TestBillsOfLinesForTheStock(t *testing.T) {
	s := setup(t)
	s.run(t, `insert into org.staff (organization_id, name, sales_scope) values (1, 'สมมติ ผู้ช่วย', 'own'), (1, 'สมมติ ไม่ดูบิล', 'all'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 3, 'assistant'), (1, 4, 'assistant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 4, 'sell', false)`)
	s.record(t, till, 1, bill(1, pieces(1, 1), pieces(1, 2)))
	s.record(t, till, 2, with(bill(2, pieces(1, 1)), func(b *Bill) { b.Seller = new(int64(3)) }))
	for _, one := range []struct {
		who  db.Actor
		want string
	}{{till, "1:1 2:1 3:2"}, {db.Actor{Shop: 1, Staff: 3}, "3:2"}, {db.Actor{Shop: 1, Staff: 4}, ""}, {branch, ""}} {
		got := []string{}
		if err := s.db.Read(t.Context(), one.who, func(ctx context.Context, r db.Reader) error {
			all, err := org.Everyone(ctx, r)
			if err != nil {
				return err
			}
			bills, err := BillsOf(org.WithCaller(ctx, all[one.who.Staff]), r, []string{"sale.sale_line:1", "sale.sale_line:2", "sale.sale_line:3", "stock.made_up:1"})
			for line := range int64(3) {
				if b, is := bills[refOf(line+1)]; is {
					got = append(got, fmt.Sprintf("%d:%d", line+1, b.ID))
					equal(t, "BUY-04/S35 the number", *b.No, fmt.Sprintf("RX-2569-12-A-%06d", b.ID))
				}
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		equal(t, fmt.Sprintf("BUY-04/S35 as %d", one.who.Staff), strings.Join(got, " "), one.want)
	}
}
