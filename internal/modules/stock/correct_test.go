package stock

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

var second = db.Actor{Shop: 1, Staff: 3}

// correcting has lot 1 of product 1 as it came in without anything, and 3 who works in shop 1 too.
func correcting(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	s, pool := setup(t)
	if _, err := pool.Exec(t.Context(), "insert into org.staff (organization_id, name) values (1, 'สมมติ คนที่สอง'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 3, 'assistant')"); err != nil {
		t.Fatal(err)
	}
	s.stocked(t, in(1, 1, 10, nil))
	return s, pool
}

func fix(version int32, lotNo, made, expires string, clear ...stockapi.LotField) stockapi.LotCorrection {
	return stockapi.LotCorrection{Version: version, Reason: "สมมติ ดูจากกล่อง", LotNo: known(lotNo), MadeOn: known(made), ExpiresOn: known(expires), Clear: clear}
}

// fixed is the lot after a correction as "version number made expires", with "same" when nothing was new and the other lots of the
// number, or the refusal with the fields that are wrong and the version now.
func (s *Service) fixed(t *testing.T, who db.Actor, lot int64, in stockapi.LotCorrection) string {
	t.Helper()
	out, err := s.correct(t.Context(), who, lot, in)
	if p, ok := errors.AsType[*problem.Problem](err); ok {
		text := p.Code
		for _, f := range p.Fields {
			text += " " + f.Name
		}
		if p.Kind == problem.Conflict {
			text += fmt.Sprint(" ", out.Lot.Version, " ", orDash(out.Lot.LotNo))
		}
		return text
	} else if err != nil {
		return said(err)
	}
	text := fmt.Sprint(out.Lot.Version, " ", orDash(out.Lot.LotNo), " ", orDash(out.Lot.MadeOn), " ", orDash(out.Lot.ExpiresOn))
	if !out.IsChanged {
		text += " same"
	}
	for _, one := range out.SameLots {
		differs := "?"
		if one.IsExpiryDifferent != nil {
			differs = fmt.Sprint(*one.IsExpiryDifferent)
		}
		text += fmt.Sprintf(" like %d %s", one.Id, differs)
	}
	return text
}

func orDash(text *string) string {
	if text == nil {
		return "-"
	}
	return *text
}

func TestCorrectLot(t *testing.T) {
	s, pool := correcting(t)
	before, moved := has(t, pool), moves(t, pool)
	equal(t, "STK-11/S1 fill in", s.fixed(t, owner, 1, fix(0, " MADE-UP 1 ", "2026-01-01", "2099-12-31")), "1 MADE-UP 1 2026-01-01 2099-12-31")
	equal(t, "STK-11/S2 only one field", s.fixed(t, second, 1, fix(1, "MADE-UP 2", "", "")), "2 MADE-UP 2 2026-01-01 2099-12-31")
	equal(t, "STK-11/S2 clear", s.fixed(t, owner, 1, fix(2, "", "", "", stockapi.LotNumber, stockapi.LotMade)), "3 - - 2099-12-31")
	equal(t, "STK-11/S7 nothing new", s.fixed(t, owner, 1, fix(3, "", "", "2099-12-31", stockapi.LotMade)), "3 - - 2099-12-31 same")
	out, err := s.lot(t.Context(), owner, 1, nil)
	history := ""
	for _, c := range out.Changes {
		if time.Since(c.At).Abs() > time.Minute {
			t.Errorf("STK-11/S1 at %s", c.At)
		}
		history += fmt.Sprintf("%d %s %s: %s %s %s > %s %s %s|", c.Version, *c.By, c.Reason, orDash(c.Before.LotNo), orDash(c.Before.MadeOn), orDash(c.Before.ExpiresOn), orDash(c.After.LotNo), orDash(c.After.MadeOn), orDash(c.After.ExpiresOn))
	}
	equal(t, "STK-11/S1 the history", fmt.Sprint(history, err, out.Lot.Version), "3 สมมติ เจ้าของ สมมติ ดูจากกล่อง: MADE-UP 2 2026-01-01 2099-12-31 > - - 2099-12-31|"+
		"2 สมมติ คนที่สอง สมมติ ดูจากกล่อง: MADE-UP 1 2026-01-01 2099-12-31 > MADE-UP 2 2026-01-01 2099-12-31|1 สมมติ เจ้าของ สมมติ ดูจากกล่อง: - - - > MADE-UP 1 2026-01-01 2099-12-31|<nil> 3")
	equal(t, "STK-11/S1 the audit log", rows(t, pool, "select concat_ws(' ', action, entity, entity_id, staff_id, reason, before ->> 'lot_no', after ->> 'lot_no') from platform.audit_log order by id"),
		"lot.corrected stock.lot 1 1 MADE-UP 1, lot.corrected stock.lot 1 3 MADE-UP 1 MADE-UP 2, lot.corrected stock.lot 1 1 MADE-UP 2")
	equal(t, "STK-11/S8 nothing moved", has(t, pool)+" "+moves(t, pool), before+" "+moved)
}

func TestWrongCorrections(t *testing.T) {
	s, pool := correcting(t)
	made := in(2, 1, 1, nil)
	made.Made = new("2026-06-01")
	over := in(3, 1, 1, new("2099-12-31"))
	s.stocked(t, made, over)
	blank, long := fix(0, "", "", "2099-01-01"), fix(0, strings.Repeat("ก", 51), "", "")
	blank.Reason, blank.LotNo, long.Reason = " - ", new(""), strings.Repeat("ก", 201)
	for name, one := range map[string]struct {
		lot  int64
		in   stockapi.LotCorrection
		want string
	}{
		"S3 no reason, and S2 a blank number":       {1, blank, "invalid reason lotNo"},
		"S3 too long":                               {1, long, "invalid reason lotNo"},
		"S3 nothing to read":                        {1, fix(0, "...", "", ""), "invalid lotNo"},
		"S3 not a day":                              {1, fix(0, "", "31/12/2026", "2026-02-30"), "invalid madeOn expiresOn"},
		"S3 Buddhist years":                         {1, fix(0, "", "2569-01-01", "2570-01-01"), "invalid madeOn expiresOn"},
		"S3 the wrong way round":                    {1, fix(0, "", "2099-02-01", "2099-01-31"), "invalid expiresOn"},
		"S3 before the day that was there":          {2, fix(0, "", "", "2026-05-31"), "invalid expiresOn"},
		"S3 made after the last day that was there": {3, fix(0, "", "2100-01-01", ""), "invalid madeOn"},
		"S2 a new value and clear":                  {1, fix(0, "X1", "", "", stockapi.LotNumber), "invalid clear.0"},
		"S2 clear what is not there to be cleared":  {1, fix(0, "", "", "", "unitCost"), "invalid clear.0"},
		"S10 no such lot":                           {99, fix(0, "X1", "", ""), "lot_not_found"},
	} {
		equal(t, "STK-11/"+name, s.fixed(t, owner, one.lot, one.in), one.want)
	}
	equal(t, "STK-11/S10 of another shop", s.fixed(t, branch, 1, fix(0, "X1", "", "")), "lot_not_found")
	_, err := s.lot(t.Context(), branch, 1, nil)
	equal(t, "STK-11/S10 read by another shop", said(err), said(ErrNoLot))
	if _, err := pool.Exec(t.Context(), "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'receive-goods', false)"); err != nil {
		t.Fatal(err)
	}
	equal(t, "STK-11/S10 the right has ended", s.fixed(t, second, 1, fix(0, "X1", "", "")), "forbidden")
	equal(t, "STK-11/S3 nothing was saved", changes(t, pool), "0")
}

// again is a correction that says that the lot may be sold again though it was over on day.
func again(in stockapi.LotCorrection, day string) stockapi.LotCorrection {
	in.SellableAgainSeen = &day
	return in
}

func TestSellableAgain(t *testing.T) {
	s, pool := correcting(t)
	yesterday, today, before := *day(t, pool, -1), *day(t, pool, 0), *day(t, pool, -2)
	s.stocked(t, in(2, 2, 5, &yesterday), in(3, 2, 5, &yesterday))
	const lot = 2
	cleared := func(version int32) stockapi.LotCorrection { return fix(version, "", "", "", stockapi.LotExpires) }
	for name, one := range map[string]stockapi.LotCorrection{
		"cleared": cleared(0), "a day ahead": fix(0, "", "", "2099-12-31"), "today": fix(0, "", "", today), "with a number": fix(0, "X1", "", "2099-12-31"),
		"another day": again(cleared(0), before), "the new day": again(fix(0, "", "", "2099-12-31"), "2099-12-31"),
	} {
		equal(t, "STK-11/S14 "+name, s.fixed(t, owner, lot, one), "lot_sellable_again 0 -")
	}
	wrongWay := cleared(0)
	wrongWay.ExpiredSeen = &yesterday
	equal(t, "STK-11/S14 the answer to the other question", s.fixed(t, owner, lot, wrongWay), "lot_sellable_again 0 -")
	equal(t, "STK-11/S14 nothing was saved", changes(t, pool)+" "+s.take(t, owner, out(1, 2, 1)), "0 [] short [{sale.sale_line:1 1}]")
	equal(t, "STK-11/S14 the number and the day it was made", s.fixed(t, owner, lot, fix(0, "X1", "2020-01-01", "")), "1 X1 2020-01-01 "+yesterday)
	equal(t, "STK-11/S14 over before and after", s.fixed(t, owner, lot, again(fix(1, "", "", before), yesterday)), "lot_expired 1 X1")
	both := fix(1, "", "", before)
	both.ExpiredSeen = &before
	equal(t, "STK-11/S14 over before and after, seen", s.fixed(t, owner, lot, both), "2 X1 2020-01-01 "+before)
	equal(t, "STK-11/S14 somebody corrected it first", s.fixed(t, owner, lot, again(cleared(1), yesterday)), "changed 2 X1")
	equal(t, "STK-11/S14 the day before that", s.fixed(t, owner, lot, again(cleared(2), yesterday)), "lot_sellable_again 2 X1")
	for range 2 {
		equal(t, "STK-11/S14 seen, and sent again", s.fixed(t, owner, lot, again(cleared(2), before)), "3 X1 2020-01-01 -")
	}
	equal(t, "STK-11/S14 once, and it is sold", changes(t, pool)+" "+s.take(t, owner, out(2, 2, 1)), "3 [{sale.sale_line:2 2 1}]")

	const old = 3
	if _, err := pool.Exec(t.Context(), "alter table stock.lot drop constraint lot_expires_from_2000; update stock.lot set exp_date = '0026-12-31' where id = 3; alter table stock.lot add constraint lot_expires_from_2000 check (exp_date >= '2000-01-01') not valid"); err != nil {
		t.Fatal(err)
	}
	equal(t, "STK-11/S3 a year from before the rule", s.fixed(t, owner, old, fix(0, "X1", "", "")), "invalid expiresOn")
	equal(t, "STK-11/S14 cleared, from before the rule", s.fixed(t, owner, old, cleared(0)), "lot_sellable_again 0 -")
	equal(t, "STK-11/S14 the right day, from before the rule", s.fixed(t, owner, old, fix(0, "X1", "", "2099-12-31")), "lot_sellable_again 0 -")
	equal(t, "STK-11/S14 seen, from before the rule", s.fixed(t, owner, old, again(fix(0, "X1", "", "2099-12-31"), "0026-12-31")), "1 X1 - 2099-12-31 like 2 ?")
}

func TestLongHistoryOfLot(t *testing.T) {
	s, pool := correcting(t)
	if _, err := pool.Exec(t.Context(), "select set_config('pf.staff_id', '1', true); insert into stock.lot_change (shop_id, lot_id, version, lot_no, reason) select 1, 1, i, 'X' || i, 'สมมติ' from generate_series(1, 51) i"); err != nil {
		t.Fatal(err)
	}
	page := func(before *int32) string {
		out, err := s.lot(t.Context(), owner, 1, before)
		if err != nil {
			t.Fatal(err)
		}
		next := "the last"
		if out.Next != nil {
			next = fmt.Sprint("next ", *out.Next)
		}
		return fmt.Sprint(out.Lot.Version, ": ", len(out.Changes), " from ", out.Changes[0].Version, ", ", next)
	}
	equal(t, "STK-11/S15", page(nil), "51: 50 from 51, next 2")
	equal(t, "STK-11/S15 the next page", page(new(int32(2))), "51: 1 from 1, the last")
	equal(t, "STK-11/S15 just as many", page(new(int32(51))), "51: 50 from 50, the last")
}

func TestExpiredCorrection(t *testing.T) {
	s, pool := correcting(t)
	yesterday, today := *day(t, pool, -1), *day(t, pool, 0)
	seen := func(version int32, lotNo, expires, day string) stockapi.LotCorrection {
		one := fix(version, lotNo, "", expires)
		one.ExpiredSeen = known(day)
		return one
	}
	equal(t, "STK-11/S4 today", s.fixed(t, owner, 1, fix(0, "", "", today)), "1 - - "+today)
	equal(t, "STK-11/S8 it is sold today", s.take(t, owner, out(1, 1, 1)), "[{sale.sale_line:1 1 1}]")
	equal(t, "STK-11/S4 nobody saw it", s.fixed(t, owner, 1, fix(1, "", "", yesterday)), "lot_expired 1 -")
	equal(t, "STK-11/S4 another day", s.fixed(t, owner, 1, seen(1, "", yesterday, today)), "lot_expired 1 -")
	equal(t, "STK-11/S4", s.fixed(t, owner, 1, seen(1, "", yesterday, yesterday)), "2 - - "+yesterday)
	equal(t, "STK-11/S4 another field", s.fixed(t, owner, 1, fix(2, "MADE-UP", "", "")), "3 MADE-UP - "+yesterday)
	equal(t, "STK-11/S8 it is not sold any more", s.take(t, owner, out(2, 1, 1)), "[] short [{sale.sale_line:2 1}]")
	s.stocked(t, in(2, 1, 5, new("2099-06-01")))
	equal(t, "STK-11/S8 a day ahead", s.fixed(t, owner, 1, again(fix(3, "", "", "2099-07-01"), yesterday)), "4 MADE-UP - 2099-07-01")
	equal(t, "STK-11/S8 the other one first", s.take(t, owner, out(3, 1, 6)), "[{sale.sale_line:3 2 5} {sale.sale_line:3 1 1}]")
}

func TestSameLotNumber(t *testing.T) {
	s, pool := correcting(t)
	for i, one := range []struct {
		product int64
		no      string
		expires *string
	}{{1, "made-up 7", new("2099-12-31")}, {1, "MADE-UP 7", new("2099-11-30")}, {1, "MADE-UP 7", nil}, {1, "MADE-UP 70", nil}, {1, "made -UP7", nil}, {2, "MADE-UP 7", nil}} {
		r := in(i+2, one.product, 1, one.expires)
		r.LotNo = &one.no
		s.stocked(t, r)
	}
	there := in(9, 1, 1, nil)
	there.LotNo = new("MADE-UP 7")
	if _, err := s.receive(t, branch, there); err != nil {
		t.Fatal(err)
	}
	before := has(t, pool)
	equal(t, "STK-11/S5", s.fixed(t, owner, 1, fix(0, "MADE-UP 7", "", "2099-12-31")), "1 MADE-UP 7 - 2099-12-31 like 6 ? like 4 ? like 3 true like 2 false")
	equal(t, "STK-11/S5 they stay apart", has(t, pool), before)
	many := []Receipt{}
	for i := range mostSame + 1 {
		r := in(20+i, 2, 1, nil)
		r.LotNo = new("MADE-UP 8")
		many = append(many, r)
	}
	s.stocked(t, many[1:]...)
	for i, want := range []string{"50 false", "50 true"} {
		answer, err := s.correct(t.Context(), owner, 7, fix(int32(i), "MADE-UP 8", "", fmt.Sprintf("2099-12-1%d", i)))
		equal(t, "STK-11/S5 as many as it shows, and one more", fmt.Sprint(len(answer.SameLots), " ", answer.HasMoreSameLots, err), want+" <nil>")
		s.stocked(t, many[0])
	}
}

func TestCorrectedBySomebodyElse(t *testing.T) {
	s, pool := correcting(t)
	first := fix(0, "MADE-UP 1", "", "2099-12-31")
	saved := s.fixed(t, owner, 1, first)
	equal(t, "STK-11/S7 sent again", s.fixed(t, owner, 1, first), saved)
	equal(t, "STK-11/S6 the same by another person", s.fixed(t, second, 1, first), "changed 1 MADE-UP 1")
	equal(t, "STK-11/S6 an old version", s.fixed(t, owner, 1, fix(0, "MADE-UP 2", "", "")), "changed 1 MADE-UP 1")
	equal(t, "STK-11/S6 no such version", s.fixed(t, owner, 1, fix(5, "MADE-UP 2", "", "")), "changed 1 MADE-UP 1")
	reason := first
	reason.Reason = "สมมติ อย่างอื่น"
	equal(t, "STK-11/S7 another reason", s.fixed(t, owner, 1, reason), "changed 1 MADE-UP 1")
	equal(t, "STK-11/S7 once", changes(t, pool), "1")
	s.fixed(t, second, 1, fix(1, "MADE-UP 2", "", ""))
	equal(t, "STK-11/S7 sent again after somebody else", s.fixed(t, owner, 1, first)+", "+changes(t, pool), "2 MADE-UP 2 - 2099-12-31, 2")
}

func TestCorrectAtOnce(t *testing.T) {
	s, pool := correcting(t)
	answers := make(chan string, 2)
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		if err := Lock(ctx, tx, []int64{1}); err != nil {
			return err
		}
		for who, no := range map[db.Actor]string{owner: "MADE-UP 1", second: "MADE-UP 2"} {
			go func() { answers <- strings.Fields(s.fixed(t, who, 1, fix(0, no, "", "")))[0] }()
		}
		return waiting(t, pool, "2")
	}); err != nil {
		t.Fatal("STK-11/S6 ", err)
	}
	both := []string{soon.From(t, "one", answers), soon.From(t, "the other", answers)}
	slices.Sort(both) // the one that was first can say so last
	equal(t, "STK-11/S6 at the same moment", strings.Join(both, " "), "1 changed")
	equal(t, "STK-11/S6 once", changes(t, pool), "1")
}

func TestCorrectWhileGoodsMove(t *testing.T) {
	s, pool := correcting(t)
	version := int32(0)
	for _, move := range []func(ctx context.Context, tx *db.Tx) error{
		func(ctx context.Context, tx *db.Tx) error {
			_, err := s.Take(ctx, tx, time.Now(), []Sale{out(1, 1, 1)})
			return err
		},
		func(ctx context.Context, tx *db.Tx) error {
			return s.Move(ctx, tx, []Movement{{Ref: "stock.made_up:1", Type: QuarantineIn, Lot: 1, From: Sellable, To: Quarantined, Qty: 2, Reason: "สมมติ"}})
		},
		func(ctx context.Context, tx *db.Tx) error {
			_, err := s.Receive(ctx, tx, []Receipt{in(2, 1, 5, nil)})
			return err
		},
	} {
		answer := make(chan string, 1)
		if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
			if err := Lock(ctx, tx, []int64{1}); err != nil {
				return err
			}
			go func() { answer <- s.fixed(t, second, 1, fix(version, "MADE-UP", "", *day(t, pool, int(version)+1))) }()
			if err := waiting(t, pool, "1"); err != nil {
				return err
			}
			// Who has the lot while it waits for the product would wait for ever, together with the move below.
			if _, err := tx.Exec(ctx, "select from stock.lot where shop_id = 1 and id = 1 for no key update nowait"); err != nil {
				return err
			}
			return move(ctx, tx)
		}); err != nil {
			t.Fatalf("STK-11/S8 %d: %v", version, err)
		}
		version++
		equal(t, "STK-11/S8 it goes on after that", soon.From(t, "the correction", answer), fmt.Sprintf("%d MADE-UP - %s", version, *day(t, pool, int(version))))
	}
	equal(t, "STK-11/S8 all of it moved", has(t, pool), "1 sellable 7, 1 quarantined 2, 2 sellable 5")
}

func TestVersionOfExpiringLots(t *testing.T) {
	s, pool := shelf(t)
	s.stocked(t, in(1, 1, 1, day(t, pool, 5)))
	version := func() string { return s.page(t, owner, stockapi.Within30, nil).Version }
	first := version()
	s.fixed(t, owner, 1, fix(0, "", "2026-01-01", ""))
	equal(t, "STK-11/S9 nothing that the list shows", version(), first)
	s.fixed(t, owner, 1, fix(1, "", "", *day(t, pool, 6)))
	later := version()
	s.fixed(t, owner, 1, fix(2, "MADE-UP", "", ""))
	if named := version(); later == first || named == later {
		t.Errorf("STK-11/S9 the last day, and then the number: %s %s %s", first, later, named)
	}
}

func TestLotOfVoidedReceipt(t *testing.T) {
	s, pool := correcting(t)
	one, other := in(2, 1, 1, nil), in(3, 1, 1, nil)
	one.LotNo, other.LotNo = new("MADE-UP 7"), new("MADE-UP 7")
	s.stocked(t, one, other)
	equal(t, "voided", said(s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		return s.VoidReceived(ctx, tx, []string{one.Ref}, "สมมติ")
	})), "<nil>")
	equal(t, "BUY-05/S22 only the other one", s.fixed(t, owner, 1, fix(0, "made-up 7", "", "")), "1 made-up 7 - - like 3 ?")
	equal(t, "BUY-05/S22 it stays", s.fixed(t, owner, 2, fix(0, "MADE-UP 8", "", "")), "lot_voided 0 MADE-UP 7")
	equal(t, "BUY-05/S22 nothing was saved", rows(t, pool, "select count(*)::text from stock.lot_change where lot_id = 2"), "0")
}
