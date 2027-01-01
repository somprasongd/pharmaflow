package sale

import (
	"fmt"
	"testing"
)

// Made up, after setup: one soap is a box of 10 of what may be a drug.
const soapIntoBox = "update catalog.product set kind = null, kind_by = null, kind_at = null where id = 1; insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) values (1, 2, 1, 2, 10, 1)"

func TestReturnWhatALotOfTheMainProductFilled(t *testing.T) {
	s := setup(t)
	s.record(t, till, 1, bill(1, soaps(5, 1000)))
	s.run(t, soapIntoBox)
	s.receive(t, 1, 1, 35, nil, new(int64(7000)))
	s.receive(t, 2, 1, 20, nil, new(int64(1000)))
	equal(t, "BUY-04/S53 3 of the first lot", s.fills(t, 1, 1, 1, 3)+" "+costOf(s.details(t, manager, 1)), "ok ? +0 -0")
	equal(t, "BUY-04/S53 what 50 of the lots cost", s.fills(t, 1, 2, 2, 2)+" "+costOf(s.details(t, manager, 1)), "ok 7000 +5 -0")
	its := ""
	for _, l := range s.returnsOf(t, 1).Lines[0].Lots {
		its += fmt.Sprint(l.LotId, ":", l.LeftQty, " ")
	}
	equal(t, "BUY-04/S52 what can come back, as it was sold", its, "1:3 2:2 ")

	equal(t, "BUY-04/S52 the lot may be of a drug", s.gives(t, till, 1, 1, asks(1000, back(1, 1, 1, sellable))), "needs_pharmacist")
	equal(t, "BUY-04/S52 one, as 10 of the lot", s.gives(t, till, 1, 2, asks(1000, back(1, 1, 1, unchecked)))+"|"+s.rows(t, balances), "RF-RX-2569-12-A-000001-1 1000|1 sellable 5, 1 quarantined 10")
	s.run(t, splitAll)
	equal(t, "BUY-04/S50 BUY-04/S52 split, and the lot is what it was", s.gives(t, till, 1, 3, asks(1000, back(1, 1, 1, sellable))), "needs_pharmacist")
	equal(t, "BUY-04/S52 no more than there is", s.gives(t, till, 1, 4, asks(3000, back(1, 1, 3, unchecked))), "returned_too_many 1")
	equal(t, "BUY-04/S52 from a device that was offline", s.brings(t, 1, "", took(1, 1, fields{"lines": lines(back(1, 1, 1, unchecked))}))+"|"+s.rows(t, balances), "ok|1 sellable 5, 1 quarantined 20")
	equal(t, "BUY-04/S53 what came back changes no cost", costOf(s.details(t, manager, 1)), "7000 +5 -0")

	equal(t, "BUY-04/S52 a receipt that was wrong", s.voided(t, 1)+"|"+s.rows(t, waiting)+"|"+s.rows(t, balances), "<nil>|1:1|")
	equal(t, "BUY-04/S52 BUY-04/S53 one waits again", costOf(s.details(t, manager, 1)), "? +0 -0")
}

// A lot filled the line by one number and that was undone. The two were split and merged again as another unit, and then the lots gave so many of that.
func TestReturnAfterAMergeAsAnotherUnit(t *testing.T) {
	const (
		byUnit = `insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) select 1, 2, 1, id, factor, 1 from catalog.product_unit where product_id = 1 and factor = %d`
		undo   = `insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason, backorder_id, backorder_factor, filled_by) select shop_id, lot_id, status, %d * backorder_factor, 'void', ref, 'x', backorder_id, backorder_factor, filled_by from stock.stock_movement where backorder_id = 1 and type = 'sale'` // as a person who undoes it
		ofFill = `select sum(qty_delta)::text from stock.stock_movement where backorder_id = 1`
	)
	for _, c := range []struct{ first, then int }{{10, 4}, {4, 10}} {
		s := setup(t)
		what := fmt.Sprintf("BUY-04/S121 by %d and then by %d: ", c.first, c.then)
		s.record(t, till, 1, bill(1, soaps(3, 1000)))
		s.run(t, "insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 1, 'สมมติ', 4, false); "+fmt.Sprintf(byUnit, c.first))
		s.receive(t, 1, 1, 50, nil, new(int64(50*200)))
		equal(t, what+"undone", s.fills(t, 1, 1, 1, 2), "ok")
		s.run(t, fmt.Sprintf(undo, 2)+"; "+splitAll+"; "+fmt.Sprintf(byUnit, c.then))
		left := func(back int) string { return fmt.Sprintf("1 sellable %d, 1 quarantined %d", 50-3*c.then, back*c.then) }
		equal(t, what+"the same lot", s.fills(t, 1, 2, 1, 3)+" "+s.rows(t, ofFill)+" "+costOf(s.details(t, manager, 1)), fmt.Sprintf("ok %d %d +3 -0", -3*c.then, 3*c.then*200))
		equal(t, what+"one of 3", s.gives(t, till, 1, 1, asks(1000, back(1, 1, 1, unchecked)))+"|"+s.rows(t, balances), "RF-RX-2569-12-A-000001-1 1000|"+left(1))
		equal(t, what+"from a device that was offline", s.brings(t, 1, "", took(1, 1, fields{"lines": lines(back(1, 1, 1, unchecked))}))+"|"+s.rows(t, balances), "ok|"+left(2))
		equal(t, what+"the rest", s.gives(t, till, 1, 2, asks(1000, back(1, 1, 1, unchecked)))+"|"+s.rows(t, balances), "RF-RX-2569-12-A-000001-3 1000|"+left(3))
		equal(t, what+"no more", s.gives(t, till, 1, 3, asks(1000, back(1, 1, 1, unchecked))), "returned_too_many 1")

		// One of 2 came back before the other was undone. What waits comes from another lot.
		s = setup(t)
		s.record(t, till, 1, bill(1, soaps(3, 1000)))
		s.run(t, "insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 1, 'สมมติ', 4, false); "+fmt.Sprintf(byUnit, c.first))
		s.receive(t, 1, 1, 50, nil, nil)
		equal(t, what+"two, and one came back", s.fills(t, 1, 1, 1, 2)+" "+s.gives(t, till, 1, 1, asks(1000, back(1, 1, 1, unchecked))), "ok RF-RX-2569-12-A-000001-1 1000")
		s.run(t, fmt.Sprintf(undo, 1)+"; "+splitAll+"; "+fmt.Sprintf(byUnit, c.then))
		s.receive(t, 2, 1, 25, nil, nil)
		equal(t, what+"each lot gets what it gave", s.fills(t, 1, 2, 2, 2)+" "+s.brings(t, 1, "", took(1, 1, fields{"lines": lines(back(1, 2, 2, unchecked))}))+"|"+s.rows(t, balances),
			fmt.Sprintf("ok ok|1 sellable %d, 1 quarantined %d, 2 sellable %d, 2 quarantined %d", 50-c.first, c.first, 25-2*c.then, 2*c.then))
	}
}
