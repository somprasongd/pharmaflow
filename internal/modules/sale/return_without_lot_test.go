package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

const (
	waiting = "select concat(l.backorder_id, ':', l.qty) from stock.backorder_left l order by l.backorder_id"
	moved   = "select concat_ws(' ', lot_id, type, qty_delta) from stock.stock_movement where type <> 'receive' order by id"
)

// fills is what somebody gets who fills a backorder: its code when it is refused.
func (s shop) fills(t *testing.T, backorder int64, by int, lot int64, qty int32) string {
	t.Helper()
	err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
		_, err := s.stock.FillBackorder(ctx, tx, stock.Fill{Backorder: backorder, By: fmt.Sprint("purchase.goods_receipt_line:", by), Lot: lot, Qty: qty})
		return err
	})
	if errors.Is(err, stock.ErrFilled) {
		return "filled"
	} else if err != nil {
		t.Fatal(err)
	}
	return "ok"
}

func TestWhatNeverHadALotComesBack(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 2, nil, nil)
	s.record(t, till, 1, bill(1, soaps(5, 1000), pieces(1, 3))) // 2 of lot 1 and 3 of none, and 3 of none
	went, no := s.rows(t, moved), "RF-RX-2569-12-A-000001-"
	equal(t, "BUY-04/S8 what waits", s.rows(t, waiting), "1:3, 2:3")
	equal(t, "BUY-04/S11 a part", s.gives(t, till, 1, 1, asks(1000, without(1, 1, sellable))), no+"1 1000")
	equal(t, "BUY-04/S8 BUY-04/S11 what waits, and no lot moved", s.rows(t, waiting)+"|"+s.rows(t, moved), "1:2, 2:3|"+went)
	equal(t, "BUY-04/S12 again", s.gives(t, till, 1, 1, asks(1000, without(1, 1, sellable)))+" "+s.rows(t, waiting), no+"1 1000 1:2, 2:3")
	equal(t, "BUY-04/S8 more than waits", s.gives(t, till, 1, 2, asks(3000, without(1, 3, unchecked)))+" "+s.gives(t, till, 1, 3, asks(3000, without(1, 1, unchecked), without(1, 2, unsellable)))+" "+s.rows(t, waiting), "returned_too_many 1 returned_too_many 1 1:2, 2:3")
	equal(t, "BUY-04/S11 all of the lot", s.gives(t, till, 1, 4, asks(2000, back(1, 1, 2, sellable)))+" "+s.rows(t, waiting), no+"2 2000 1:2, 2:3")
	equal(t, "BUY-04/S10 not all of it", s.gives(t, till, 1, 5, voids(asks(4000, without(1, 2, unchecked), without(2, 2, unchecked)))), "bill_not_whole 2")
	went = s.rows(t, moved)
	equal(t, "BUY-04/S10 the rest of the bill", s.gives(t, till, 1, 6, voids(asks(5000, without(1, 2, unchecked), without(2, 3, unsellable))))+" "+s.rows(t, waiting), no+"3 5000 1:0, 2:0")
	equal(t, "BUY-04/S14 nothing is kept apart, and the return says in what state it was", s.rows(t, moved)+"|"+s.rows(t, balances)+"|"+s.rows(t, "select concat_ws(' ', coalesce(lot_id::text, '-'), qty_base, condition) from sale.sale_return_line order by id"),
		went+"|1 sellable 2|- 1 sellable, 1 2 sellable, - 2 unchecked, - 3 unsellable")
	is := s.returnsOf(t, 1)
	equal(t, "BUY-04/S10 all of the money", fmt.Sprint(*is.LeftSatang), "0")
	equal(t, "BUY-04/S13 nothing is left to fill", func() string { s.receive(t, 2, 1, 9, nil, nil); return s.fills(t, 2, 2, 2, 1) }(), "filled")
}

func TestABillOfGoodsWithAndWithoutLots(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 2, nil, nil)
	s.record(t, till, 1, bill(1, soaps(5, 1000)))
	equal(t, "BUY-04/S10 at once", s.gives(t, till, 1, 1, voids(asks(5000, back(1, 1, 2, sellable), without(1, 3, sellable)))), "RF-RX-2569-12-A-000001-1 5000")
	equal(t, "BUY-04/S10 what waits and what there is", s.rows(t, waiting)+"|"+s.rows(t, balances), "1:0|1 sellable 2")
}

func TestSomeComesBackAndTheRestIsFilled(t *testing.T) {
	s := setup(t)
	s.record(t, till, 1, bill(1, pieces(1, 5)))
	equal(t, "BUY-04/S13 a part", s.gives(t, till, 1, 1, asks(2000, without(1, 2, unchecked))), "RF-RX-2569-12-A-000001-1 2000")
	s.receive(t, 1, 1, 9, nil, nil)
	equal(t, "BUY-04/S13 more than the rest, and the rest", s.fills(t, 1, 1, 1, 4)+" "+s.fills(t, 1, 1, 1, 2)+" "+s.rows(t, waiting), "filled ok 1:1")
	lots := body(s.returnsOf(t, 1).Lines[0].Lots)
	if !strings.Contains(lots, `"leftQty":2,"lotId":1`) || !strings.Contains(lots, `"leftQty":1,"lotId":0`) {
		t.Errorf("BUY-04/S13 no lot counts as back: %s", lots)
	}
	equal(t, "BUY-04/S13 all of the lot, and what still waits", s.gives(t, till, 1, 2, asks(3000, back(1, 1, 2, unsellable), without(1, 1, unchecked)))+" "+s.rows(t, waiting), "RF-RX-2569-12-A-000001-2 3000 1:0")
}

func TestWithoutALotFromADeviceThatWasOffline(t *testing.T) {
	s := withClosers(t)
	s.record(t, till, 1, bill(1, pieces(1, 3)))
	two := took(1, 1, fields{"lines": lines(back(1, 0, 2, unchecked)), "amountSatang": 2000, "payments": inWays(2000)})
	equal(t, "BUY-04/S9 and again", s.brings(t, 1, "", two)+" "+s.rows(t, waiting)+" "+s.brings(t, 1, "", two)+" "+s.rows(t, waiting), "ok 1:1 ok 1:1")
	equal(t, "BUY-04/S9 people still look at it", s.rows(t, "select why || ' ' || qty from sale.sale_check where why = 'return_no_lot'"), "return_no_lot 2")
	more := took(2, 1, fields{"lines": lines(back(1, 0, 2, unchecked)), "amountSatang": 2000, "payments": inWays(2000)})
	equal(t, "BUY-04/S9 more than waits", s.brings(t, 1, "", more)+" "+s.rows(t, waiting), "ok 1:0")
}

func TestADrugWithoutALotIsSoldAgain(t *testing.T) {
	s := setup(t)
	s.record(t, till, 1, bill(1, pieces(1, 2)))
	s.run(t, "update catalog.product set kind = 'drug', legal_class = 'dangerous', kind_by = 1, kind_at = now() where id = 1")
	equal(t, "BUY-04/S14 who is no pharmacist", s.gives(t, till, 1, 1, asks(1000, without(1, 1, sellable)))+" "+s.rows(t, waiting), errNeedsPharmacist.Code+" 1:2")
	equal(t, "BUY-04/S14 a pharmacist looks at it later", s.gives(t, till, 1, 2, asks(1000, without(1, 1, unchecked)))+" "+s.rows(t, waiting), "RF-RX-2569-12-A-000001-1 1000 1:1")
}

func TestExpiredGoodsWithoutALotAreNotSoldAgain(t *testing.T) {
	s := setup(t)
	s.run(t, closers)
	s.receive(t, 1, 2, 1, nil, nil)
	s.receive(t, 2, 1, 9, nil, nil)
	s.receive(t, 3, 2, 1, new("2099-12-31"), nil)
	onBox, later := pieces(2, 2), pieces(2, 2, 2, 2) // lot 2 is of another product
	onBox.OnBox, later.OnBox = new("2026-01-31"), new("2099-01-31")
	for i, l := range []Line{pieces(2, 4, 1, 4), pieces(2, 4, 1, 2, 3, 2), onBox, later} {
		s.record(t, till, byte(i+1), bill(i+1, l))
	}
	s.run(t, "update stock.lot set exp_date = '2026-01-31' where id in (1, 2)")
	const day = `"expiresOn":"2026-01-31","isExpired":true,"leftQty":%d,"lotId":0`
	for i, left := range []int{3, 3, 2} { // by the lot that the seller named, by one of two, and by the box
		if lots := body(s.returnsOf(t, int64(i+1)).Lines[0].Lots); !strings.Contains(lots, fmt.Sprintf(day, left)) {
			t.Errorf("BIL-03/S130 the day of bill %d: %s", i+1, lots)
		}
		equal(t, fmt.Sprint("BIL-03/S130 bill ", i+1), s.gives(t, till, int64(i+1), 1, asks(1000, without(1, 1, sellable)))+" "+s.gives(t, till, int64(i+1), byte(i+2), asks(1000, without(1, 1, unsellable))),
			fmt.Sprintf("lot_expired 1 RF-RX-2569-12-A-%06d-1 1000", i+1))
	}
	equal(t, "BIL-03/S130 a lot of another product says nothing", s.gives(t, till, 4, 5, asks(1000, without(1, 1, sellable))), "RF-RX-2569-12-A-000004-1 1000")
	for i, bill := range []byte{3, 4} {
		equal(t, "BIL-03/S131 it is recorded", s.brings(t, 1, "", took(i+1, bill, fields{"lines": lines(back(1, 0, 1, sellable))})), "ok")
	}
	equal(t, "BIL-03/S131 who looks at it, and nothing moved", s.rows(t, "select concat_ws(' ', sale_id, why, qty) from sale.sale_check where why in ('return_held', 'return_no_lot') order by sale_id, why")+"|"+s.rows(t, waiting)+"|"+s.rows(t, "select count(*)::text from stock.stock_movement where type = 'return'"),
		"3 return_held 1, 3 return_no_lot 1, 4 return_no_lot 1|1:2, 2:1, 3:1, 4:0, 5:0|0")
}

func TestTheLotThatTheSellerNamedIsKeptApart(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 2, nil, nil)
	s.receive(t, 2, 1, 2, nil, nil)
	n := 0
	hold := func(from, to string) {
		n++
		for lot := range 2 {
			s.run(t, fmt.Sprintf("select set_config('pf.staff_id', '1', true); insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, %[1]d, '%[2]s', -1, 'adjust', 'stock.made_up:%[4]d', 'x'), (1, %[1]d, '%[3]s', 1, 'adjust', 'stock.made_up:%[4]d', 'x')", lot+1, from, to, n))
		}
	}
	hold("sellable", "quarantined")
	for i, l := range []Line{pieces(2, 4, 1, 4), pieces(2, 4, 2, 4), pieces(2, 4)} { // lot 2 is of another product
		s.record(t, till, byte(i+1), bill(i+1, l))
	}
	held := func() (all []bool) {
		for i := range 3 {
			lots := s.returnsOf(t, int64(i+1)).Lines[0].Lots
			all = append(all, lots[len(lots)-1].IsHeld)
		}
		return all
	}
	equal(t, "BUY-04/S71 named, of another product, not named", fmt.Sprint(held()), "[true false false]")
	equal(t, "BUY-04/S71 it stops nothing, and the stock knows how many may not be sold", s.gives(t, till, 1, 1, asks(2000, without(1, 1, sellable), without(1, 1, unchecked)))+" "+s.gives(t, till, 2, 2, asks(2000, without(1, 2, unsellable)))+" "+s.gives(t, till, 3, 3, asks(1000, without(1, 1, sellable)))+" "+s.rows(t, "select concat_ws(' ', qty, apart) from stock.backorder_drop order by id"),
		"RF-RX-2569-12-A-000001-1 2000 RF-RX-2569-12-A-000002-1 2000 RF-RX-2569-12-A-000003-1 1000 2 1, 2 2, 1 0")
	hold("quarantined", "to_destroy")
	equal(t, "BUY-04/S71 it waits to be destroyed", fmt.Sprint(held()[:1]), "[true]")
	hold("to_destroy", "sellable")
	equal(t, "BUY-04/S71 for sale again", fmt.Sprint(held()[:1]), "[false]")
}

func TestWithoutALotAtOnce(t *testing.T) {
	const refused = "returned_too_many 1"
	one := func(s shop, key byte) string {
		return s.gives(t, db.Actor{Shop: 1, Staff: 1, Device: int64(key)}, 1, key, asks(2000, without(1, 2, unchecked)))
	}
	for name, c := range map[string]struct {
		other func(s shop) string
		want  []string // of the two, whoever is first. Without a line: it was there when the return was read
	}{
		"two devices": {func(s shop) string { return one(s, 2) }, []string{"RF-RX-2569-12-A-000001-1 2000|" + refused}},
		"a fill":      {func(s shop) string { return s.fills(t, 1, 2, 2, 2) }, []string{"RF-RX-2569-12-A-000001-1 2000|filled", "ok|" + refused, "ok|returned_too_many"}},
	} {
		s := setup(t)
		s.receive(t, 1, 2, 9, nil, nil)
		s.record(t, till, 1, bill(1, pieces(1, 3)))
		s.receive(t, 2, 1, 9, nil, nil)
		answers := make(chan string, 2)
		if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
			if err := stock.Lock(ctx, tx, []int64{1}); err != nil {
				return err
			}
			go func() { answers <- one(s, 1) }()
			go func() { answers <- c.other(s) }()
			return s.waits(t, 2)
		}); err != nil {
			t.Fatal("BUY-04/S12 ", name, err)
		}
		both := []string{soon.From(t, "one", answers), soon.From(t, "the other", answers)}
		slices.Sort(both)
		if got := strings.Join(both, "|"); !slices.Contains(c.want, got) {
			t.Errorf("BUY-04/S12 %s at once: %s", name, got)
		}
		equal(t, "BUY-04/S12 what waits after "+name, s.rows(t, waiting), "1:1")
	}
}

// voided is the receipt of a lot that somebody voids.
func (s shop) voided(t *testing.T, line int) string {
	t.Helper()
	return fmt.Sprint(dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
		return s.stock.Undoing(CameBack).VoidReceived(ctx, tx, []string{fmt.Sprint("purchase.goods_receipt_line:", line)}, "สมมติ")
	}))
}

func TestReturnAfterTheReceiptIsVoided(t *testing.T) {
	s := setup(t)
	s.record(t, till, 1, bill(1, pieces(1, 5)))
	s.receive(t, 1, 1, 9, nil, nil)
	equal(t, "filled, and one came back", s.fills(t, 1, 1, 1, 4)+" "+s.gives(t, till, 1, 1, asks(1000, back(1, 1, 1, unsellable))), "ok RF-RX-2569-12-A-000001-1 1000")
	equal(t, "BUY-04/S26", s.voided(t, 1)+" "+s.rows(t, waiting)+"|"+s.rows(t, "select concat_ws(' ', lot_id, status, qty) from stock.stock_balance where qty > 0"), "<nil> 1:4|")
	is := s.returnsOf(t, 1)
	lots := body(is.Lines[0].Lots)
	if is.Lines[0].LacksQty != 4 || !strings.Contains(lots, `"leftQty":0,"lotId":1`) || !strings.Contains(lots, `"leftQty":4,"lotId":0`) {
		t.Errorf("BUY-04/S64 the rest has no lot, and what came back counts: %s", lots)
	}
	equal(t, "BUY-04/S63 of that lot no more", s.gives(t, till, 1, 2, asks(1000, back(1, 1, 1, sellable))), "returned_too_many 1")
	one := took(1, 1, fields{"lines": lines(back(1, 0, 1, unchecked))})
	equal(t, "BUY-04/S64 from a device that was offline", s.brings(t, 1, "", one)+" "+s.rows(t, waiting), "ok 1:3")
	equal(t, "BUY-04/S64 all that is left", s.gives(t, till, 1, 3, asks(3000, without(1, 3, unchecked)))+" "+s.rows(t, waiting), "RF-RX-2569-12-A-000001-3 3000 1:0")

	s.record(t, till, 2, bill(2, pieces(1, 2)))
	s.receive(t, 2, 1, 9, nil, nil)
	equal(t, "BUY-04/S64 all of a lot was undone", s.fills(t, 2, 2, 2, 2)+" "+s.voided(t, 2), "ok <nil>")
	if lots := body(s.returnsOf(t, 2).Lines[0].Lots); strings.Contains(lots, `"lotId":2`) {
		t.Errorf("BUY-04/S64 the bill had none of it: %s", lots)
	}
	equal(t, "BUY-04/S63 a screen from before", s.gives(t, till, 2, 4, asks(1000, back(1, 2, 1, sellable))), "returned_too_many 1")
}

func TestMoreCameBackThanALineHolds(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 1, 9, nil, nil)
	s.record(t, till, 1, bill(1, pieces(1, 3)))
	s.gives(t, till, 1, 1, asks(1000, back(1, 1, 1, sellable)))
	s.run(t, `alter table sale.sale_return_line disable trigger user;
		insert into sale.sale_return_line (shop_id, return_id, line_id, lot_id, qty_base, condition, amount) select shop_id, return_id, line_id, lot_id, 2147483647, 'unchecked', 0 from sale.sale_return_line`)
	if err := s.db.Read(t.Context(), till, func(ctx context.Context, r db.Reader) error {
		got, err := CameBack(ctx, r, []string{refOf(1)}, []int64{1})
		equal(t, "BUY-04/S26", body(got[stock.TookFrom{Ref: refOf(1), Lot: 1}]), "2147483647")
		return err
	}); err != nil {
		t.Error("BUY-04/S26 ", err)
	}
}

func TestReturnAtOnceWithVoiding(t *testing.T) {
	online := func(s shop) string { return s.gives(t, till, 1, 1, asks(1000, back(1, 1, 1, sellable))) }
	offline := func(s shop) string {
		return s.brings(t, 1, "", took(1, 1, fields{"lines": lines(back(1, 1, 1, sellable))}))
	}
	for name, c := range map[string]struct {
		back func(s shop) string
		want []string // who was first, and what waits
	}{
		"online":  {online, []string{"RF-RX-2569-12-A-000001-1 1000 1:2", "returned_too_many 1:3"}},
		"offline": {offline, []string{"ok 1:2"}}, // it is recorded either way, without a lot when that has gone
	} {
		for _, isVoidFirst := range []bool{true, false} {
			s := setup(t)
			s.record(t, till, 1, bill(1, pieces(1, 3)))
			s.receive(t, 1, 1, 9, nil, nil)
			equal(t, "filled", s.fills(t, 1, 1, 1, 3), "ok")
			answer, voided := make(chan string, 1), make(chan string, 1)
			calls := []func(){func() { voided <- s.voided(t, 1) }, func() { answer <- c.back(s) }}
			if !isVoidFirst {
				slices.Reverse(calls)
			}
			if err := dbtest.Write(t, s.db, db.Actor{Shop: 1, Staff: 1, Device: 2}, func(ctx context.Context, tx *db.Tx) error {
				if err := stock.Lock(ctx, tx, []int64{1}); err != nil {
					return err
				}
				for i, call := range calls {
					go call()
					if err := s.waits(t, i+1); err != nil {
						return err
					}
				}
				return nil
			}); err != nil {
				t.Fatal("BUY-04/S63 ", name, err)
			}
			equal(t, "BUY-04/S63 voided", soon.From(t, "the voiding", voided), "<nil>")
			if got := soon.From(t, "the return", answer) + " " + s.rows(t, waiting); !slices.Contains(c.want, got) {
				t.Errorf("BUY-04/S63 %s, voided first %v: %s", name, isVoidFirst, got)
			}
			equal(t, "BUY-04/S63 nothing is left in the lot: "+name, s.rows(t, "select concat_ws(' ', lot_id, qty) from stock.stock_balance where qty > 0"), "")
		}
	}
}

// undone is what the server answers to who undoes what filled a backorder, through the API of that module.
func (s shop) undone(t *testing.T, fill string, qty int) string {
	app := fiber.New()
	app.Use(func(c fiber.Ctx) error {
		c.SetContext(org.WithCaller(c.Context(), org.Caller{Actor: till}))
		return c.Next()
	})
	s.stock.Undoing(CameBack).Register(app)
	r := httptest.NewRequest(http.MethodPost, "/api/backorder-fills/"+fill+"/undo", strings.NewReader(fmt.Sprintf(`{"staffId":%d,"qty":%d,"to":"sellable","reason":"x1"}`, till.Staff, qty)))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Idempotency-Key", "00000000-0000-4000-8000-000000000001")
	answer, err := app.Test(r, fiber.TestConfig{Timeout: time.Minute})
	if err != nil {
		return err.Error()
	}
	defer func() { _ = answer.Body.Close() }()
	var said struct {
		To, Code  string
		Available int
	}
	if err := json.NewDecoder(answer.Body).Decode(&said); err != nil {
		return err.Error()
	}
	return strings.TrimSpace(fmt.Sprint(said.To, said.Code, " ", said.Available))
}

func TestReturnAtOnceWithUndoing(t *testing.T) {
	for name, c := range map[string]struct {
		back func(s shop) string
		want [2]string // who undoes first, and who brings it back first: both answers, what waits and what the lot has
	}{
		"online": {func(s shop) string { return s.gives(t, till, 1, 1, asks(1000, back(1, 1, 1, sellable))) },
			[2]string{"sellable 0|returned_too_many 1|1:3|1 9", "undo_other 2|RF-RX-2569-12-A-000001-1 1000|1:0|1 7"}},
		"offline": {func(s shop) string {
			return s.brings(t, 1, "", took(1, 1, fields{"lines": lines(back(1, 1, 1, sellable))}))
		},
			[2]string{"sellable 0|ok|1:2|1 9", "undo_other 2|ok|1:0|1 7"}},
	} {
		for i, want := range c.want {
			s := setup(t)
			s.record(t, till, 1, bill(1, pieces(1, 3)))
			s.receive(t, 1, 1, 9, nil, nil)
			equal(t, "filled", s.fills(t, 1, 1, 1, 3), "ok")
			fill := s.rows(t, "select id::text from stock.stock_movement where backorder_id is not null")
			answer, undone := make(chan string, 1), make(chan string, 1)
			calls := []func(){func() { undone <- s.undone(t, fill, 3) }, func() { answer <- c.back(s) }}
			if i == 1 {
				slices.Reverse(calls)
			}
			if err := dbtest.Write(t, s.db, db.Actor{Shop: 1, Staff: 1, Device: 2}, func(ctx context.Context, tx *db.Tx) error {
				if err := stock.Lock(ctx, tx, []int64{1}); err != nil {
					return err
				}
				for n, call := range calls {
					go call()
					if err := s.waits(t, n+1); err != nil {
						return err
					}
				}
				return nil
			}); err != nil {
				t.Fatal("BUY-04/S69 ", name, err)
			}
			equal(t, fmt.Sprintf("BUY-04/S69 %s, %d", name, i), strings.Join([]string{soon.From(t, "the undoing", undone), soon.From(t, "the return", answer), s.rows(t, waiting),
				s.rows(t, "select concat_ws(' ', lot_id, qty) from stock.stock_balance where qty > 0")}, "|"), want)
		}
	}
}
