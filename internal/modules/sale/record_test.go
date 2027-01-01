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

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// Made-up people and products: 1 works in shop 1, and 2 in shop 2 of another legal entity. Unit 1 is the base of product 1, 2 is
// a box of 10 of it, and 3 is the base of product 2. Devices 1 and 2 are of shop 1, and 3 is of shop 2.
const people = `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b');
	insert into org.shop (legal_entity_id, name) values (1, 'one'), (2, 'two');
	insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ'), (1, 'สมมติ บริษัทอื่น');
	insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (2, 2, 'owner');
	insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (1, 'B', 'หลังร้าน', 1), (2, 'A', 'หน้าร้าน', 2);
	insert into catalog.product (organization_id, trade_name) values (1, 'Made-up A'), (1, 'Made-up B');
	insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 1, 'เม็ด', 1, true), (1, 1, 'กล่อง', 10, false), (1, 2, 'ชิ้น', 1, true)`

var (
	till   = db.Actor{Shop: 1, Staff: 1, Device: 1}
	second = db.Actor{Shop: 1, Staff: 1, Device: 2}
	branch = db.Actor{Shop: 2, Staff: 2, Device: 3}
)

type shop struct {
	*Service
	db        *db.DB
	pool, app *pgxpool.Pool
}

// known is what the server knows of the time of every sale here: one of each unit costs 10 baht, for whoever buys it.
// 1 unlocked both devices of shop 1 before all of them, and still uses them.
const known = `update catalog.product set kind = 'household', needs_pharmacist = false, kind_by = 1, kind_at = '2026-01-01Z', updated_at = '2026-01-01Z'; update org.staff set created_at = '2026-01-01Z', updated_at = '2026-01-01Z';
	insert into catalog.shop_product (shop_id, product_id, created_at, updated_at) select s, p, '2026-01-01Z', '2026-01-01Z' from generate_series(1, 2) s, generate_series(1, 2) p; update org.staff_shop set updated_at = '2026-01-01Z';
	insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_at, created_by) select s, u, 'retail', 1, 1000, '2026-01-01Z', '2026-01-01Z', s from generate_series(1, 2) s, generate_series(1, 3) u;
	insert into org.device_session (shop_id, device_id, staff_id, token_hash) select shop_id, id, 1, sha256('made up') from org.device where shop_id = 1;
	insert into org.staff_unlock (shop_id, device_id, session_id, staff_id, unlocked_at, active_at) select shop_id, device_id, id, 1, '2026-01-01Z', now() from org.device_session;
	insert into sale.bill_series (shop_id, device_id, n, name, store, epoch, created_by, created_at) select shop_id, id, 1, code, gen_random_uuid(), 'made up', 1, '2026-01-01Z' from org.device where shop_id = 1`

// isUsedBy makes somebody else the one who unlocked device 1.
func (s shop) isUsedBy(t *testing.T, staff int64) {
	t.Helper()
	s.run(t, fmt.Sprintf("update org.staff_unlock set staff_id = %d where device_id = 1", staff))
}

// serving is the service of a server with this database. This module may not call drugref, and nothing of its service is needed to look for names.
func serving(at *db.DB) *Service {
	return New(at, stock.New(at), catalog.New(at, nil, stock.HasMoved).Merging(stock.HadLot))
}

func setup(t *testing.T) shop {
	t.Helper()
	s := empty(t)
	if err := dbtest.Exec(t, s.pool, known); err != nil {
		t.Fatal(err)
	}
	return s
}

func empty(t *testing.T) shop {
	t.Helper()
	d := dbtest.New(t)
	if err := dbtest.Exec(t, d.Owner, people); err != nil {
		t.Fatal(err)
	}
	return shopOf(d)
}

func shopOf(d dbtest.DB) shop {
	server := db.New(d.App)
	return shop{serving(server), server, d.Owner, d.App}
}

// another is a shop with all that this one has now. To make one again for each case of a test takes five times as long.
func (s shop) another(t *testing.T) shop {
	t.Helper()
	d := dbtest.Copy(t, dbtest.DB{App: s.app, Owner: s.pool})
	if _, err := db.Migrate(t.Context(), d.Owner); err != nil { // nothing is missing, but a copy lets anyone make temporary tables until then
		t.Fatal(err)
	}
	return shopOf(d)
}

func (s shop) rows(t *testing.T, sql string) string {
	t.Helper()
	return strings.ReplaceAll(dbtest.Rows(t, s.pool, sql), "\n", ", ")
}

func equal(t *testing.T, scenario, got, want string) {
	t.Helper()
	if got != want {
		t.Errorf("%s got %q, want %q", scenario, got, want)
	}
}

// receive makes one more lot in shop 1. cost: of all of it.
func (s shop) receive(t *testing.T, ref int, product int64, qty int32, expires *string, cost *int64) {
	t.Helper()
	if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
		_, err := s.stock.Receive(ctx, tx, []stock.Receipt{{Ref: fmt.Sprintf("purchase.goods_receipt_line:%d", ref), Product: product, Qty: qty, Expires: expires, Cost: cost}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

// record gives the whole answer as JSON.
func (s shop) record(t *testing.T, who db.Actor, event byte, b Bill) string {
	t.Helper()
	var out Recorded
	if err := dbtest.Write(t, s.db, who, func(ctx context.Context, tx *db.Tx) (err error) {
		out, err = s.Record(ctx, tx, [16]byte{event}, b, SoldWith{})
		return err
	}); err != nil {
		return err.Error()
	}
	text, _ := json.Marshal(out) // of numbers and texts, which cannot fail
	return string(text)
}

// pieces is a line in the base unit, with lots in hand as lot and quantity in turn.
func pieces(product int64, qty int32, lots ...int32) Line {
	l := Line{Product: product, Name: "Made-up", Unit: 1, UnitName: "เม็ด", Factor: 1, Qty: qty, From: catalog.FromRetail, Normal: new(int64(qty) * 1000), Total: new(int64(qty) * 1000)}
	if product == 2 {
		l.Unit, l.UnitName = 3, "ชิ้น"
	}
	for pair := range slices.Chunk(lots, 2) {
		l.Picked = append(l.Picked, Picked{int64(pair[0]), pair[1]})
	}
	return l
}

func bill(no int, lines ...Line) Bill {
	return Bill{No: fmt.Sprintf("RX-2569-12-A-%06d", no), SoldAt: time.Now().Format(time.RFC3339), Seller: new(int64(1)), RulesVersion: rulesVersion, Shop: Shop{Name: new("one"), LegalName: new("a")}, Total: sum(lines), Cash: paid(sum(lines)), Lines: lines}
}

// paid is that much in cash, out of 10 baht more.
func paid(satang *int64) *Cash {
	return &Cash{satang, new(*satang + 1000), new(int64(1000))}
}

// sum is what the bill of these lines comes to, or 10 baht without any.
func sum(lines []Line) *int64 {
	total := int64(0)
	for _, l := range lines {
		total += amount(l.Total) - amount(l.Discount)
	}
	if len(lines) == 0 {
		total = 1000
	}
	return &total
}

// left is how many of each lot there are, and count how many rows each table has.
const (
	left  = "select concat_ws(' ', lot_id, qty) from stock.stock_balance order by lot_id"
	count = `select concat_ws(' ', (select count(*) from sale.sale), (select count(*) from sale.sale_line), (select count(*) from sale.sale_line_lot), (select count(*) from sale.sale_payment),
		(select count(*) from sale.sale_check), (select count(*) from sale.sale_other), (select count(*) from stock.stock_movement), (select count(*) from stock.backorder))`
)

func TestRecordBill(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 1, 12, new("2099-01-31"), new(int64(100)))
	s.receive(t, 2, 1, 5, new("2099-12-31"), nil)
	s.receive(t, 3, 2, 5, new("2099-12-31"), new(int64(0)))
	before := s.rows(t, count)
	box := pieces(1, 1)
	box.Unit, box.UnitName, box.Factor = 2, "กล่อง", 10
	b := bill(1, box, pieces(1, 4), pieces(2, 2), pieces(2, 4))
	if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
		_, err := s.Record(ctx, tx, [16]byte{1}, b, SoldWith{})
		return errors.Join(err, errors.New("made up"))
	}); err.Error() != "made up" {
		t.Fatal("BIL-01/S1 ", err)
	}
	equal(t, "BIL-01/S1 nothing is left of it", s.rows(t, count), before)

	first := s.record(t, till, 1, b)
	equal(t, "BIL-01/S1 BIL-01/S11", first[strings.Index(first, ","):], `,"IsOther":false,"Costs":["83.33333",null,"0",null],"Checks":[{"Line":4,"Why":"short"}],"Below":null}`)
	equal(t, "BIL-01/S1 the lots and their costs", s.rows(t, "select concat_ws(' ', l.position, t.lot_id, t.qty_base, coalesce(t.unit_cost::float8::text, '?')) from sale.sale_line_lot t join sale.sale_line l on l.id = t.line_id order by l.position, t.lot_id"),
		"1 1 10 8.333333, 2 1 2 8.333333, 2 2 2 ?, 3 3 2 0, 4 3 3 0")

	s.receive(t, 4, 2, 9, nil, nil)
	saved := s.rows(t, count)
	equal(t, "BIL-01/S2 again", s.record(t, till, 1, b), first)
	equal(t, "BIL-01/S2 through another device", s.record(t, second, 1, b), first)
	equal(t, "BIL-01/S2 nothing more", s.rows(t, count), saved)

	b.Total = new(int64(1))
	equal(t, "BIL-01/S3", s.record(t, till, 1, b), strings.Replace(first, "false", "true", 1))
	equal(t, "BIL-01/S3 again", s.record(t, till, 1, b), strings.Replace(first, "false", "true", 1))
	equal(t, "BIL-01/S3 what came first stays, and the other is kept once", s.rows(t, "select concat_ws(' ', s.total, o.content ->> 'total', o.device_id, o.created_by) from sale.sale s left join sale.sale_other o on o.sale_id = s.id"), "11000 1 1 1")
	equal(t, "BIL-01/S1 BIL-01/S3 nothing moved again", s.rows(t, left), "1 0, 2 3, 3 0, 4 9")
}

func TestBillsAtOnce(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 1, 1, new("2099-12-31"), nil)
	answers := make(chan string, 3)
	if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
		if err := stock.Lock(ctx, tx, []int64{1}); err != nil {
			return err
		}
		b := bill(1, pieces(1, 1))
		go func() { answers <- s.record(t, till, 1, b) }()
		go func() { answers <- s.record(t, till, 1, b) }()
		go func() { answers <- s.record(t, second, 2, b) }()
		for range 1000 {
			if s.rows(t, "select count(*)::text from pg_locks where locktype in ('advisory', 'transactionid') and not granted and database is not distinct from (select oid from pg_database where datname = current_database())") == "3" {
				return nil
			}
			time.Sleep(10 * time.Millisecond)
		}
		return errors.New("the three do not wait")
	}); err != nil {
		t.Fatal("BIL-01/S4 ", err)
	}
	all := []string{soon.From(t, "one", answers), soon.From(t, "another", answers), soon.From(t, "the last", answers)}
	slices.Sort(all)
	equal(t, "BIL-01/S2 BIL-01/S4 two of the three are the same", fmt.Sprint(len(slices.Compact(all))), "2")
	equal(t, "BIL-01/S4", s.rows(t, count), "2 2 1 2 1 0 2 1")
	equal(t, "BIL-01/S4 the stock, and BIL-01/S9 no reason for the same number from another device", s.rows(t, left)+"|"+s.rows(t, "select why from sale.sale_check"), "1 0|short")
}

func TestBillThatCannotBeRight(t *testing.T) {
	s := setup(t)
	day := func(from int) string { return s.rows(t, fmt.Sprintf("select (org.today() + %d)::text", from)) }
	s.receive(t, 1, 1, 100, new("2099-12-31"), nil)
	s.receive(t, 2, 1, 100, new("2099-01-31"), nil) // what the server chooses
	s.receive(t, 3, 2, 100, new(day(-1)), nil)
	if err := dbtest.Exec(t, s.pool, "update stock.lot set created_at = '2026-01-01Z'"); err != nil {
		t.Fatal(err)
	}
	for i, one := range []struct {
		what   string
		change func(*Bill)
		want   string // the reasons
		took   string // from each lot
	}{
		{"BIL-01/S5 fewer than the line", func(b *Bill) { b.Lines[0] = pieces(1, 6, 1, 2) }, "1:picked_wrong, 0:shop_other", "1 6"},
		{"BIL-01/S5 more than the line", func(b *Bill) { b.Lines[0] = pieces(1, 3, 1, 9) }, "1:picked_wrong, 0:shop_other", "1 3"},
		{"BIL-01/S5 a lot twice", func(b *Bill) { b.Lines[0] = pieces(1, 3, 1, 1, 1, 2) }, "1:picked_wrong, 0:shop_other", "1 3"},
		{"BIL-01/S5 less than nothing of a lot", func(b *Bill) { b.Lines[0] = pieces(1, 3, 1, -1) }, "1:picked_wrong, 0:shop_other", "1 3"},
		{"BIL-01/S5 more than can be, and nothing", func(b *Bill) {
			b.Lines = []Line{{Product: 1, Unit: 2, Factor: 10, Qty: 1<<31 - 1, Total: new(int64(1))}, pieces(1, 0)}
		}, "1:qty_wrong, 2:qty_wrong, 0:shop_other, 1:line_total_other, 0:no_total", ""},
		{"BIL-01/S6 no such day", func(b *Bill) { b.Lines[0].OnBox = new("2027-02-30") }, "1:on_box_wrong, 0:shop_other", "2 1"},
		{"BIL-01/S6 too few digits", func(b *Bill) { b.Lines[0].OnBox = new("2027-2-3") }, "1:on_box_wrong, 0:shop_other", "2 1"},
		{"BIL-01/S6 a Buddhist year", func(b *Bill) { b.Lines[0].OnBox = new("2570-01-31") }, "1:on_box_wrong, 0:shop_other", "2 1"},
		{"BIL-01/S7 still to come", func(b *Bill) { b.SoldAt = "2399-01-01T10:00:00+07:00" }, "0:sold_at_wrong", "2 1"}, // when both lots have expired
		{"BIL-01/S7 a clock that is a little fast", func(b *Bill) { b.SoldAt = time.Now().Add(time.Minute).Format(time.RFC3339) }, "0:shop_other", "2 1"},
		{"BIL-01/S7 before the lot expired", func(b *Bill) { b.SoldAt, b.Lines[0] = day(-2)+"T10:00:00+07:00", pieces(2, 1) }, "1:expired_since, 0:shop_other", "3 1"},
		{"BIL-01/S8 no such product, and no total", func(b *Bill) { b.Lines = append(b.Lines, Line{Product: 99, Factor: 1, Qty: 1}) }, "2:product_unknown, 2:total_unknown, 0:shop_other, 0:no_total", "2 1"},
		{"BIL-01/S8 a unit that holds another number", func(b *Bill) { b.Lines[0].Unit = 2 }, "1:unit_other, 0:shop_other, 0:no_total", "2 1"},
		{"BIL-01/S8 nobody knows how much was paid", func(b *Bill) { b.Cash = &Cash{} }, "0:not_paid, 0:shop_other", "2 1"},
		{"BIL-01/S7 BIL-01/S8 BIL-01/S9 nothing at all", func(b *Bill) { *b = Bill{} }, "0:bill_no_wrong, 0:sold_at_wrong, 0:seller_unknown, 0:total_unknown, 0:not_paid, 0:no_lines, 0:rules_other", ""},
		{"BIL-01/S9 a number twice", func(b *Bill) { b.No = "RX-2569-12-A-000001" }, "0:bill_no_used, 0:shop_other", "2 1"},
		{"BIL-01/S9 a number that is too long", func(b *Bill) { b.No = strings.Repeat("เลข", 5000) }, "0:bill_no_wrong, 0:shop_other", "2 1"},
		{"BIL-01/S5 BIL-01/S6 BIL-01/S8 all at once", func(b *Bill) {
			b.Seller, b.Cash, b.Lines[0] = nil, nil, pieces(1, 101, 1, 200)
			b.Lines[0].OnBox = new("x")
		}, "0:seller_unknown, 0:not_paid, 1:on_box_wrong, 1:picked_wrong, 1:lot_short, 0:shop_other", "1 85"},
	} {
		no := i + 1
		b := bill(no, pieces(1, 1))
		b.Shop.Name = new("one\x00") // so the shop is another one too
		if one.change(&b); b.Total != nil {
			if b.Total = sum(b.Lines); b.Cash != nil && b.Cash.Amount != nil {
				b.Cash = paid(b.Total)
			}
		}
		got := s.record(t, till, byte(no), b)
		mine := fmt.Sprintf("where s.event_id = '%02x000000-0000-0000-0000-000000000000'", no)
		equal(t, one.what+": "+got, s.rows(t, "select coalesce(l.position, 0) || ':' || c.why from sale.sale_check c join sale.sale s on s.id = c.sale_id left join sale.sale_line l on l.id = c.line_id "+mine+" order by c.id"), one.want)
		equal(t, one.what, s.rows(t, "select concat_ws(' ', t.lot_id, sum(t.qty_base)) from sale.sale_line_lot t join sale.sale_line l on l.id = t.line_id join sale.sale s on s.id = l.sale_id "+mine+" group by t.lot_id"), one.took)
		sent, _ := json.Marshal(b)
		equal(t, "BIL-01/S13 "+one.what, s.rows(t, "select s.content::text from sale.sale s "+mine), string(sent))
		equal(t, "BIL-01/S2 "+one.what, s.record(t, till, byte(no), b), got)
	}
}

func TestBillStays(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 1, 1, nil, nil)
	n := func(n int64) *int64 { return &n }
	// Everything that a device can say, and no two alike.
	b := Bill{No: "RX-1", SoldAt: "2026-12-01T10:00:00+07:00", Seller: n(11), RulesVersion: 4, Discount: &Discount{n(12), new(int32(13)), n(14)}, Total: n(15), Cash: &Cash{n(16), n(17), n(18)},
		Shop:  Shop{new("ร้านสมมติ"), new("สมมติ จำกัด"), new("1 ถนนสมมติ"), new("1 ถนนสมมติ จังหวัดสมมติ"), new("00"), new("สมมติ 1"), new("0999999999999"), new("00001"), new(true), new(int32(700))},
		Lines: []Line{{1, "Made-up", 2, "กล่อง", 10, 3, "override", n(19), n(20), n(21), n(22), n(23), []Picked{{1, 30}}, new("2099-01-31"), ""}}}
	s.record(t, second, 1, b)
	b.Total = nil
	s.record(t, second, 1, b)
	s.record(t, second, 2, Bill{})
	if err := dbtest.Exec(t, s.pool, "update org.shop set name = 'new', phone = '99'; update org.legal_entity set name = 'new', vat_registered = false"); err != nil {
		t.Fatal(err)
	}
	equal(t, "BIL-01/S13 under these names", s.rows(t, "select content::text from sale.sale where id = 1"), `{"no":"RX-1","soldAt":"2026-12-01T10:00:00+07:00","seller":11,"rulesVersion":4,"shop":{"name":"ร้านสมมติ","legalName":"สมมติ จำกัด","addressShort":"1 ถนนสมมติ","taxAddress":"1 ถนนสมมติ จังหวัดสมมติ","phone":"00","licenseNo":"สมมติ 1","taxId":"0999999999999","taxBranch":"00001","vatRegistered":true,"vatRate":700},"discount":{"satang":12,"share":13,"by":14},"total":15,"cash":{"amount":16,"tendered":17,"change":18},"lines":[{"product":1,"name":"Made-up","unit":2,"unitName":"กล่อง","factor":10,"qty":3,"from":"override","normal":19,"override":20,"overrideBy":21,"total":22,"discount":23,"picked":[{"lot":1,"qty":30}],"onBox":"2099-01-31"}]}`)
	equal(t, "BIL-01/S10 BIL-01/S13 every column, and what nobody knows", s.rows(t, "select (to_jsonb(s) - 'content' - 'created_at' || jsonb_build_object('sold_at', extract(epoch from sold_at)::bigint, 'listed_at', case when listed_at = created_at then 'when it came' else extract(epoch from listed_at)::bigint::text end))::text from sale.sale s order by id"), `{"id": 1, "phone": "00", "total": 15, "no_key": "1-XR", "tax_id": "0999999999999", "bill_no": "RX-1", "parties": [11, 14, 21], "shop_id": 1, "sold_at": 1796094000, "event_id": "01000000-0000-0000-0000-000000000000", "rounding": null, "vat_rate": 700, "device_id": 2, "listed_at": "1796094000", "seller_id": 11, "shop_name": "ร้านสมมติ", "created_by": 1, "legal_name": "สมมติ จำกัด", "license_no": "สมมติ 1", "tax_branch": "00001", "tax_address": "1 ถนนสมมติ จังหวัดสมมติ", "address_short": "1 ถนนสมมติ", "vat_registered": true, "has_all_parties": true, "legal_entity_id": 1}, `+
		`{"id": 3, "phone": null, "total": null, "no_key": "", "tax_id": null, "bill_no": "", "parties": [], "shop_id": 1, "sold_at": null, "event_id": "02000000-0000-0000-0000-000000000000", "rounding": null, "vat_rate": null, "device_id": 2, "listed_at": "when it came", "seller_id": null, "shop_name": null, "created_by": 1, "legal_name": null, "license_no": null, "tax_branch": null, "tax_address": null, "address_short": null, "vat_registered": null, "has_all_parties": false, "legal_entity_id": 1}`)
	equal(t, "BIL-01/S1 BIL-01/S13 the line", s.rows(t, "select to_jsonb(l)::text from sale.sale_line l"), `{"id": 1, "qty": 3, "total": 22, "factor": 10, "sale_id": 1, "shop_id": 1, "discount": 23, "position": 1, "qty_base": 30, "unit_name": "กล่อง", "product_id": 1, "printed_name": "Made-up"}`)
	equal(t, "BIL-01/S1 BIL-01/S13 the cash", s.rows(t, "select to_jsonb(p)::text from sale.sale_payment p"), `{"id": 1, "amount": 16, "change": 18, "method": "cash", "channel": null, "sale_id": 1, "shop_id": 1, "tendered": 17, "reference": null, "confirmed_by": null}`)
	equal(t, "BIL-01/S6 a day on the box that is one", s.rows(t, "select box_expires_on::text from stock.backorder"), "2099-01-31")
	of := bill(1, pieces(1, 1)) // with the shop as it is after the changes above
	of.Seller = new(int64(2))
	of.Shop = Shop{Name: new("new"), LegalName: new("new"), Phone: new("99"), VATRegistered: new(false)}
	s.record(t, branch, 1, of) // the event of the other shop, and this one has no goods
	var seen string
	if err := dbtest.Read(t, s.db, branch, func(ctx context.Context, r db.Reader) error { return r.QueryRow(ctx, count).Scan(&seen) }); err != nil {
		t.Fatal(err)
	}
	equal(t, "BIL-01/S12 another shop sees its own", seen, "1 1 0 1 1 0 0 1")
	refused := []string{"insert into sale.sale_line (shop_id, sale_id, position, printed_name, unit_name, factor, qty) values (1, 1, 9, 'x', 'x', 1, 1)", "insert into sale.sale_line_lot (shop_id, line_id, lot_id, qty_base) values (1, 1, 1, 1)",
		"insert into sale.sale_payment (shop_id, sale_id, amount) values (1, 1, 1)", "insert into sale.sale_check (shop_id, sale_id, why) values (1, 1, 'x')",
		"insert into sale.sale_review (shop_id, sale_id, topic) values (1, 1, 'x')"}
	for _, table := range []string{"sale", "sale_line", "sale_line_lot", "sale_payment", "sale_check", "sale_other"} {
		refused = append(refused, "update sale."+table+" set shop_id = shop_id", "delete from sale."+table)
	}
	for _, sql := range refused {
		if err := dbtest.Exec(t, s.pool, sql); db.Violated(err) != "sale_stays" {
			t.Errorf("BIL-01/S12 %s: %v", sql, err)
		}
	}
}
