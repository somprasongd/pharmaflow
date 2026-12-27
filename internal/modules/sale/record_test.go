package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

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
	db   *db.DB
	pool *pgxpool.Pool
}

func setup(t *testing.T) shop {
	t.Helper()
	d := dbtest.New(t)
	if err := dbtest.Exec(t, d.Owner, people); err != nil {
		t.Fatal(err)
	}
	server := db.New(d.App)
	return shop{New(stock.New(server)), server, d.Owner}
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
		out, err = s.Record(ctx, tx, [16]byte{event}, b)
		return err
	}); err != nil {
		return err.Error()
	}
	text, _ := json.Marshal(out) // of numbers and texts, which cannot fail
	return string(text)
}

// pieces is a line in the base unit, with lots in hand as lot and quantity in turn.
func pieces(product int64, qty int32, lots ...int32) Line {
	l := Line{Product: product, Name: "Made-up", Unit: 1, UnitName: "เม็ด", Factor: 1, Qty: qty, Total: new(int64(qty) * 100)}
	if product == 2 {
		l.Unit, l.UnitName = 3, "ชิ้น"
	}
	for pair := range slices.Chunk(lots, 2) {
		l.Picked = append(l.Picked, Picked{int64(pair[0]), pair[1]})
	}
	return l
}

func bill(no int, lines ...Line) Bill {
	return Bill{No: fmt.Sprintf("RX-2569-12-A-%06d", no), SoldAt: time.Now().Format(time.RFC3339), Seller: 1, RulesVersion: 4, Total: new(int64(1000)), Cash: &Cash{1000, new(int64(2000)), new(int64(1000))}, Lines: lines}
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
	s.receive(t, 3, 2, 5, nil, new(int64(0)))
	before := s.rows(t, count)
	box := pieces(1, 1)
	box.Unit, box.UnitName, box.Factor = 2, "กล่อง", 10
	b := bill(1, box, pieces(1, 4), pieces(2, 2), pieces(2, 4))
	if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
		_, err := s.Record(ctx, tx, [16]byte{1}, b)
		return errors.Join(err, errors.New("made up"))
	}); err.Error() != "made up" {
		t.Fatal("BIL-01/S1 ", err)
	}
	equal(t, "BIL-01/S1 nothing is left of it", s.rows(t, count), before)

	first := s.record(t, till, 1, b)
	equal(t, "BIL-01/S1 BIL-01/S11", first[strings.Index(first, ","):], `,"IsOther":false,"Costs":["83.33333",null,"0",null],"Checks":[{"Line":4,"Why":"short"}]}`)
	equal(t, "BIL-01/S1 the lots and their costs", s.rows(t, "select concat_ws(' ', l.position, t.lot_id, t.qty_base, coalesce(t.unit_cost::float8::text, '?')) from sale.sale_line_lot t join sale.sale_line l on l.id = t.line_id order by l.position, t.lot_id"),
		"1 1 10 8.333333, 2 1 2 8.333333, 2 2 2 ?, 3 3 2 0, 4 3 3 0")
	equal(t, "BIL-01/S1 the cash", s.rows(t, "select concat_ws(' ', method, amount, tendered, change) from sale.sale_payment"), "cash 1000 2000 1000")
	equal(t, "BIL-01/S1 the stock", s.rows(t, left), "1 0, 2 3, 3 0")

	s.receive(t, 4, 2, 9, nil, nil)
	saved := s.rows(t, count)
	equal(t, "BIL-01/S2 again", s.record(t, till, 1, b), first)
	equal(t, "BIL-01/S2 through another device", s.record(t, second, 1, b), first)
	equal(t, "BIL-01/S2 nothing more", s.rows(t, count), saved)

	less := b
	less.Total = new(int64(1))
	for range 2 {
		equal(t, "BIL-01/S3", s.record(t, till, 1, less), strings.Replace(first, "false", "true", 1))
	}
	equal(t, "BIL-01/S3 what came first stays, and the other is kept once", s.rows(t, "select concat_ws(' ', s.total, o.content ->> 'total', o.device_id, o.created_by) from sale.sale s left join sale.sale_other o on o.sale_id = s.id"), "1000 1 1 1")
	equal(t, "BIL-01/S3 nothing moved", s.rows(t, left), "1 0, 2 3, 3 0, 4 9")
}

func TestBillsAtOnce(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 1, 1, nil, nil)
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
	equal(t, "BIL-01/S4 the stock", s.rows(t, left)+"|"+s.rows(t, "select why from sale.sale_check"), "1 0|short")
}

func TestBillThatCannotBeRight(t *testing.T) {
	s := setup(t)
	day := func(from int) string { return s.rows(t, fmt.Sprintf("select (org.today() + %d)::text", from)) }
	s.receive(t, 1, 1, 100, new("2099-12-31"), nil)
	s.receive(t, 2, 1, 100, new("2099-01-31"), nil) // what the server chooses
	s.receive(t, 3, 2, 100, new(day(-1)), nil)
	for i, one := range []struct {
		what   string
		change func(*Bill)
		want   string // the reasons
		took   string // from each lot
	}{
		{"BIL-01/S5 fewer than the line", func(b *Bill) { b.Lines[0] = pieces(1, 6, 1, 2) }, "1:picked_wrong", "1 6"},
		{"BIL-01/S5 more than the line", func(b *Bill) { b.Lines[0] = pieces(1, 3, 1, 9) }, "1:picked_wrong", "1 3"},
		{"BIL-01/S5 a lot twice", func(b *Bill) { b.Lines[0] = pieces(1, 3, 1, 1, 1, 2) }, "1:picked_wrong", "1 3"},
		{"BIL-01/S5 less than nothing of a lot", func(b *Bill) { b.Lines[0] = pieces(1, 3, 1, -1) }, "1:picked_wrong", "1 3"},
		{"BIL-01/S5 no quantity", func(b *Bill) { b.Lines = append(b.Lines, pieces(1, 0)) }, "2:qty_wrong", "2 1"},
		{"BIL-01/S5 more than can be", func(b *Bill) { b.Lines[0].Unit, b.Lines[0].Factor, b.Lines[0].Qty = 2, 10, 1<<31-1 }, "1:qty_wrong", ""},
		{"BIL-01/S6 no such day", func(b *Bill) { b.Lines[0].OnBox = new("2027-02-30") }, "1:on_box_wrong", "2 1"},
		{"BIL-01/S6 too few digits", func(b *Bill) { b.Lines[0].OnBox = new("2027-2-3") }, "1:on_box_wrong", "2 1"},
		{"BIL-01/S6 a Buddhist year", func(b *Bill) { b.Lines[0].OnBox = new("2570-01-31") }, "1:on_box_wrong", "2 1"},
		{"BIL-01/S7 no moment", func(b *Bill) { b.SoldAt = "\x00" }, "0:sold_at_wrong", "2 1"},
		{"BIL-01/S7 still to come", func(b *Bill) { b.SoldAt = "2399-01-01T10:00:00+07:00" }, "0:sold_at_wrong", "2 1"}, // when both lots have expired
		{"BIL-01/S7 a clock that is a little fast", func(b *Bill) { b.SoldAt = time.Now().Add(time.Minute).Format(time.RFC3339) }, "", "2 1"},
		{"BIL-01/S7 before the lot expired", func(b *Bill) { b.SoldAt, b.Lines[0] = day(-2)+"T10:00:00+07:00", pieces(2, 1) }, "1:expired_since", "3 1"},
		{"BIL-01/S8 no such product", func(b *Bill) { b.Lines = append(b.Lines, pieces(99, 1)) }, "2:product_unknown", "2 1"},
		{"BIL-01/S8 a unit that holds another number", func(b *Bill) { b.Lines[0].Unit = 2 }, "1:unit_other", "2 1"},
		{"BIL-01/S8 not paid", func(b *Bill) { b.Cash = nil }, "0:not_paid", "2 1"},
		{"BIL-01/S9 a number twice", func(b *Bill) { b.No = "RX-2569-12-A-000001" }, "0:bill_no_used", "2 1"},
		{"BIL-01/S9 no number", func(b *Bill) { b.No = "" }, "0:bill_no_wrong", "2 1"},
		{"BIL-01/S9 a number that is too long", func(b *Bill) { b.No = strings.Repeat("เลข", 5000) }, "0:bill_no_wrong", "2 1"},
		{"BIL-01/S5 BIL-01/S6 BIL-01/S8 all at once", func(b *Bill) {
			b.Seller, b.Cash, b.Lines[0] = 0, nil, pieces(1, 101, 1, 200)
			b.Lines[0].OnBox = new("x")
		}, "0:not_paid, 1:on_box_wrong, 1:picked_wrong, 1:lot_short", "1 85"},
	} {
		no := i + 1
		b := bill(no, pieces(1, 1))
		b.Shop.Name = new("one\x00")
		one.change(&b)
		got := s.record(t, till, byte(no), b)
		mine := fmt.Sprintf("where s.event_id = '%02x000000-0000-0000-0000-000000000000'", no)
		equal(t, one.what+": "+got, s.rows(t, "select coalesce(l.position, 0) || ':' || c.why from sale.sale_check c join sale.sale s on s.id = c.sale_id left join sale.sale_line l on l.id = c.line_id "+mine+" order by c.id"), one.want)
		equal(t, one.what, s.rows(t, "select concat_ws(' ', t.lot_id, sum(t.qty_base)) from sale.sale_line_lot t join sale.sale_line l on l.id = t.line_id join sale.sale s on s.id = l.sale_id "+mine+" group by t.lot_id"), one.took)
		var kept Bill
		if err := json.Unmarshal([]byte(s.rows(t, "select s.content::text from sale.sale s "+mine)), &kept); err != nil || !reflect.DeepEqual(kept, b) {
			t.Errorf("BIL-01/S13 %s is not as it was sent: %v %v", one.what, kept, err)
		}
		equal(t, "BIL-01/S2 "+one.what, s.record(t, till, byte(no), b), got)
	}
	if got := s.record(t, second, 99, bill(1, pieces(1, 1))); !strings.HasSuffix(got, `"Checks":null}`) {
		t.Error("BIL-01/S9 the same number from another device: ", got)
	}
}

func TestBillStays(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 1, 1, nil, nil)
	b := bill(1, pieces(1, 2))
	b.Shop = Shop{Name: new("ร้านสมมติ"), LegalName: new("สมมติ จำกัด"), AddressShort: new("1 ถนนสมมติ"), TaxAddress: new("1 ถนนสมมติ จังหวัดสมมติ"), Phone: new("00"), LicenseNo: new("สมมติ 1"), TaxID: new("0999999999999"), VATRegistered: new(true), VATRate: new(int32(700))}
	s.record(t, till, 1, b)
	b.Total = nil
	s.record(t, till, 1, b)
	if err := dbtest.Exec(t, s.pool, "update org.shop set name = 'new', phone = '99'; update org.legal_entity set name = 'new', vat_registered = false"); err != nil {
		t.Fatal(err)
	}
	equal(t, "BIL-01/S10", s.rows(t, "select concat_ws('|', shop_name, legal_name, address_short, tax_address, phone, license_no, tax_id, coalesce(tax_branch, '?'), vat_registered, vat_rate, legal_entity_id) from sale.sale"),
		"ร้านสมมติ|สมมติ จำกัด|1 ถนนสมมติ|1 ถนนสมมติ จังหวัดสมมติ|00|สมมติ 1|0999999999999|?|t|700|1")
	s.record(t, branch, 1, bill(1, pieces(1, 1))) // the event of the other shop, and this one has no goods
	if err := dbtest.Read(t, s.db, branch, func(ctx context.Context, r db.Reader) (err error) {
		var seen string
		err = r.QueryRow(ctx, count).Scan(&seen)
		equal(t, "BIL-01/S12 another shop sees its own", seen, "1 1 0 1 1 0 0 1")
		return err
	}); err != nil {
		t.Error(err)
	}
	for _, table := range []string{"sale", "sale_line", "sale_line_lot", "sale_payment", "sale_check", "sale_other"} {
		for _, sql := range []string{"update sale." + table + " set shop_id = shop_id", "delete from sale." + table} {
			if err := dbtest.Exec(t, s.pool, sql); db.Violated(err) != "sale_stays" {
				t.Errorf("BIL-01/S12 %s: %v", sql, err)
			}
		}
	}
}
