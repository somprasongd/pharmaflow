package stock

import (
	"context"
	"errors"
	"fmt"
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
	out, err := s.lot(t.Context(), owner, 1)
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
		"lot.corrected stock.lot 1 1 สมมติ ดูจากกล่อง MADE-UP 1, lot.corrected stock.lot 1 3 สมมติ ดูจากกล่อง MADE-UP 1 MADE-UP 2, lot.corrected stock.lot 1 1 สมมติ ดูจากกล่อง MADE-UP 2")
	equal(t, "STK-11/S8 nothing moved", has(t, pool)+" "+moves(t, pool), before+" "+moved)
}

func TestWrongCorrections(t *testing.T) {
	s, pool := correcting(t)
	made := in(2, 1, 1, nil)
	made.Made = new("2026-06-01")
	s.stocked(t, made)
	blank, long := fix(0, "", "", "2099-01-01"), fix(0, strings.Repeat("ก", 51), "", "")
	blank.Reason, blank.LotNo, long.Reason = " - ", new(""), strings.Repeat("ก", 201)
	for name, one := range map[string]struct {
		lot  int64
		in   stockapi.LotCorrection
		want string
	}{
		"S3 no reason, and S2 a blank number":      {1, blank, "invalid reason lotNo"},
		"S3 too long":                              {1, long, "invalid reason lotNo"},
		"S3 nothing to read":                       {1, fix(0, "...", "", ""), "invalid lotNo"},
		"S3 not a day":                             {1, fix(0, "", "31/12/2026", "2026-02-30"), "invalid madeOn expiresOn"},
		"S3 Buddhist years":                        {1, fix(0, "", "2569-01-01", "2570-01-01"), "invalid madeOn expiresOn"},
		"S3 the wrong way round":                   {1, fix(0, "", "2099-02-01", "2099-01-31"), "invalid expiresOn"},
		"S3 before the day that was there":         {2, fix(0, "", "", "2026-05-31"), "invalid expiresOn"},
		"S2 a new value and clear":                 {1, fix(0, "X1", "", "", stockapi.LotNumber), "invalid clear.0"},
		"S2 clear what is not there to be cleared": {1, fix(0, "", "", "", "unitCost"), "invalid clear.0"},
		"S10 no such lot":                          {99, fix(0, "X1", "", ""), "lot_not_found"},
	} {
		equal(t, "STK-11/"+name, s.fixed(t, owner, one.lot, one.in), one.want)
	}
	equal(t, "STK-11/S10 of another shop", s.fixed(t, branch, 1, fix(0, "X1", "", "")), "lot_not_found")
	_, err := s.lot(t.Context(), branch, 1)
	equal(t, "STK-11/S10 read by another shop", said(err), said(ErrNoLot))
	if _, err := pool.Exec(t.Context(), "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'receive-goods', false)"); err != nil {
		t.Fatal(err)
	}
	equal(t, "STK-11/S10 the right has ended", s.fixed(t, second, 1, fix(0, "X1", "", "")), "forbidden")
	equal(t, "STK-11/S3 nothing was saved", changes(t, pool), "0")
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
	equal(t, "STK-11/S8 it is not sold any more", s.take(t, owner, out(2, 1, 1)), "short [{sale.sale_line:2 1}]")
	s.stocked(t, in(2, 1, 5, new("2099-06-01")))
	s.fixed(t, owner, 1, fix(3, "", "", "2099-07-01"))
	equal(t, "STK-11/S8 the other one first", s.take(t, owner, out(3, 1, 6)), "[{sale.sale_line:3 2 5} {sale.sale_line:3 1 1}]")
}

func TestSameLotNumber(t *testing.T) {
	s, pool := correcting(t)
	for i, one := range []struct {
		product int64
		no      string
		expires *string
	}{{1, "made-up 7", new("2099-12-31")}, {1, "MADE-UP 7", new("2099-11-30")}, {1, "MADE-UP 7", nil}, {1, "MADE-UP 70", nil}, {2, "MADE-UP 7", nil}} {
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
	equal(t, "STK-11/S5", s.fixed(t, owner, 1, fix(0, "MADE-UP 7", "", "2099-12-31")), "1 MADE-UP 7 - 2099-12-31 like 4 ? like 3 true like 2 false")
	equal(t, "STK-11/S5 they stay apart", has(t, pool), before)
}

func TestCorrectedBySomebodyElse(t *testing.T) {
	s, pool := correcting(t)
	first := fix(0, "MADE-UP 1", "", "2099-12-31")
	saved := s.fixed(t, owner, 1, first)
	equal(t, "STK-11/S7 sent again", s.fixed(t, owner, 1, first), saved)
	equal(t, "STK-11/S6 the same by another person", s.fixed(t, second, 1, first), "changed 1 MADE-UP 1")
	equal(t, "STK-11/S6 an old version", s.fixed(t, owner, 1, fix(0, "MADE-UP 2", "", "")), "changed 1 MADE-UP 1")
	equal(t, "STK-11/S6 no such version", s.fixed(t, owner, 1, fix(5, "MADE-UP 2", "", "")), "changed 1 MADE-UP 1")
	equal(t, "STK-11/S7 once", changes(t, pool), "1")
}

// waiting returns when so many others wait for a product.
func waiting(t *testing.T, pool *pgxpool.Pool, want string) error {
	t.Helper()
	const waits = "select count(*)::text from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())"
	for end := time.Now().Add(20 * time.Second); rows(t, pool, waits) != want; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			return errors.New("nobody waits for the product")
		}
	}
	return nil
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
	equal(t, "STK-11/S6 at the same moment", soon.From(t, "one", answers)+" "+soon.From(t, "the other", answers), "1 changed")
	equal(t, "STK-11/S6 once", changes(t, pool), "1")
}

func TestCorrectWhileGoodsMove(t *testing.T) {
	s, pool := correcting(t)
	version := int32(0)
	for _, move := range []func(ctx context.Context, tx *db.Tx) error{
		func(ctx context.Context, tx *db.Tx) error {
			_, err := s.Take(ctx, tx, []Sale{out(1, 1, 1)})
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
