package sale

import (
	"fmt"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
)

func TestWhatAShopWantsStricterIsInTheSet(t *testing.T) {
	s := stocked(t)
	there := till
	there.Shop, there.Device = 2, 3
	strict := func(its saleapi.SettingsInSet) string { return fmt.Sprint(its.BlocksOverCeiling, its.AsksPinAgain) }
	kept := s.set(t, till)
	equal(t, "OFF-01/S420 nobody chose", strict(kept.Settings), "false false")
	for _, step := range []struct{ sql, want string }{
		{"insert into org.shop_setting (shop_id, key, value) values (1, 'block_over_ceiling', 'on')", "true false"},
		{"insert into org.shop_setting (shop_id, key, value) values (1, 'ask_pin_again', 'on')", "true true"},
		{"update org.shop_setting set value = 'off' where key = 'block_over_ceiling'", "false true"},
	} {
		s.run(t, step.sql)
		c := s.changed(t, till, keptOf(kept))
		equal(t, "OFF-01/S420 only what changed, after "+step.sql, strict(c.Settings)+" "+what(c), step.want+" [] [] []")
		equal(t, "OFF-01/S420 all of it, after "+step.sql, strict(s.set(t, till).Settings), step.want)
		equal(t, "OFF-01/S420 another shop, after "+step.sql, strict(s.set(t, there).Settings), "false false")
	}
}

func TestABillOverTheCeilingIsTakenWhateverTheShopWants(t *testing.T) {
	s := setup(t)
	s.run(t, more)
	s.isUsedBy(t, 3)
	s.receive(t, 1, 2, 100, new("2099-12-31"), nil)
	s.run(t, "insert into org.shop_setting (shop_id, key, value) values (1, 'block_over_ceiling', 'on'), (1, 'ask_pin_again', 'on')")
	less := with(off(bill(1, soaps(1, 1000), set(soaps(1, 1000), 850)), 185, 100, 85), func(b *Bill) { gave(b, 3, 3) })
	less.Total = new(int64(1665))
	less.Cash = paid(less.Total)
	equal(t, "SYS-09/S54 recorded", s.send(t, 1, event(1), "1", body(less)), `{"result":"recorded","billId":1,"checks":0}`)
	equal(t, "SYS-09/S54 nothing waits, and the goods left", s.rows(t, "select count(*) from sale.sale_check")+"|"+s.entries(t, owner)+"|"+s.rows(t, left), "0||1 98")
	equal(t, "SYS-09/S54 the owner sees both", s.rows(t, fmt.Sprintf(listed, 1)), "owner:2:3:150 owner:0:3:185 ")
}
