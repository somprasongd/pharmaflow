package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

func keptOf(set saleapi.SaleSet) []saleapi.KeptProduct {
	kept := make([]saleapi.KeptProduct, len(set.Products))
	for i, p := range set.Products {
		kept[i] = saleapi.KeptProduct{Id: p.Id, Fingerprint: p.Fingerprint}
	}
	return kept
}

func (s shop) changed(t *testing.T, who db.Actor, kept []saleapi.KeptProduct) (out saleapi.SaleSetChanges) {
	t.Helper()
	if err := dbtest.Within(t, "what changed", func(ctx context.Context) (err error) {
		out, err = s.changes(ctx, who, kept)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

// put does with a kept set what the contract says that a device does.
func put(kept saleapi.SaleSet, c saleapi.SaleSetChanges) saleapi.SaleSet {
	isOut := map[int64]bool{}
	for _, id := range c.GoneProducts {
		isOut[id] = true
	}
	for _, p := range c.Products {
		isOut[p.Id] = true
	}
	products := slices.DeleteFunc(slices.Clone(kept.Products), func(p saleapi.ProductInSet) bool { return isOut[p.Id] })
	lots := slices.DeleteFunc(slices.Clone(kept.Lots), func(l saleapi.LotInSet) bool { return isOut[l.ProductId] })
	return saleapi.SaleSet{ShopId: c.ShopId, DeviceId: c.DeviceId, Epoch: c.Epoch, Installation: c.Installation, DeviceAddedAt: c.DeviceAddedAt, Position: c.Position, ServerTime: c.ServerTime, ProductCount: c.ProductCount, LotCount: c.LotCount,
		Settings: c.Settings, Shop: c.Shop, Products: append(products, c.Products...), Lots: append(lots, c.Lots...)}
}

// same compares every field but the two that are another one each time. A device keeps products and lots by their number.
func same(t *testing.T, scenario string, got, want saleapi.SaleSet) {
	t.Helper()
	text := func(set saleapi.SaleSet) string {
		set.Position, set.ServerTime = 0, time.Time{}
		set.Products, set.Lots = slices.Clone(set.Products), slices.Clone(set.Lots)
		slices.SortFunc(set.Products, func(a, b saleapi.ProductInSet) int { return int(a.Id - b.Id) })
		slices.SortFunc(set.Lots, func(a, b saleapi.LotInSet) int { return int(a.Id - b.Id) })
		plain, err := json.Marshal(set)
		if err != nil {
			t.Fatal(err)
		}
		return string(plain)
	}
	equal(t, scenario, text(got), text(want))
	if int(got.ProductCount) != len(got.Products) || int(got.LotCount) != len(got.Lots) {
		t.Errorf("%s: %d products and %d lots, and it says %d and %d", scenario, len(got.Products), len(got.Lots), got.ProductCount, got.LotCount)
	}
}

// what names the products, the lots and the products that are gone.
func what(c saleapi.SaleSetChanges) string {
	products, lots := []int64{}, []int64{}
	for _, p := range c.Products {
		products = append(products, p.Id)
	}
	for _, l := range c.Lots {
		lots = append(lots, l.Id)
	}
	slices.Sort(lots)
	return fmt.Sprint(products, lots, c.GoneProducts)
}

func TestSaleSetChanges(t *testing.T) {
	s := stocked(t)
	kept := s.set(t, till)
	for _, step := range []struct{ name, sql, want string }{
		{"nothing", "select", "[] [] []"},
		{"a price", "insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 4, 'retail', 1, 1100, now(), 1)", "[3] [1 2 3] []"},
		{"a barcode", "insert into catalog.product_barcode (organization_id, product_unit_id, barcode) values (1, 7, '2000000000077')", "[4] [] []"},
		{"suspended", "update catalog.shop_product set suspended = true, suspended_reason = 'x' where shop_id = 1 and product_id = 3", "[3] [] []"},
		{"not suspended any more", "update catalog.shop_product set suspended = false, suspended_reason = null where shop_id = 1 and product_id = 3", "[3] [1 2 3] []"},
		{"not sold any more", "delete from catalog.shop_product where shop_id = 1 and product_id = 4", "[4] [] []"},
		{"sold now", "insert into catalog.shop_product (shop_id, product_id) values (1, 1)", "[1] [] []"},
		{"a lot comes", "insert into stock.lot (shop_id, product_id, lot_no, unit_cost) values (1, 1, 'L7', 777); insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) values (1, 7, 'sellable', 5, 'receive', 'a.b:30')", "[1] [7] []"},
		{"a part of a lot is kept apart", "insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, 1, 'sellable', -1, 'adjust', 'a.b:31', 'x'), (1, 1, 'quarantined', 1, 'adjust', 'a.b:31', 'x')", "[3] [1 2 3] []"},
		{"OFF-01/S428 somebody corrects the number of a lot", "select set_config('pf.staff_id', '1', true); insert into stock.lot_change (shop_id, lot_id, version, lot_no, exp_date, reason) values (1, 1, 1, 'L1-2', '2099-12-31', 'x')", "[3] [1 2 3] []"},
		{"the lot is used up", "insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) values (1, 7, 'sellable', -5, 'sale', 'a.b:32')", "[1] [] []"},
		{"2 becomes 3", "delete from catalog.shop_product where product_id = 2; delete from catalog.product_unit where product_id = 2; delete from catalog.product where id = 2; insert into catalog.product_barcode (organization_id, product_unit_id, barcode) values (1, 4, '2000000000084')", "[3] [1 2 3] [2]"},
		{"a new product", "insert into catalog.product (organization_id, trade_name) values (1, 'Sommut F')", "[6] [] []"},
		{"the settings and the shop", "update org.shop_option set enabled = false where shop_id = 1; update org.shop set phone = '01' where id = 1", "[] [] []"},
		{"PAY-05/S5 to what cash is rounded", "update org.shop_setting set value = '100' where shop_id = 1", "[] [] []"},
		{"PAY-08/S11 when shifts are cut", "delete from cash.shift_cutoff where minute = 1290; update cash.cutoff_plan set mode = 'cut', mode_changed_at = now()", "[] [] []"},
		{"PAY-08/S11 when those of another shop are", "insert into cash.cutoff_plan (shop_id, mode, count_minutes, updated_by) values (2, 'cut', 5, 2); insert into cash.shift_cutoff (shop_id, minute, weekdays, is_on, created_by) values (2, 1, 1, true, 2)", "[] [] []"},
		{"PAY-05/S5 a channel is not in use any more", "update org.pay_channel set retired_at = now() where id = 1", "[] [] []"},
		{"PAY-02/S8 another number", "update org.pay_channel set promptpay_id = '0000000000001' where id = 5", "[] [] []"},
		{"PAY-02/S8 no number", "update org.pay_channel set promptpay_id = null where id = 5", "[] [] []"},
		{"PAY-02/S8 a number", "update org.pay_channel set promptpay_id = '000000000000002' where id = 5", "[] [] []"},
		{"a price that begins later", "insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 4, 'retail', 1, 1300, '2098-01-01Z', 1)", "[3] [1 2 3] []"},
	} {
		if err := dbtest.Exec(t, s.pool, step.sql); err != nil {
			t.Fatal(step.name, err)
		}
		c := s.changed(t, till, keptOf(kept))
		equal(t, "OFF-01/S70 "+step.name, what(c), step.want)
		next := put(kept, c)
		same(t, "OFF-01/S70 all of it after "+step.name, next, s.set(t, till))
		kept = next
	}
	isComing := func(set saleapi.SaleSet) (is bool) {
		for _, p := range set.Products {
			for _, u := range p.Units {
				is = is || slices.ContainsFunc(u.Prices, func(p saleapi.PriceInSet) bool {
					return p.StartsAt.After(set.ServerTime) && p.StartsAt.Before(set.ServerTime.Add(time.Hour))
				})
			}
		}
		return is
	}
	// Only a set from before the price begins shows anything. A slow machine gets another price, that begins later.
	for wait := time.Second; ; wait *= 2 {
		if err := dbtest.Exec(t, s.pool, "insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 4, 'retail', 1, 1400, clock_timestamp() + make_interval(secs => $1), 1)", wait.Seconds()); err != nil {
			t.Fatal(err)
		}
		if kept = s.set(t, till); isComing(kept) {
			break
		}
		if wait > time.Minute {
			t.Fatal("OFF-01/S70 every price began before it was sent")
		}
	}
	began := saleapi.SaleSetChanges{}
	for end := time.Now().Add(5 * time.Minute); len(began.Products) == 0 && time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		began = s.changed(t, till, keptOf(kept))
	}
	equal(t, "OFF-01/S70 the price begins, and nobody changed anything", what(began), "[3] [1 2 3] []")
	now := put(kept, began)
	same(t, "OFF-01/S70 all of it after the price began", now, s.set(t, till))
	if isComing(now) {
		t.Error("OFF-01/S70 the price is still to come")
	}
}

func TestSaleSetChangesFromAnything(t *testing.T) {
	s := stocked(t)
	all, other := s.set(t, till), s.set(t, branch)
	unread := keptOf(all)
	for i := range unread {
		unread[i].Fingerprint = strings.Repeat("?", i)
	}
	more := saleapi.SaleSet{Products: append(slices.Clone(all.Products), saleapi.ProductInSet{Id: 99, Fingerprint: "x"}), Lots: all.Lots}
	for _, from := range []struct {
		name string
		kept saleapi.SaleSet
		says []saleapi.KeptProduct
		want string
	}{
		{"nothing", saleapi.SaleSet{}, nil, "[1 2 3 4 5] [1 2 3] []"},
		{"fingerprints that say nothing", all, unread, "[1 2 3 4 5] [1 2 3] []"},
		{"one that nobody has", more, keptOf(more), "[] [] [99]"},
		{"another shop", other, keptOf(other), "[1 2 3 4 5] [1 2 3] []"},
	} {
		c := s.changed(t, till, from.says)
		equal(t, "OFF-01/S71 "+from.name, what(c), from.want)
		same(t, "OFF-01/S71 all of it from "+from.name, put(from.kept, c), all)
	}
	for name, id := range map[string]int64{"twice": 3, "none": 0, "less than none": -1} {
		_, err := s.changes(t.Context(), till, append(keptOf(all), saleapi.KeptProduct{Id: id, Fingerprint: "x"}))
		if p, ok := errors.AsType[*problem.Problem](err); !ok || p.Kind != problem.Invalid || p.Fields[0].Name != "products.5.id" {
			t.Errorf("OFF-01/S71 a product that is there %s: %v", name, err)
		}
	}
}

func TestSaleSetChangesLoseNothing(t *testing.T) {
	s := stocked(t)
	var kept saleapi.SaleSet
	if err := dbtest.Meanwhile(t, s.pool, "update catalog.product set trade_name = 'Sommut New' where id = 3", func() (err error) {
		kept, err = s.Service.set(t.Context(), till) // after the change began, and before it ends
		return err
	}); err != nil {
		t.Fatal(err)
	}
	c := s.changed(t, till, keptOf(kept))
	equal(t, "OFF-01/S72 what was kept", kept.Products[2].TradeName, "Sommut C")
	equal(t, "OFF-01/S72 what changed", what(c), "[3] [1 2 3] []")
}

func TestShopInSaleSet(t *testing.T) {
	s := stocked(t)
	shopOf := func(who db.Actor) string {
		plain, err := json.Marshal(s.set(t, who).Shop)
		var its Shop // every field that it does not get is null, and the text below shows that
		read := json.NewDecoder(strings.NewReader(string(plain)))
		read.DisallowUnknownFields()
		if again, bad := json.Marshal(its); errors.Join(err, bad, read.Decode(&its)) != nil || strings.Count(string(again), ":") != strings.Count(string(plain), ":") {
			t.Errorf("OFF-01/S74 not the fields of a bill: %s", plain)
		}
		var then org.Then
		wrong := dbtest.Read(t, s.db, who, func(ctx context.Context, r db.Reader) (err error) {
			then, err = org.AtTime(ctx, r, time.Now())
			return err
		})
		if all := ofShop(its, then); wrong != nil || len(all) != 0 {
			t.Errorf("OFF-01/S74 a bill with it is not right: %v, %v", all, wrong)
		}
		again, err := json.Marshal(its)
		if err != nil {
			t.Fatal(err)
		}
		return string(again)
	}
	equal(t, "OFF-01/S74", shopOf(till), `{"name":"ร้านสมมติ","legalName":"สมมติ จำกัด","addressShort":"1 ถนนสมมติ","taxAddress":null,"phone":"00","licenseNo":"สมมติ 1","taxId":"0999999999999","taxBranch":"00001","vatRegistered":true,"vatRate":700}`)
	none := `{"name":"two","legalName":"b","addressShort":null,"taxAddress":null,"phone":null,"licenseNo":null,"taxId":null,"taxBranch":null,"vatRegistered":%s,"vatRate":null}`
	equal(t, "OFF-01/S74 nobody knows whether it is registered", shopOf(branch), fmt.Sprintf(none, "null"))
	if err := dbtest.Exec(t, s.pool, "update org.legal_entity set vat_registered = false where id = 2"); err != nil {
		t.Fatal(err)
	}
	equal(t, "OFF-01/S74 not registered", shopOf(branch), fmt.Sprintf(none, "false"))
}

func TestOneSaleSetAtATime(t *testing.T) {
	s := stocked(t)
	s.sets.wait = 50 * time.Millisecond
	end, err := s.sets.take(t.Context(), till.Device)
	if err != nil {
		t.Fatal(err)
	}
	isBusy := func(scenario string, err error) {
		t.Helper()
		if p, ok := errors.AsType[*problem.Problem](err); !ok || p.Code != "sale_set_busy" || p.Kind != problem.TooMany || p.Wait <= 0 {
			t.Errorf("OFF-01/S76 %s: %v", scenario, err)
		}
	}
	before := s.app.Stat().AcquireCount()
	_, whole := s.Service.set(t.Context(), till)
	isBusy("all of it", whole)
	_, changes := s.changes(t.Context(), till, nil)
	isBusy("what changed", changes)
	if n := s.app.Stat().AcquireCount() - before; n != 0 {
		t.Errorf("OFF-01/S76 they took %d connections", n)
	}
	s.set(t, second) // another device does not wait

	s.sets.wait = time.Minute
	answers := make(chan error, mostWaiting)
	for range mostWaiting {
		go func() { _, err := s.Service.set(t.Context(), till); answers <- err }()
	}
	for late := time.Now().Add(time.Minute); s.sets.asking(till.Device) <= mostWaiting && time.Now().Before(late); time.Sleep(time.Millisecond) {
	}
	_, full := s.Service.set(t.Context(), till) // and does not wait a minute
	isBusy("too many wait", full)
	end()
	for range mostWaiting {
		if err := soon.From(t, "the answer to who waited", answers); err != nil {
			t.Errorf("OFF-01/S76 who waited: %v", err)
		}
	}
	if n := s.sets.asking(till.Device); n != 0 {
		t.Errorf("OFF-01/S76 %d are still counted", n)
	}
}

func TestRevokedWhileItWaits(t *testing.T) {
	s := stocked(t)
	end, err := s.sets.take(t.Context(), till.Device)
	if err != nil {
		t.Fatal(err)
	}
	answers := make(chan error, 2)
	go func() { _, err := s.Service.set(t.Context(), till); answers <- err }()
	go func() { _, err := s.changes(t.Context(), till, nil); answers <- err }()
	for late := time.Now().Add(time.Minute); s.sets.asking(till.Device) < 3 && time.Now().Before(late); time.Sleep(time.Millisecond) {
	}
	if err := dbtest.Exec(t, s.pool, "update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'x' where id = 1"); err != nil {
		t.Fatal(err)
	}
	end()
	for range 2 {
		if p, ok := errors.AsType[*problem.Problem](soon.From(t, "the answer to who waited", answers)); !ok || p.Code != "device_revoked" {
			t.Errorf("OFF-01/S75 revoked while it waited: %v", p)
		}
	}
}
