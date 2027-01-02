package sale

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// hour is one of a day long over. Every time of these tests is set, as what the database records is now.
func hour(n int) time.Time { return time.Date(2026, 12, 1, n, 0, 0, 0, thai) }

// corrects gives a lot another number, last day and day it was made on, as SQL.
func (s shop) corrects(t *testing.T, lot, version int, at time.Time, values string) {
	t.Helper()
	s.run(t, fmt.Sprintf("select set_config('pf.staff_id', '1', true); insert into stock.lot_change (shop_id, lot_id, version, lot_no, exp_date, mfg_date, reason) values (1, %d, %d, %s, 'เหตุสมมติ'); update stock.lot_change set created_at = '%s' where lot_id = %[1]d and version = %[2]d", lot, version, values, at.Format(time.RFC3339)))
}

// tookAt sets when the last movement of the stock was.
func (s shop) tookAt(t *testing.T, at time.Time) {
	t.Helper()
	s.run(t, "update stock.stock_movement set created_at = '"+at.Format(time.RFC3339)+"' where id = (select max(id) from stock.stock_movement)")
}

// lotsSaid is the lots of a line as the page of the bill gets them, without what is the same in each.
func lotsSaid(l saleapi.BillLine) string {
	or := func(text *string) string {
		if text == nil {
			return "?"
		}
		return *text
	}
	all := []string{}
	for _, lot := range l.Lots {
		one := fmt.Sprintf("%dx%d %s %s", lot.LotId, lot.Qty, or(lot.LotNo), or(lot.ExpiresOn))
		if lot.IsCorrected {
			one += " corrected"
		}
		if lot.FilledAt != nil {
			one += fmt.Sprint(" filled ", lot.FilledAt.In(thai).Hour())
		}
		if c := lot.Change; c != nil {
			if one += fmt.Sprintf(", taken %d, last %d", c.TakenAt.In(thai).Hour(), c.CorrectedAt.In(thai).Hour()); c.Was != nil {
				one += " was " + or(c.Was.LotNo) + " " + or(c.Was.ExpiresOn)
			}
		}
		all = append(all, one)
	}
	return strings.Join(all, " | ")
}

func TestWhatACorrectedLotWasWhenItWasTaken(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 50, nil, nil)
	sells := func(no byte, at int) {
		b := bill(int(no), soaps(1, 1000))
		b.SoldAt = hour(1).Format(time.RFC3339) // all of them by the device, as without the server
		s.record(t, till, no, b)
		s.tookAt(t, hour(at))
	}
	says := func(what string, bill int64, want string) {
		t.Helper()
		equal(t, what, lotsSaid(s.details(t, manager, bill).Lines[0]), want)
	}
	sells(1, 8)
	says("BIL-01/S314 never corrected", 1, "1x1 ? ?")
	s.corrects(t, 1, 1, hour(9), "'สมมติ-1', '2099-12-31', null")
	sells(2, 10)
	says("BIL-01/S314 BIL-01/S315 only before it was taken, and after it was sold", 2, "1x1 สมมติ-1 2099-12-31 corrected")
	s.corrects(t, 1, 2, hour(11), "'สมมติ-1', '2098-11-30', null")
	s.corrects(t, 1, 3, hour(12), "'สมมติ-3', '2098-11-30', null")
	sells(3, 13)
	s.corrects(t, 1, 4, hour(14), "'สมมติ-3', '2098-11-30', '2026-01-01'")
	const now = "1x1 สมมติ-3 2098-11-30 corrected"
	says("BIL-01/S312 BIL-01/S316 nobody knew it", 1, now+", taken 8, last 12 was ? ?")
	says("BIL-01/S313 not what it came in as", 2, now+", taken 10, last 12 was สมมติ-1 2099-12-31")
	says("BIL-01/S314 only when it was made", 3, now)
	if text := body(s.details(t, manager, 1).Lines); strings.Contains(text, "เหตุสมมติ") || strings.Contains(text, "correctedBy") {
		t.Errorf("BIL-01/S312 who or why: %s", text)
	}
	s.corrects(t, 1, 5, hour(13).Add(29*time.Second), "'สมมติ-5', null, null")
	says("BIL-01/S317 at the same time", 3, "1x1 สมมติ-5 ? corrected, taken 13, last 13")
	s.corrects(t, 1, 6, hour(15), "'สมมติ-3', '2098-11-30', null")
	says("BIL-01/S317 and changed back", 3, now+", taken 13, last 15")
	says("BIL-01/S313 whatever came after", 1, now+", taken 8, last 15 was ? ?")

	reads := func(bill int64) (times int) {
		if err := s.db.Read(t.Context(), till, func(ctx context.Context, r db.Reader) error {
			c := &counted{Reader: r}
			_, _, _, err := s.linesOf(ctx, c, bill, 1, nil, true)
			times = c.times
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return times
	}
	s.receive(t, 2, 1, 9, nil, nil)
	s.corrects(t, 2, 1, hour(9), "'สมมติ-ก', null, null")
	s.record(t, till, 4, bill(4, soaps(1, 1000), pieces(1, 2), soaps(2, 1000), pieces(1, 12), soaps(3, 1000)))
	equal(t, "BIL-01/S319", fmt.Sprint(reads(4)), fmt.Sprint(reads(1)))
}

func TestCorrectedLotsThatFilledABill(t *testing.T) {
	s := setup(t)
	noCosts := manager
	noCosts.seesCosts = false
	s.receive(t, 1, 2, 2, new("2099-12-31"), nil)
	s.record(t, till, 1, bill(1, soaps(5, 1000)))
	s.tookAt(t, hour(8))
	s.corrects(t, 1, 1, hour(9), "'สมมติ-1', '2099-12-31', null")
	before := body(s.details(t, noCosts, 1).Lines)
	const sold = "1x2 สมมติ-1 2099-12-31 corrected, taken 8, last 9 was ? 2099-12-31"
	says := func(what, more string) {
		t.Helper()
		equal(t, "BIL-01/S318 "+what, lotsSaid(s.details(t, manager, 1).Lines[0]), sold+more)
		equal(t, "BIL-01/S318 BUY-04/S31 without the right to see costs, "+what, body(s.details(t, noCosts, 1).Lines), before)
	}
	s.receive(t, 2, 2, 9, new("2099-06-30"), new(int64(900)))
	equal(t, "filled", s.fills(t, 1, 2, 2, 3), "ok")
	s.tookAt(t, hour(10))
	says("filled", " | 2x3 ? 2099-06-30 filled 10")
	s.corrects(t, 2, 1, hour(11), "'สมมติ-2', '2099-06-30', null")
	says("and corrected", " | 2x3 สมมติ-2 2099-06-30 corrected filled 10, taken 10, last 11 was ? 2099-06-30")
	equal(t, "voided", s.voided(t, 2), "<nil>")
	says("the receipt was voided", "")
	s.run(t, soapIntoBox) // one is 10 of what it counts as now
	s.receive(t, 3, 1, 90, new("2099-07-31"), new(int64(900)))
	equal(t, "filled again", s.fills(t, 1, 3, 3, 3), "ok")
	s.tookAt(t, hour(12))
	s.corrects(t, 3, 1, hour(13), "'สมมติ-3', '2099-08-31', null")
	says("the receipt in its place, of the product it was merged into", " | 3x3 สมมติ-3 2099-08-31 corrected filled 12, taken 12, last 13 was ? 2099-07-31")
}
