package stock

import (
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// balancesOf is "product received can-take expired quarantined to-destroy backordered" for each of them.
func (s *Service) balancesOf(t *testing.T, who db.Actor, ids string) string {
	t.Helper()
	out, err := s.balances(t.Context(), who, ids)
	if err != nil {
		return said(err)
	}
	all := []string{}
	for _, b := range out.Balances {
		all = append(all, fmt.Sprint(b.ProductId, " ", b.WasReceived, " ", b.CanTake, " ", b.Expired, " ", b.Quarantined, " ", b.ToDestroy, " ", b.Backordered))
	}
	return strings.Join(all, ", ")
}

func TestBalances(t *testing.T) {
	s, pool := setup(t)
	// Another group, whose product is number 3.
	if _, err := pool.Exec(t.Context(), `drop index org.organization_only_one; insert into org.organization (name) values ('other group'); insert into org.legal_entity (organization_id, name) values (2, 'c');
		insert into org.shop (legal_entity_id, name) values (3, 'three'); insert into org.staff (organization_id, name) values (2, 'สมมติ คนนอก'); insert into org.staff_shop (shop_id, staff_id, role) values (3, 3, 'owner');
		insert into catalog.product (organization_id, trade_name) values (2, 'Made-up C');
		insert into stock.lot (shop_id, product_id) values (3, 3); insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) values (3, 1, 'sellable', 77, 'receive', 'purchase.made_up:1')`); err != nil {
		t.Fatal(err)
	}
	stranger := db.Actor{Shop: 3, Staff: 3}
	equal(t, "STK-05/S39 never received is not 0", s.balancesOf(t, owner, "1"), "1 false 0 0 0 0 0")

	// Today is still sold, yesterday is not, and nobody knows of the last.
	received, err := s.receive(t, owner, in(1, 1, 10, day(t, pool, 0)), in(2, 1, 300, day(t, pool, -1)), in(3, 1, 4, nil))
	if err != nil {
		t.Fatal(err)
	}
	lot := received[0].Lot
	equal(t, "STK-05/S39 kept apart", s.move(t, owner, Movement{Ref: "stock.made_up:1", Type: QuarantineIn, Lot: lot, From: Sellable, To: Quarantined, Qty: 5, Reason: "สมมติ"}), "<nil>")
	if _, err := pool.Exec(t.Context(), "insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, $1, 'quarantined', -2, 'adjust', 'stock.made_up:2', 'x'), (1, $1, 'to_destroy', 2, 'adjust', 'stock.made_up:2', 'x')", lot); err != nil {
		t.Fatal(err)
	}
	equal(t, "STK-05/S39 each part by itself, and a product once", s.balancesOf(t, owner, "2,1,2"), "1 true 9 300 3 2 0, 2 false 0 0 0 0 0")

	s.take(t, owner, out(1, 1, 9), out(2, 2, 6)) // all that can be sold of one, and what never came in of the other
	equal(t, "STK-05/S39 sold out, and sold before it came in", s.balancesOf(t, owner, "1,2"), "1 true 0 300 3 2 0, 2 false 0 0 0 0 6")
	if received, err = s.receive(t, owner, in(4, 2, 20, nil)); err != nil {
		t.Fatal(err)
	}
	equal(t, "STK-05/S39 some of it was filled", s.fill(t, owner, 1, 4, received[0].Lot, 4), fmt.Sprint(received[0].Lot, " 4"))
	equal(t, "STK-05/S39 only the rest is still open", s.balancesOf(t, owner, "2"), "2 true 16 0 0 0 2")

	// What others have looks like what is not there at all.
	equal(t, "STK-05/S42 another shop of the group", s.balancesOf(t, branch, "1,2,3,99"), "1 false 0 0 0 0 0, 2 false 0 0 0 0 0, 3 false 0 0 0 0 0, 99 false 0 0 0 0 0")
	equal(t, "STK-05/S42 the product of another group", s.balancesOf(t, owner, "3,99"), "3 false 0 0 0 0 0, 99 false 0 0 0 0 0")
	equal(t, "STK-05/S42 the other group", s.balancesOf(t, stranger, "1,2,3"), "1 false 0 0 0 0 0, 2 false 0 0 0 0 0, 3 true 77 0 0 0 0")

	fifty := strings.TrimSuffix(strings.Repeat("1,", mostBalances), ",")
	equal(t, "STK-05/S42 a whole page", s.balancesOf(t, owner, fifty), "1 true 0 300 3 2 0")
	for _, wrong := range []string{fifty + ",1", "", "1,", "x", "1 or 1"} {
		if _, err := s.balances(t.Context(), owner, wrong); err == nil {
			t.Errorf("STK-05/S42 %q was taken", wrong)
		}
	}
}

func TestBackordersOfAMergedProduct(t *testing.T) {
	s, pool := setup(t)
	run := func(sql string) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	run(`insert into catalog.product (organization_id, trade_name) values (1, 'Made-up C');
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 1, 'ชิ้น', 1, true), (1, 1, 'กล่อง', 10, false), (1, 2, 'ชิ้น', 1, true), (1, 3, 'ชิ้น', 1, true)`)
	s.take(t, owner, out(1, 1, 2), out(2, 2, 6), out(3, 3, 5))
	s.take(t, branch, out(4, 2, 1))
	const apart = "1 false 0 0 0 0 2, 2 false 0 0 0 0 6, 3 false 0 0 0 0 5"
	equal(t, "POS-03/S164 before", s.balancesOf(t, owner, "1,2,3"), apart)

	run(`insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) values (1, 2, 1, 2, 10, 1), (1, 3, 1, 1, 1, 1)`)
	equal(t, "POS-03/S164 both, each by its unit", s.balancesOf(t, owner, "1"), "1 false 0 0 0 0 67")
	equal(t, "POS-03/S164 asked by its own number", s.balancesOf(t, owner, "1,2,3"), "1 false 0 0 0 0 67, 2 false 0 0 0 0 6, 3 false 0 0 0 0 5")
	equal(t, "POS-03/S164 only those of the shop", s.balancesOf(t, branch, "1"), "1 false 0 0 0 0 10")

	run("update catalog.product_merge set undone_at = now(), undone_by = 1")
	equal(t, "POS-03/S164 split", s.balancesOf(t, owner, "1,2,3"), apart)
}
