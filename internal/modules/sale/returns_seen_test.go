package sale

import (
	"context"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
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

// orDash is the value as JSON, or - without one.
func orDash[T any](v *T) string {
	if v == nil {
		return "-"
	}
	return body(*v)
}
