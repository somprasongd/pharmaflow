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
