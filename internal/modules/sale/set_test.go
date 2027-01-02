package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// Made up, after people: shop 1 sells 2, 3 and 4, has suspended 5 and does not sell 1. Shop 2, of
// another legal entity, sells 1 and 3. Every cost is 777.
const goods = `insert into catalog.product (organization_id, trade_name, name_th, generic_name, strength_text, dosage_form, kind, kind_by, kind_at, legal_class, has_ingredient, needs_pharmacist, named_like_drug) values
		(1, 'Sommut C', 'ยาสมมติ ค', 'Made-up A', '500 mg', 'tablet', 'drug', 1, now(), 'dangerous', true, false, false), (1, 'Sommut D', null, null, null, null, 'supplement', 1, now(), null, false, true, true),
		(1, 'Sommut E', null, null, null, null, 'household', 1, now(), null, null, false, false);
	insert into catalog.product_ingredient (organization_id, product_id, position, substance_name) values (1, 3, 1, 'Made-up A'), (1, 3, 2, 'Made-up B');
	insert into catalog.product_unit (organization_id, product_id, name, factor, is_base, retired_at, retired_by) values (1, 3, 'เม็ด', 1, true, null, null), (1, 3, 'แผง', 10, false, null, null), (1, 3, 'กล่อง', 50, false, '2026-03-01T00:00:00Z', 1),
		(1, 4, 'เม็ด', 1, true, null, null), (1, 5, 'ชิ้น', 1, true, null, null);
	insert into catalog.product_barcode (organization_id, product_unit_id, barcode, confirmed_by, confirmed_at, removed_by, removed_at) values (1, 4, '2000000000022', 1, now(), null, null), (1, 5, '2000000000039', null, null, null, null),
		(1, 5, '2000000000046', 1, now(), 1, now()), (1, 1, '2000000000053', 1, now(), null, null);
	insert into catalog.shop_product (shop_id, product_id, suspended, suspended_reason) values (1, 3, false, null), (1, 4, false, null), (1, 2, false, null), (1, 5, true, 'เหตุสมมติ'), (2, 3, false, null), (2, 1, false, null);
	insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, is_total, is_cancelled, starts_at, created_at, created_by) values
		(1, 4, 'retail', 1, 900, false, false, '2026-01-01Z', '2026-01-01Z', 1), (1, 4, 'retail', 1, 1000, false, false, '2026-02-01Z', '2026-01-01Z', 1), (1, 4, 'retail', 1, 1200, false, false, '2099-01-01Z', '2026-01-01Z', 1),
		(1, 4, 'retail', 1, 1250, false, false, '2099-01-01Z', '2026-01-02Z', 1), (1, 4, 'retail', 1, null, false, true, '2099-02-01Z', '2026-01-01Z', 1), (1, 4, 'retail', 1, null, false, false, '2099-03-01Z', '2026-01-01Z', 1),
		(1, 4, 'retail', 3, 2500, true, false, '2026-02-01Z', '2026-01-01Z', 1), (1, 4, 'member', 1, 950, false, false, '2026-02-01Z', '2026-01-01Z', 1), (1, 5, 'retail', 1, 9000, false, false, '2026-02-01Z', '2026-01-01Z', 1),
		(1, 8, 'retail', 1, 4321, false, false, '2026-02-01Z', '2026-01-01Z', 1), (2, 4, 'retail', 1, 5432, false, false, '2026-02-01Z', '2026-01-01Z', 2), (2, 1, 'retail', 1, 5433, false, false, '2026-02-01Z', '2026-01-01Z', 2);
	insert into stock.lot (shop_id, product_id, lot_no, exp_date, unit_cost) values (1, 3, 'L1', '2099-12-31', 777), (1, 3, null, null, 777), (1, 3, 'L3', '2026-01-31', 777), (1, 3, 'L4', '2099-01-31', 777), (1, 5, 'L5', null, 777), (2, 3, 'L6', '2098-12-31', 777);
	insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, 1, 'sellable', 10, 'receive', 'a.b:1', null), (1, 2, 'sellable', 2, 'receive', 'a.b:2', null), (1, 2, 'quarantined', 3, 'adjust', 'a.b:3', 'x'),
		(1, 3, 'sellable', 1, 'receive', 'a.b:4', null), (1, 3, 'to_destroy', 4, 'adjust', 'a.b:5', 'x'), (1, 4, 'sellable', 1, 'receive', 'a.b:6', null), (1, 4, 'sellable', -1, 'sale', 'a.b:7', null), (1, 5, 'sellable', 8, 'receive', 'a.b:8', null), (2, 6, 'sellable', 6, 'receive', 'a.b:9', null);
	insert into org.shop_option (shop_id, key, enabled, reason, switched_at, switched_by, updated_by) values (1, 'drug_bulk_price', true, 'เหตุสมมติ', now(), 1, 1), (2, 'drug_item_discount', true, 'เหตุสมมติ', now(), 2, 2);
	insert into cash.cutoff_plan (shop_id, mode, count_minutes, mode_changed_at, updated_by) values (1, 'remind', 45, '2026-06-01T03:00:00Z', 1);
	insert into cash.shift_cutoff (shop_id, minute, weekdays, is_on, created_at, created_by) values (1, 1290, 96, true, '2026-06-02T03:00:00Z', 1), (1, 1080, 31, true, '2026-05-01T03:00:00Z', 1), (1, 721, 127, false, '2026-05-01T03:00:00Z', 1);
	insert into org.shop_setting (shop_id, key, value) values (1, 'cash_rounding', '50'), (2, 'cash_rounding', '25');
	insert into org.pay_channel (shop_id, name, method, needs_reference, retired_at, created_by, updated_by) values (1, 'ธนาคารสมมติ', 'transfer', true, null, 1, 1), (1, 'เลิกใช้', 'other', false, now(), 1, 1), (2, 'สาขาอื่น', 'card', false, null, 2, 2), (1, 'บัตรสมมติ', 'card', false, null, 1, 1);
	insert into org.pay_channel (shop_id, name, method, promptpay_id, needs_reference, retired_at, created_by, updated_by) values (1, 'พร้อมเพย์สมมติ', 'promptpay', '0800000000', false, null, 1, 1), (1, 'เลิกใช้สอง', 'promptpay', '0800000001', false, now(), 1, 1), (2, 'สาขาอื่นสอง', 'promptpay', '0800000002', false, null, 2, 2);
	update org.shop set name = 'ร้านสมมติ', address_short = '1 ถนนสมมติ', phone = '00', license_no = 'สมมติ 1', tax_branch = '00001' where id = 1;
	update org.legal_entity set name = 'สมมติ จำกัด', tax_id = '0999999999999', vat_registered = true, vat_rate = 700 where id = 1; update org.legal_entity set tax_id = '0888888888888' where id = 2`

func (s shop) set(t *testing.T, who db.Actor) (out saleapi.SaleSet) {
	t.Helper()
	if err := dbtest.Within(t, "the whole set", func(ctx context.Context) (err error) {
		out, err = s.Service.set(ctx, who)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

func stocked(t *testing.T) shop {
	t.Helper()
	s := empty(t)
	if err := dbtest.Exec(t, s.pool, goods); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestSaleSet(t *testing.T) {
	s := stocked(t)
	locked := db.Actor{Shop: 1, Device: 1}
	out := s.set(t, locked)
	var file struct{ Set json.RawMessage }
	text, err := os.ReadFile("../../../test/cases/sale-set.json")
	plain, wrong := json.Marshal(out)
	if err := errors.Join(err, wrong, json.Unmarshal(text, &file)); err != nil {
		t.Fatal(err)
	}
	if out.Epoch == "" || out.Position < 1 || time.Since(out.ServerTime).Abs() > time.Hour {
		t.Errorf("OFF-01/S46 OFF-01/S47 epoch %q, position %d, time %s", out.Epoch, out.Position, out.ServerTime)
	}
	// Both as they are sent, so that a field that is left out, or a cost that is there, is not the same.
	got, want := utc(tree(plain)).(map[string]any), utc(tree(file.Set)).(map[string]any)
	for _, each := range []string{"epoch", "installation", "deviceAddedAt", "position", "serverTime"} { // another one each time
		got[each] = want[each]
	}
	prints, wants := got["products"].([]any), want["products"].([]any)
	seen := map[any]bool{}
	for i := range min(len(prints), len(wants)) {
		its := prints[i].(map[string]any)
		if text, _ := its["fingerprint"].(string); len(text) != 16 || seen[text] {
			t.Errorf("OFF-01/S44 the fingerprint %q", text)
		}
		seen[its["fingerprint"]] = true
		its["fingerprint"] = wants[i].(map[string]any)["fingerprint"]
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("OFF-01/S44 OFF-01/S45 PAY-02/S8 PAY-08/S11 POS-07/S73 POS-07/S182 not as in the file:\n%s", plain)
	}
	// All that was sent, also what the file does not have, but for what is another one each time: that may have any of these numbers in it.
	rest, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	for _, never := range []string{"777", "4321", "5432", "5433", "0888888888888", "0800000001", "0800000002", "cost", "เหตุสมมติ", "สมมติ เจ้าของ", "เลิกใช้", "สาขาอื่น"} {
		if strings.Contains(string(rest), never) {
			t.Errorf("OFF-01/S45 PAY-02/S8 %q is sent", never)
		}
	}

	other := s.set(t, db.Actor{Shop: 2, Device: 3})
	if other.Settings.Cutoffs != nil {
		t.Errorf("PAY-08/S11 a shop that never said when: %+v", *other.Settings.Cutoffs)
	}
	has := fmt.Sprint(other.ShopId, other.DeviceId, other.Settings.DrugBulkPrice, other.Settings.DrugItemDiscount, other.Settings.CashRounding)
	for _, p := range other.Products {
		has += fmt.Sprint(" ", p.Id, p.CannotSellBecause)
		for _, u := range p.Units {
			for _, one := range u.Prices {
				has += fmt.Sprint(" ", u.Id, ":", *one.Satang)
			}
		}
	}
	for _, l := range other.Lots {
		has += fmt.Sprint(" lot ", l.Id, " of ", l.ProductId, ": ", l.Sellable)
	}
	equal(t, "OFF-01/S45 another legal entity", has, "2 3 false true 25 1 [kind_unknown not_confirmed] 1:5433 2 [kind_unknown not_confirmed not_in_shop] 3 [] 4:5432 4 [not_confirmed named_like_drug not_in_shop] 5 [not_in_shop] lot 6 of 3: 6")
}

// utc makes the same text of the same moment.
func utc(x any) any {
	switch x := x.(type) {
	case map[string]any:
		for name, value := range x {
			x[name] = utc(value)
		}
	case []any:
		for i := range x {
			x[i] = utc(x[i])
		}
	case string:
		if at, ok := moment("2006-01-02T15:04:05Z07:00", x); ok {
			return at.UTC().String()
		}
	}
	return x
}

func TestSaleSetIsOneView(t *testing.T) {
	s := stocked(t)
	first := s.set(t, till)
	// It began before the set, has changed a product and a lot, and ends while the set is halfway.
	change := `create table public.mine as select pg_current_xact_id()::text::bigint as number;
		update catalog.product set trade_name = 'Sommut New' where id = 3; insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) values (1, 1, 'sellable', -4, 'sale', 'a.b:20');
		lock table catalog.product_barcode in access exclusive mode`
	var during saleapi.SaleSet
	if err := dbtest.Meanwhile(t, s.pool, change, func() (err error) {
		if err := dbtest.Exec(t, s.pool, "create table public.later as select 1"); err != nil { // it began after the change, and ends before it
			return err
		}
		during, err = s.Service.set(t.Context(), till)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	after := s.set(t, till)
	look := func(set saleapi.SaleSet) string {
		at := slices.IndexFunc(set.Lots, func(l saleapi.LotInSet) bool { return l.Id == 1 })
		return fmt.Sprint(set.Products[2].TradeName, " ", set.Lots[at].Sellable)
	}
	equal(t, "OFF-01/S46 all of it from before", look(during), "Sommut C 10")
	equal(t, "OFF-01/S46 the next one", look(after), "Sommut New 6")
	var number int64
	if _, err := fmt.Sscan(s.rows(t, "select number::text from public.mine"), &number); err != nil {
		t.Fatal(err)
	}
	for end := time.Now().Add(time.Minute); after.Position <= number && time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		after = s.set(t, till) // another test in the same PostgreSQL may hold it back for a moment
	}
	if during.Position > number || after.Position <= number || first.Position > during.Position {
		t.Errorf("OFF-01/S46 positions %d, %d and %d, and the change that the second did not show is %d", first.Position, during.Position, after.Position, number)
	}
	equal(t, "OFF-01/S47 the same database", after.Epoch, first.Epoch)
}

func TestSaleSetOfACopy(t *testing.T) {
	d := dbtest.New(t)
	// Only the server of the tests can be asked for two of them, so each is read here in another way than the program does.
	parts := dbtest.Rows(t, d.Owner, `select md5(concat_ws(' ', (select system_identifier from pg_control_system()), (select oid from pg_database where datname = current_database()),
		lpad(to_hex((select timeline_id from pg_control_checkpoint())), 8, '0'), (select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'goose_db_version')))`)
	if err := dbtest.Exec(t, d.Owner, people); err != nil {
		t.Fatal(err)
	}
	of := func(d dbtest.DB) string {
		at := db.New(d.App)
		return shop{serving(at), at, d.Owner, d.App}.set(t, till).Epoch
	}
	first := of(d)
	equal(t, "OFF-01/S47 the cluster, the database, the line of its history and its first table", first, parts)
	one, two := of(dbtest.Copy(t, d)), of(dbtest.Copy(t, d))
	if first == one || first == two || one == two {
		t.Errorf("OFF-01/S47 a database is %s, and two copies of it %s and %s", first, one, two)
	}
}

func TestInstallationOfARestoredServer(t *testing.T) {
	d := dbtest.New(t)
	of := func(d dbtest.DB) shop {
		at := db.New(d.App)
		return shop{serving(at), at, d.Owner, d.App}
	}
	was := of(d)
	was.run(t, people)
	restored := of(dbtest.Copy(t, d)) // devices that either of them adds from here on are only in that one
	for _, s := range []shop{was, restored} {
		s.run(t, "insert into org.device (shop_id, code, name, created_by) values (1, 'C', 'เครื่องใหม่', 1)")
	}
	added := db.Actor{Shop: 1, Device: 4}
	before, after := was.set(t, till), restored.set(t, till)
	equal(t, "OFF-01/S158 the number of the installation", after.Installation, dbtest.Rows(t, d.Owner, "select id from platform.installation"))
	if len(before.Installation) != 36 || after.Installation != before.Installation || after.Epoch == before.Epoch || after.DeviceAddedAt != before.DeviceAddedAt || before.DeviceAddedAt == 0 {
		t.Errorf("OFF-01/S158 it is %s, added %d, epoch %s, and restored %s, added %d, epoch %s", before.Installation, before.DeviceAddedAt, before.Epoch, after.Installation, after.DeviceAddedAt, after.Epoch)
	}
	if one, other := was.set(t, added), restored.set(t, added); one.DeviceId != other.DeviceId || one.DeviceAddedAt == other.DeviceAddedAt {
		t.Errorf("OFF-01/S158 device %d added %d has the number of device %d added %d", one.DeviceId, one.DeviceAddedAt, other.DeviceId, other.DeviceAddedAt)
	}
	changed := restored.changed(t, added, nil)
	equal(t, "OFF-01/S158 what changed says both too", fmt.Sprint(changed.Installation, changed.DeviceAddedAt), fmt.Sprint(after.Installation, restored.set(t, added).DeviceAddedAt))
	for _, never := range []string{"update platform.installation set id = gen_random_uuid()", "delete from platform.installation", "insert into platform.installation (only_one) values (true)"} {
		if err := dbtest.Exec(t, d.App, never); err == nil || !strings.Contains(err.Error(), "permission denied") {
			t.Errorf("OFF-01/S158 %s: %v", never, err)
		}
	}
}

type counter struct{ n int }

func (c *counter) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	c.n++
	return ctx
}
func (*counter) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func TestSaleSetAsksOnce(t *testing.T) {
	s := stocked(t)
	conf, asked := s.app.Config(), &counter{}
	conf.ConnConfig.Tracer = asked
	pool, err := pgxpool.NewWithConfig(t.Context(), conf)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	at := db.New(pool)
	s.Service = serving(at)
	s.set(t, till) // the first use of a connection may ask more
	asked.n = 0
	s.set(t, till)
	few := asked.n
	if err := dbtest.Exec(t, s.pool, `with p as (insert into catalog.product (organization_id, trade_name) select 1, 'More ' || n from generate_series(1, 200) n returning id),
		u as (insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, id, 'ชิ้น', 1, true from p) insert into catalog.shop_product (shop_id, product_id) select 1, id from p`); err != nil {
		t.Fatal(err)
	}
	asked.n = 0
	if all := s.set(t, till); all.ProductCount != 205 || int(all.ProductCount) != len(all.Products) || asked.n != few || few > 20 {
		t.Errorf("OFF-01/S49 %d statements for %d products, and %d for 5", asked.n, all.ProductCount, few)
	}
}
