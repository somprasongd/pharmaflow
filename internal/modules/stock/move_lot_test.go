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
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

const (
	sell, hold, waste = stockapi.Sellable, stockapi.Quarantined, stockapi.ToDestroy
	household         = "update catalog.product set kind = 'household', kind_by = 1, kind_at = now(), needs_pharmacist = false where id = 2"
)

var druggist, helper = db.Actor{Shop: 1, Staff: 3}, db.Actor{Shop: 1, Staff: 4}

// holding has product 1, of which nobody knows the kind, and 2, which is no drug. 3 is a pharmacist with a licence, and 4 an assistant.
func holding(t *testing.T, all ...Receipt) (*Service, *pgxpool.Pool) {
	t.Helper()
	s, pool := shelf(t)
	run(t, pool, household+`; insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เภสัชกร', 'ภ.0'), (1, 'สมมติ ผู้ช่วย', null);
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 3, 'pharmacist'), (1, 4, 'assistant')`)
	s.stocked(t, all...)
	return s, pool
}

func run(t *testing.T, pool *pgxpool.Pool, sql string) {
	t.Helper()
	if err := dbtest.Exec(t, pool, sql); err != nil {
		t.Fatal(err)
	}
}

// moved is the number of the move, or the refusal with the fields that are wrong.
func (s *Service) moved(t *testing.T, who db.Actor, lot int64, key byte, from, to stockapi.LotPart, qty int32, reason string) string {
	t.Helper()
	out, err := s.moveLot(t.Context(), who, lot, [16]byte{key}, stockapi.LotMoveRequest{StaffId: who.Staff, From: from, To: to, Qty: qty, Reason: reason})
	if p, is := errors.AsType[*problem.Problem](err); is {
		text := p.Code
		for _, f := range p.Fields {
			text += " " + f.Name
		}
		return text
	} else if err != nil {
		return said(err)
	} else if time.Since(out.At).Abs() > time.Minute {
		t.Errorf("STK-05/S9 at %s", out.At)
	}
	return fmt.Sprint(out.MoveId)
}

func TestMoveLot(t *testing.T) {
	s, pool := holding(t, in(1, 1, 10, new("2099-12-31")), in(2, 2, 5, nil))
	const why = "สมมติ กล่องบุบ"
	for i, one := range []struct {
		scenario string
		from, to stockapi.LotPart
		qty      int32
		reason   string
		want     string
		left     string
	}{
		{"STK-05/S5", sell, hold, 6, " " + why + " ", "1", "1 sellable 4, 1 quarantined 6"},
		{"STK-05/S5", hold, sell, 1, why, "2", "1 sellable 5, 1 quarantined 5"},
		{"STK-05/S5", sell, waste, 2, why, "3", "1 to_destroy 2, 1 sellable 3, 1 quarantined 5"},
		{"STK-05/S5", hold, waste, 1, why, "4", "1 to_destroy 3, 1 sellable 3, 1 quarantined 4"},
		{"STK-05/S5", waste, hold, 3, why, "5", "1 sellable 3, 1 quarantined 7"},
		{"STK-05/S5", waste, sell, 1, why, "invalid to", ""},
		{"STK-05/S5", hold, hold, 1, why, "invalid to", ""},
		{"STK-05/S5", hold, "made-up", 1, why, "invalid to", ""},
		{"STK-05/S5", "made-up", hold, 1, why, "invalid from", ""},
		{"STK-05/S6", sell, hold, 0, " - ", "invalid reason qty", ""},
		{"STK-05/S6", sell, hold, -1, strings.Repeat("ก", 201), "invalid reason qty", ""},
		{"STK-05/S7", sell, hold, 4, why, "short [{stock.lot_move:6 1}]", ""},
		{"STK-05/S7", waste, hold, 1, why, "short [{stock.lot_move:7 1}]", ""},
	} {
		equal(t, fmt.Sprintf("%s %d", one.scenario, i), s.moved(t, druggist, 1, byte(i+1), one.from, one.to, one.qty, one.reason), one.want)
		if one.left == "" {
			one.left = "1 sellable 3, 1 quarantined 7"
		}
		equal(t, fmt.Sprintf("%s %d what is left", one.scenario, i), has(t, pool), one.left+", 2 sellable 5")
	}
	equal(t, "STK-05/S9 who and why", rows(t, pool, "select distinct concat_ws(' ', created_by, reason) from stock.lot_move"), "3 "+why)
	equal(t, "STK-05/S9 the trace", rows(t, pool, "select concat_ws(' ', action, entity, entity_id, staff_id, reason, after) from platform.audit_log order by id limit 1"),
		`lot.moved stock.lot_move 1 3 {"qty": 6, "lot_id": 1, "to_status": "quarantined", "from_status": "sellable"}`)
	equal(t, "STK-05/S9 one for each", rows(t, pool, "select concat_ws(' ', count(*), count(*) filter (where concat(before, after, reason) like '%กล่องบุบ%')) from platform.audit_log"), "5 0")
	const add = "select set_config('pf.action', 'made.up', true); insert into stock.lot_move (lot_id, event_id, from_status, to_status, qty, reason"
	for sql, want := range map[string]string{
		"update stock.lot_move set qty = 1": "42501 ",
		"delete from stock.lot_move":        "42501 ",
		add + ", created_by) values (1, gen_random_uuid(), 'sellable', 'quarantined', 1, 'x', 1)": "42501 ",
		add + ") values (1, gen_random_uuid(), 'to_destroy', 'sellable', 1, 'x')":                 "23514 lot_move_way",
	} {
		equal(t, "STK-05/S9 "+sql, said(s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error { _, err := tx.Exec(ctx, sql); return err })), want)
	}

	run(t, pool, "alter table stock.stock_movement add constraint made_up check (type <> 'to_destroy' or status <> 'to_destroy') not valid") // the last thing that it writes
	before := has(t, pool) + moves(t, pool)
	equal(t, "STK-05/S10", s.moved(t, owner, 1, 99, sell, waste, 1, why), "23514 made_up")
	equal(t, "STK-05/S10 nothing is left of it", has(t, pool)+moves(t, pool)+rows(t, pool, "select count(*)::text from stock.lot_move"), before+"5")
}

func TestMoveLotSentAgain(t *testing.T) {
	s, pool := holding(t, in(1, 1, 10, new("2099-12-31")), in(2, 1, 10, nil), in(3, 2, 10, nil))
	equal(t, "STK-05/S8", s.moved(t, druggist, 1, 1, sell, hold, 6, "x1")+s.moved(t, druggist, 1, 2, hold, sell, 2, "x1"), "12")
	run(t, pool, "update stock.lot set exp_date = '2020-01-01' where id = 1")
	before := has(t, pool) + moves(t, pool)
	equal(t, "STK-05/S8 again", s.moved(t, druggist, 1, 1, sell, hold, 6, " x1"), "1")
	equal(t, "STK-05/S8 again, though it has expired", s.moved(t, druggist, 1, 2, hold, sell, 2, "x1"), "2")
	for what, got := range map[string]string{
		"another lot": s.moved(t, druggist, 2, 1, sell, hold, 6, "x1"), "a lot of another product": s.moved(t, druggist, 3, 1, sell, hold, 6, "x1"), "from another part": s.moved(t, druggist, 1, 1, waste, hold, 6, "x1"),
		"another way": s.moved(t, druggist, 1, 1, sell, waste, 6, "x1"), "fewer": s.moved(t, druggist, 1, 1, sell, hold, 5, "x1"), "another reason": s.moved(t, druggist, 1, 1, sell, hold, 6, "x2"),
	} {
		equal(t, "STK-05/S8 "+what, got, "request_reused")
	}
	equal(t, "STK-05/S8 nothing moved", has(t, pool)+moves(t, pool), before)

	const other = "select set_config('pf.action', 'made.up', true), set_config('pf.staff_id', '1', true); insert into stock.lot_move (shop_id, lot_id, event_id, from_status, to_status, qty, reason) values (1, 3, '03000000-0000-0000-0000-000000000000', 'sellable', 'quarantined', 1, 'x1')"
	if err := dbtest.Meanwhile(t, pool, other, func() error {
		equal(t, "STK-05/S8 of another product at the same moment", s.moved(t, druggist, 1, 3, sell, hold, 1, "x1"), "request_reused")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	got := s.atOnce(t, pool, func() string { return s.moved(t, druggist, 2, 4, sell, hold, 6, "x1") }, func() string { return s.moved(t, owner, 2, 4, sell, hold, 6, "x1") })
	if one, two, _ := strings.Cut(got, "|"); one != two || strings.Contains(one, " ") {
		t.Errorf("STK-05/S8 the same at the same moment: %s", got)
	}
	equal(t, "STK-05/S8 it moved once", has(t, pool), "1 sellable 6, 1 quarantined 4, 2 sellable 4, 2 quarantined 6, 3 sellable 10")
}

// atOnce lets both wait for product 1, the first one before the other, and gives what they say.
func (s *Service) atOnce(t *testing.T, pool *pgxpool.Pool, first, second func() string) string {
	t.Helper()
	one, two := make(chan string, 1), make(chan string, 1)
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		if err := Lock(ctx, tx, []int64{1}); err != nil {
			return err
		}
		go func() { one <- first() }()
		if err := waiting(t, pool, "1"); err != nil {
			return err
		}
		go func() { two <- second() }()
		return waiting(t, pool, "2")
	}); err != nil {
		t.Fatal(err)
	}
	return soon.From(t, "the first", one) + "|" + soon.From(t, "the second", two)
}

func TestMoveWhileABillComes(t *testing.T) {
	s, pool := holding(t, in(1, 1, 5, nil))
	move := func(key byte) func() string {
		return func() string { return s.moved(t, druggist, 1, key, sell, hold, 3, "x1") }
	}
	bill := func(ref int, qty int32) func() string {
		return func() string { return s.take(t, owner, out(ref, 1, qty)) }
	}
	equal(t, "STK-05/S16 the move first", s.atOnce(t, pool, move(1), bill(1, 1))+has(t, pool), "1|[{sale.sale_line:1 1 1}]1 sellable 1, 1 quarantined 3")
	equal(t, "STK-05/S16 the move first, and too few are left", s.atOnce(t, pool, func() string { return s.moved(t, druggist, 1, 2, sell, waste, 1, "x1") }, bill(2, 1))+has(t, pool),
		"2|[] short [{sale.sale_line:2 1}]1 to_destroy 1, 1 quarantined 3")
	s.stocked(t, in(2, 1, 4, nil))
	equal(t, "STK-05/S16 the bill first", s.atOnce(t, pool, bill(3, 2), func() string { return s.moved(t, druggist, 2, 3, sell, hold, 3, "x1") })+has(t, pool),
		"[{sale.sale_line:3 2 2}]|short [{stock.lot_move:3 1}]1 to_destroy 1, 1 quarantined 3, 2 sellable 2")
}

func TestWhoMayMoveLot(t *testing.T) {
	s, pool := holding(t, in(1, 1, 10, new("2099-12-31")), in(2, 2, 10, nil), in(3, 1, 10, nil))
	key := byte(0)
	move := func(who db.Actor, lot int64, from, to stockapi.LotPart) string {
		key++
		if got := s.moved(t, who, lot, key, from, to, 1, "x1"); strings.Trim(got, "0123456789") != "" {
			return got
		}
		return "moved"
	}
	for lot := range int64(3) {
		equal(t, "STK-05/S12 no pharmacist for the other ways", move(owner, lot+1, sell, hold)+move(owner, lot+1, sell, hold)+move(owner, lot+1, hold, waste)+move(owner, lot+1, waste, hold)+move(owner, lot+1, sell, waste), strings.Repeat("moved", 5))
	}
	for _, one := range []struct {
		scenario, before string
		who              db.Actor
		lot              int64
		want             string
	}{
		{"STK-05/S11 an assistant", "", helper, 2, "forbidden"},
		{"STK-05/S11 another shop", "", branch, 2, "lot_not_found"},
		{"STK-05/S11 no such lot", "", owner, 99, "lot_not_found"},
		{"STK-05/S12 nobody knows the kind", "", owner, 1, "needs_pharmacist"},
		{"STK-05/S12 nobody knows the kind, by a pharmacist", "", druggist, 1, "moved"},
		{"STK-05/S13 S12 nobody knows the day", "", owner, 3, "needs_pharmacist"},
		{"STK-05/S13 S12 nobody knows the day, by a pharmacist", "", druggist, 3, "moved"},
		{"STK-05/S12 a drug", "update catalog.product set kind = 'drug', kind_by = 1, kind_at = now() where id = 1", owner, 1, "needs_pharmacist"},
		{"STK-05/S12 no drug", "", owner, 2, "moved"},
		{"STK-05/S12 it may be one", "update catalog.product set trade_name = 'ยาสมมติ', named_like_drug = true where id = 2", owner, 2, "needs_pharmacist"},
		{"POS-03/S134 merged into a drug", "update catalog.product set named_like_drug = false where id = 2; insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) select 1, 2, 1, id, 1, 1 from catalog.product_unit where product_id = 1 and is_base", owner, 2, "needs_pharmacist"},
		{"POS-03/S135 split", "update catalog.product_merge set undone_at = now(), undone_by = 1", owner, 2, "moved"},
		{"STK-05/S13 a pharmacist", "update stock.lot set exp_date = '2020-01-01'", druggist, 1, "lot_expired"},
		{"STK-05/S13 no drug", "update catalog.product set named_like_drug = false where id = 2", owner, 2, "lot_expired"},
		{"STK-05/S12 the licence is gone", "update stock.lot set exp_date = null; delete from org.staff_shop where staff_id = 3; update org.staff set license_no = null where id = 3; insert into org.staff_shop (shop_id, staff_id, role) values (1, 3, 'owner')", druggist, 1, "needs_pharmacist"},
	} {
		if one.before != "" {
			run(t, pool, one.before)
		}
		equal(t, one.scenario, move(one.who, one.lot, hold, sell), one.want)
	}
	if err := dbtest.Meanwhile(t, pool, "update org.staff set updated_at = now() where id = 1; insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'adjust-stock', false)", func() error {
		equal(t, "STK-05/S11 taken away on the way", move(owner, 2, sell, hold), "forbidden")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestHeldIsNotSold(t *testing.T) {
	s, pool := holding(t)
	equal(t, "STK-05/S15 what waits for goods", s.take(t, owner, out(1, 1, 3)), "[] short [{sale.sale_line:1 3}]")
	s.stocked(t, in(1, 1, 10, nil))
	equal(t, "STK-05/S15", s.moved(t, druggist, 1, 1, sell, hold, 6, "x1")+s.moved(t, druggist, 1, 2, sell, waste, 3, "x1"), "12")
	onDevice := func() (text string) {
		if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
			lots, err := LotsForDevice(ctx, r, []int64{1})
			for _, l := range lots {
				text += fmt.Sprint(l.ID, " ", l.Sellable, " ", l.Quarantined, " ", l.ToDestroy)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return text
	}
	equal(t, "STK-05/S15 the device", onDevice(), "1 1 6 3")
	equal(t, "STK-05/S15 a backorder", s.fill(t, owner, 1, 1, 1, 2), "short [{purchase.goods_receipt_line:1 1}]")
	equal(t, "STK-05/S15 a bill", s.take(t, owner, out(2, 1, 2)), "[{sale.sale_line:2 1 1}] short [{sale.sale_line:2 1}]")
	equal(t, "STK-05/S15 a seller who names it", s.take(t, owner, picked(out(3, 1, 2), 1, 2)), "[] short [{sale.sale_line:3 2 lot_held 1}]")
	equal(t, "STK-05/S15 let go", s.moved(t, druggist, 1, 3, hold, sell, 4, "x1")+onDevice(), "31 4 2 3")
	equal(t, "STK-05/S15 let go, a backorder and a bill", s.fill(t, owner, 1, 1, 1, 3)+s.take(t, owner, out(4, 1, 1)), "1 3[{sale.sale_line:4 1 1}]")

	s.stocked(t, in(2, 1, 5, nil))
	equal(t, "STK-05/S14", s.moved(t, druggist, 2, 4, sell, hold, 2, "x1")+s.moved(t, druggist, 2, 5, sell, waste, 1, "x1"), "45")
	equal(t, "STK-05/S14 the receipt is voided", said(s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		return s.VoidReceived(ctx, tx, []string{"purchase.goods_receipt_line:2"}, "สมมติ")
	}))+has(t, pool), "<nil>1 to_destroy 3, 1 quarantined 2")
	equal(t, "STK-05/S14 nothing moves any more", s.moved(t, druggist, 2, 6, hold, waste, 1, "x1"), "lot_voided")
}
