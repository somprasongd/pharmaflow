package sale

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// inQueue is where a bill is for a member of staff: the queue, what of it is counted for them, the bills that wait, and those that do not.
func (s shop) inQueue(t *testing.T, staff int64) string {
	t.Helper()
	var n int64
	if err := dbtest.Read(t, s.db, of(staff).Actor, func(ctx context.Context, r db.Reader) (err error) {
		n, err = CountToClose(ctx, r)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	who := of(staff)
	who.seesQueue = true
	bills := func(waits bool) string {
		return s.found(t, who, time.Now(), saleapi.ListBillsParams{Waiting: &waits})
	}
	return fmt.Sprintf("%s|%d|%s|%s", s.entries(t, who), n, bills(true), bills(false))
}

// shown is what the page of a bill says: whether it waits for people, whether the stock only had too few, whether something has no lot yet, and the reasons.
func (s shop) shown(t *testing.T, bill int64) string {
	t.Helper()
	who := of(3)
	who.seesQueue = true
	is, all, lots := s.details(t, who, bill), []string{}, "-"
	for _, r := range *is.Reasons {
		all = append(all, r.Why)
	}
	if is.WaitsForLots != nil {
		lots = fmt.Sprint(*is.WaitsForLots)
	}
	return fmt.Sprint(is.Bill.Check.IsWaiting, " ", is.Bill.Check.IsShort, " ", lots, " ", strings.Join(all, " "))
}

func TestShortBillsAreNotInTheQueue(t *testing.T) {
	s := withClosers(t)
	s.send(t, 1, event(1), "1", body(bill(1, pieces(1, 3), pieces(1, 2)))) // nothing of it is here
	s.send(t, 1, event(2), "2", body(wrong(2, pieces(1, 4))))
	s.send(t, 1, event(3), "3", body(bill(3, soaps(1, 1000))))
	kept := s.rows(t, unmoved)
	equal(t, "BIL-01/S290 BIL-01/S291", s.inQueue(t, 3), "2 1:short total_other|1|2|3 1")
	equal(t, "BIL-01/S290 BIL-01/S295 what the page of each says", s.shown(t, 1)+"|"+s.shown(t, 2)+"|"+s.shown(t, 3), "false true true short short|true false - total_other short|false false - ")
	equal(t, "BIL-01/S290 who may not open the queue is told nothing", fmt.Sprint(s.details(t, viewer{Actor: till}, 1).Bill.Check, s.details(t, viewer{Actor: till}, 1).WaitsForLots), "<nil> <nil>")
	equal(t, "BIL-01/S292 what each line lacked waits for a lot", s.rows(t, waiting), "1:3, 2:2, 3:4")
	equal(t, "BIL-01/S291 one that is not in the queue", s.closes(t, 3, event(1)+".1.2", why)+"|"+s.rows(t, closings), "not_found|")
	equal(t, "BIL-01/S291 the other, with all of it", s.closes(t, 3, s.ref(t, 3), why)+"|"+s.inQueue(t, 3)+"|"+s.shown(t, 2), "สมมติ สาม false||0||3 2 1|false false - ")
	equal(t, "BIL-01/S290 the reasons stay as they were", s.rows(t, unmoved), kept)
}

func TestShortWithWhatOnlySomeMaySee(t *testing.T) {
	s := withClosers(t)
	low := s.cheap(t)
	s.send(t, 1, event(1), "1", body(bill(1, low, pieces(1, 3))))
	s.asBefore(t)
	equal(t, "BIL-01/S291 who sees costs, and who does not", s.inQueue(t, 3)+" and "+s.inQueue(t, 4), "1 2:short 1:below_cost|1|1| and |0||1")
	equal(t, "BIL-01/S291 BIL-01/S54 whoever sold it, while another sees costs", s.closes(t, 1, s.ref(t, 1), why), "own_bill")
	s.run(t, "update org.staff set active = false where id = 3") // 4 may close, and does not see that this waits
	equal(t, "BIL-01/S291 BIL-01/S55 nobody else would find it", s.inQueue(t, 1)+" "+s.closes(t, 1, s.ref(t, 1), why), "1 2:short 1:below_cost|1|1| สมมติ เจ้าของ true")
}

// What somebody who may not see costs gets is the same before and after somebody else closes what is about costs, and as in a shop where it never was.
func TestClosingWhatIsAboutCostsLeavesTheShortLines(t *testing.T) {
	said := map[bool]string{}
	for _, isBelow := range []bool{true, false} {
		s := withClosers(t)
		low := s.cheap(t)
		s.send(t, 1, event(1), "1", body(bill(1, low, pieces(1, 3))))
		s.asBefore(t)
		if !isBelow {
			s.run(t, "alter table sale.sale_check disable trigger keep; delete from sale.sale_check where why = 'below_cost'; alter table sale.sale_check enable trigger keep")
		}
		see := func() string {
			who, all := of(4), ""
			who.seesQueue = true
			for things := range 3 {
				all += s.closes(t, 4, seen{event(1), 1, int64(things)}.String(), why) + " "
			}
			return all + s.inQueue(t, 4) + times.ReplaceAllString(body(s.page(t, of(4), nil))+body(s.details(t, who, 1)), "then")
		}
		before := see()
		if !strings.HasPrefix(before, "not_found not_found not_found |0||1") || !strings.Contains(before, `"isShort":true`) {
			t.Errorf("BIL-01/S291 %s", before)
		}
		ref := ""
		if isBelow {
			ref = s.ref(t, 3)
			equal(t, "BIL-01/S291 who sees costs", s.closes(t, 3, ref, why), "สมมติ สาม false")
			equal(t, "BIL-01/S291 sent again", s.closes(t, 3, ref, why), "สมมติ สาม false")
			equal(t, "BIL-01/S291 another reason, and another person", s.closes(t, 3, ref, "สมมติ อื่น")+", "+s.closes(t, 1, ref, why), "entry_closed สมมติ สาม, entry_closed สมมติ สาม")
			equal(t, "BIL-01/S291 once, and it still waits for a lot", s.rows(t, closings)+"|"+s.inQueue(t, 3)+"|"+s.shown(t, 1), "1 3 f "+why+"||0||1|false true true short")
			equal(t, "BIL-01/S291 BIL-01/S55 who does not see costs", see(), before)
		}
		s.send(t, 1, event(1), "1", body(with(bill(1, low, pieces(1, 3)), func(b *Bill) { b.Total = new(int64(1)) })))
		equal(t, "BIL-01/S294 something else came", s.entries(t, of(4)), "1 2:short +other_content")
		if isBelow {
			equal(t, "BIL-01/S294 the first closing sent again", s.closes(t, 3, ref, why), "สมมติ สาม false")
		}
		equal(t, "BIL-01/S294 all of it", s.closes(t, 3, s.ref(t, 3), why)+" "+s.shown(t, 1), "สมมติ สาม false false false - ")
		if isBelow {
			equal(t, "BIL-01/S294 and the first once more", s.closes(t, 3, ref, why), "สมมติ สาม false")
		}
		said[isBelow] = before + see()
	}
	equal(t, "BIL-01/S291 BIL-01/S55", said[true], said[false])
}

func TestWhatHasNoBackorderStaysInTheQueue(t *testing.T) {
	s := withClosers(t)
	unknown, odd := pieces(1, 3), pieces(1, 3)
	unknown.Product, odd.Factor = 99, 0
	s.send(t, 1, event(1), "1", body(bill(1, unknown)))
	s.send(t, 1, event(2), "2", body(bill(2, odd)))
	equal(t, "BIL-01/S292", s.rows(t, "select count(*) from stock.backorder")+" "+s.rows(t, "select count(*) from sale.sale_check where why = 'short'"), "0 0")
	if got := s.inQueue(t, 3); !strings.HasSuffix(got, "|2|2 1|") {
		t.Errorf("BIL-01/S292 both wait for people: %s", got)
	}
	s.send(t, 1, event(3), "3", body(bill(3, pieces(1, 3), soaps(600, 1000))))
	equal(t, "BIL-01/S292 each line that was short has one", s.rows(t, "select concat_ws(' ', c.line_id, b.qty) from sale.sale_check c left join stock.backorder b on b.ref = 'sale.sale_line:' || c.line_id where c.why = 'short' order by c.id"), "3 3, 4 100")
}

func TestShortBillsOnceTheirGoodsAreKnown(t *testing.T) {
	s := withClosers(t)
	s.send(t, 1, event(1), "1", body(bill(1, pieces(1, 5))))
	s.send(t, 1, event(2), "2", body(bill(2, pieces(1, 2))))
	s.receive(t, 2, 1, 9, nil, nil)
	const nobody = "|0||2 1"
	equal(t, "BIL-01/S293 some of it", s.fills(t, 1, 2, 2, 3)+" "+s.shown(t, 1), "ok false true true short")
	equal(t, "BIL-01/S293 all of it", s.fills(t, 1, 3, 2, 2)+" "+s.shown(t, 1)+" "+s.inQueue(t, 3), "ok false true false short "+nobody)
	equal(t, "BIL-01/S293 all came back before it had a lot", s.gives(t, till, 2, 1, asks(2000, without(1, 2, unchecked)))+" "+s.shown(t, 2)+" "+s.inQueue(t, 3), "RF-RX-2569-12-A-000002-1 2000 false true false short "+nobody)
	equal(t, "BIL-01/S293 what filled it was undone", s.voided(t, 2)+" "+s.shown(t, 1)+" "+s.inQueue(t, 3), "<nil> false true true short "+nobody)
}

func TestShortBillsWithANewReason(t *testing.T) {
	s := withClosers(t)
	s.record(t, till, 1, bill(1, pieces(1, 5)))
	s.record(t, till, 2, wrong(2, soaps(1, 1000)))
	s.send(t, 1, event(3), "3", body(bill(3, pieces(1, 5))))
	one := took(1, 1, fields{"lines": lines(back(1, 0, 2, unchecked)), "amountSatang": 2000, "payments": inWays(2000)})
	equal(t, "a return that a device made alone", s.brings(t, 1, "", one), "ok")
	if got := s.inQueue(t, 3); !strings.HasPrefix(got, "1 1:short ") || !strings.Contains(got, "return_no_lot, 2 total_other|2|2 1|3") {
		t.Errorf("BIL-01/S294 it came last, so it is the first: %s", got)
	}
	if at := s.page(t, of(3), nil).Entries[0].Since; s.rows(t, fmt.Sprintf("select (created_at = timestamptz '%s')::text from sale.sale_return", at.Format(time.RFC3339Nano))) != "true" {
		t.Errorf("BIL-01/S294 since the return came: %s", at)
	}
	other := with(bill(3, pieces(1, 5)), func(b *Bill) { b.Total = new(int64(1)) })
	s.send(t, 1, event(3), "3", body(other))
	equal(t, "BIL-01/S294 something else came as the same bill", strings.SplitN(s.inQueue(t, 3), ",", 2)[0], "3 1:short +other_content")
	equal(t, "BIL-01/S294 closed", s.closes(t, 3, s.ref(t, 3), why)+" "+s.shown(t, 3), "สมมติ สาม false false false - ")
}

// The name of the reason is written in the queries too.
func TestTheReasonOfTheStock(t *testing.T) {
	equal(t, "BIL-01/S290", string(stock.LacksStock), "short")
}
