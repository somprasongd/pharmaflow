package sale

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// Made up, after more: 6 was closed, 7 is an accountant, 8 works in shop 2 only, 9 is an assistant who may not sell, 10 came in
// July, 11 is a pharmacist, 14 an owner and 15 both, who may not go over a ceiling, 12 was a pharmacist until somebody took that away in
// July, and 13 got a right in July.
const crew = `insert into org.staff (organization_id, name, license_no, active, created_at, updated_at) values (1, 'สมมติ หก', null, false, '2026-01-01Z', '2026-02-01Z'), (1, 'สมมติ เจ็ด', null, true, '2026-01-01Z', '2026-01-01Z'),
		(1, 'สมมติ แปด', null, true, '2026-01-01Z', '2026-01-01Z'), (1, 'สมมติ เก้า', null, true, '2026-01-01Z', '2026-01-01Z'), (1, 'สมมติ สิบ', null, true, '2026-07-01Z', '2026-07-01Z'),
		(1, 'สมมติ สิบเอ็ด', 'สมมติ 11', true, '2026-01-01Z', '2026-01-01Z'), (1, 'สมมติ สิบสอง', 'สมมติ 12', true, '2026-01-01Z', '2026-07-01Z'), (1, 'สมมติ สิบสาม', null, true, '2026-01-01Z', '2026-01-01Z'), (1, 'สมมติ สิบสี่', null, true, '2026-01-01Z', '2026-01-01Z'), (1, 'สมมติ สิบห้า', 'สมมติ 15', true, '2026-01-01Z', '2026-01-01Z');
	insert into org.staff_shop (shop_id, staff_id, role, updated_at) values (1, 6, 'assistant', '2026-01-01Z'), (1, 7, 'accountant', '2026-01-01Z'), (2, 8, 'owner', '2026-01-01Z'), (1, 9, 'assistant', '2026-01-01Z'),
		(1, 10, 'assistant', '2026-07-01Z'), (1, 11, 'pharmacist', '2026-01-01Z'), (1, 13, 'assistant', '2026-01-01Z'), (1, 14, 'owner', '2026-01-01Z'), (1, 15, 'owner', '2026-01-01Z'), (1, 15, 'pharmacist', '2026-01-01Z');
	insert into org.staff_permission (shop_id, staff_id, permission, allowed, updated_at) values (1, 9, 'sell', false, '2026-01-01Z'), (1, 11, 'exceed-discount-limit', false, '2026-01-01Z'),
		(1, 13, 'exceed-discount-limit', true, '2026-07-01Z'), (1, 14, 'exceed-discount-limit', false, '2026-01-01Z'), (1, 15, 'exceed-discount-limit', false, '2026-01-01Z')`

func TestWhoSoldAndWhoGave(t *testing.T) {
	s := setup(t)
	if err := dbtest.Exec(t, s.pool, more+";"+crew); err != nil {
		t.Fatal(err)
	}
	plain := func() Bill { return sold(soaps(1, 1000)) }
	less := func(satang int64) Bill { return off(plain(), satang, satang) }
	at := func(each int64) Bill { return sold(set(soaps(1, 1000), each)) }
	by := func(b Bill, seller, giver int64) Bill { return with(b, func(b *Bill) { gave(b, seller, giver) }) }
	nobody := func(b Bill) Bill {
		return with(b, func(b *Bill) {
			if b.Discount != nil {
				b.Discount.By = nil
			} else {
				b.Lines[0].OverrideBy = nil
			}
		})
	}
	// 4 sets a price of 10% less, and giver takes satang off all of it
	two := func(giver, satang int64) Bill {
		return with(off(at(900), satang, satang), func(b *Bill) { b.Seller, b.Lines[0].OverrideBy, b.Discount.By = new(int64(3)), new(int64(4)), &giver })
	}
	each := with(sold(set(soaps(1, 1000), 999), set(soaps(1, 1000), 900)), func(b *Bill) {
		b.Seller, b.Lines[0].OverrideBy, b.Lines[1].OverrideBy = new(int64(1)), new(int64(3)), new(int64(4))
	})
	const over, unproven, both = "1:over_ceiling 0:over_ceiling ", "1:giver_unproven 0:giver_unproven ", "1:over_ceiling 1:giver_unproven 0:over_ceiling 0:giver_unproven "
	all := []struct {
		what string
		bill Bill
		want string
	}{
		{"BIL-01/S35 an owner", plain(), ""},
		{"BIL-01/S35 an assistant", by(plain(), 3, 3), ""},
		{"BIL-01/S35 a pharmacist on the last day", with(by(plain(), 4, 4), func(b *Bill) { b.SoldAt = "2026-06-30T23:30:00+07:00" }), ""},
		{"BIL-01/S35 and on the day after", with(by(plain(), 4, 4), func(b *Bill) { b.SoldAt = "2026-07-01T00:30:00+07:00" }), "0:seller_not_here "},
		{"BIL-01/S35 no such number", by(plain(), 99, 99), "0:seller_not_here "},
		{"BIL-01/S35 only of another shop", by(plain(), 8, 8), "0:seller_not_here "},
		{"BIL-01/S35 who came later", by(plain(), 10, 10), "0:seller_not_here "},
		{"BIL-01/S35 closed", by(plain(), 6, 6), "0:seller_closed "},
		{"BIL-01/S35 a role that does not sell", by(plain(), 7, 7), "0:seller_no_right "},
		{"BIL-01/S35 the right was taken away", by(plain(), 9, 9), "0:seller_no_right "},

		{"BIL-01/S36 nobody says who gave a discount", nobody(less(1)), "0:giver_unknown " + over},
		{"BIL-01/S36 nobody says who set a higher price", nobody(at(1001)), "1:price_set 1:giver_unknown "},
		{"BIL-01/S36 a discount of nothing", nobody(less(0)), ""},
		{"BIL-01/S36 of another shop", by(at(1001), 1, 8), "1:price_set 1:giver_not_here "},
		{"BIL-01/S36 no such number", by(less(1), 1, 99), "0:giver_not_here " + over},
		{"BIL-01/S36 closed", by(less(1), 1, 6), "0:giver_closed " + over},
		{"BIL-01/S36 an assistant sets a higher price", by(at(1001), 3, 3), "1:price_set 1:giver_no_right "},
		{"BIL-01/S36 the right was taken away", by(at(1000), 1, 11), "1:price_set 1:giver_no_right "},
		{"BIL-01/S36 a pharmacist sets a higher price", by(at(1001), 3, 4), "1:price_set "},
		{"BIL-01/S36 who sold is not named twice", by(at(1001), 6, 6), "1:price_set 0:seller_closed "},

		{"BIL-01/S37 an assistant sells, and a pharmacist gives too much", by(less(101), 3, 4), both},
		{"BIL-01/S37 an owner sells, and an assistant gives", by(less(1), 1, 3), over},
		{"BIL-01/S37 two who each may", two(1, 50), "1:price_set " + unproven},
		{"BIL-01/S37 one who gives twice", two(4, 50), "1:price_set " + both},
		{"BIL-01/S37 the second may give nothing", two(3, 1), "1:price_set " + both},
		{"BIL-01/S37 only the line of who may not", each, "1:price_set 2:price_set 1:giver_no_right " + over},
		{"BIL-01/S37 an owner who may not go over a ceiling", by(less(1), 14, 14), over},
		{"BIL-01/S37 a pharmacist who may not", by(less(100), 11, 11), ""},
		{"BIL-01/S37 an owner who is a pharmacist too, and may not", by(less(100), 15, 15), ""},
		{"BIL-01/S37 and more", by(less(101), 15, 15), over},

		{"BIL-01/S38 half of it by an owner, as an assistant says", by(less(500), 3, 1), unproven},
		{"BIL-01/S38 as a pharmacist says", by(less(200), 4, 1), unproven},
		{"BIL-01/S38 as a price", by(at(899), 4, 1), "1:price_set " + unproven},
		{"BIL-01/S38 5% by a pharmacist, as an assistant says", by(less(50), 3, 4), unproven},
		{"BIL-01/S38 5% by an owner, as a pharmacist says, who may give that", by(less(50), 4, 1), ""},
		{"BIL-01/S38 a pharmacist gives 10%, and says that another gave 10% more", with(two(11, 90), func(b *Bill) { b.Seller = new(int64(4)) }), "1:price_set " + unproven},
		{"BIL-01/S38 nobody knows what the seller may give", by(less(1), 5, 1), "0:seller_changed " + unproven},
		{"BIL-01/S38 nobody says who sold", with(less(1), func(b *Bill) { b.Seller = nil }), "0:seller_unknown " + unproven},
		{"BIL-01/S38 the owner sells", by(less(500), 1, 1), ""},

		{"BIL-01/S39 the seller was saved since", by(plain(), 5, 5), "0:seller_changed "},
		{"BIL-01/S39 a role is gone since", by(less(500), 12, 12), "0:seller_changed "},
		{"BIL-01/S39 a right was given since", by(less(500), 13, 13), "0:seller_changed "},
		{"BIL-01/S39 who gave a discount", by(less(500), 1, 5), "0:giver_changed "},
		{"BIL-01/S39 who set a price", by(at(1), 1, 12), "1:price_set 1:giver_changed "},
	}
	for i, one := range all {
		equal(t, one.what, s.reasons(t, byte(i+1), one.bill), one.want)
	}
	equal(t, "BIL-01/S35 each is there, and asked for its goods", s.rows(t, "select concat_ws(' ', count(distinct sale_id), count(*) = count(*) filter (where exists (select from sale.sale_check c where c.line_id = l.id and c.why = 'short'))) from sale.sale_line l"), fmt.Sprint(len(all), " t"))
	first := s.record(t, till, 1, all[0].bill)
	if err := dbtest.Exec(t, s.pool, "update org.staff set updated_at = '2026-08-01Z'"); err != nil {
		t.Fatal(err)
	}
	equal(t, "BIL-01/S39 sent again after a change", s.record(t, till, 1, all[0].bill), first)
}

func TestWhatCannotBeSold(t *testing.T) {
	s := setup(t)
	if err := dbtest.Exec(t, s.pool, more); err != nil {
		t.Fatal(err)
	}
	for i, one := range []struct{ what, sql, want string }{
		{"suspended", "update catalog.shop_product set suspended = true, suspended_reason = 'เหตุสมมติ' where product_id = 2", "1:suspended "},
		{"the shop changed what it does with it since", "update catalog.shop_product set suspended = false, suspended_reason = null, updated_at = '2026-06-02Z' where product_id = 2", "1:product_changed "},
		{"with another total", "", "1:product_changed 1:line_total_other 0:total_other "},
		{"the shop sells it since", "update catalog.shop_product set created_at = '2026-06-02Z' where product_id = 2", "1:not_in_shop "},
		{"the shop does not sell it", "delete from catalog.shop_product where product_id = 2 and shop_id = 1", "1:not_in_shop "},
		{"no kind", "insert into catalog.shop_product (shop_id, product_id, created_at, updated_at) values (1, 2, '2026-01-01Z', '2026-01-01Z'); update catalog.product set kind = null, kind_by = null, kind_at = null where id = 2", "1:kind_unknown "},
		{"named like a drug", "update catalog.product set kind = 'food', kind_by = 1, kind_at = '2026-01-01Z', named_like_drug = true where id = 2", "1:named_like_drug "},
		{"it waits for a pharmacist", "update catalog.product set kind = 'drug', needs_pharmacist = true, named_like_drug = false where id = 2", "1:legal_class_unknown 1:not_confirmed "},
		{"a class that no rule sells", "insert into drugref.legal_class (code, name_th, rank) values ('made_up', 'สมมติ', 99); update catalog.product set legal_class = 'made_up', needs_pharmacist = false where id = 2", "1:class_without_rule "},
		{"one that may be sold", "update catalog.product set legal_class = 'general' where id = 2", ""},
		{"the product was saved since", "update catalog.product set legal_class = 'made_up', updated_at = '2026-06-02Z' where id = 2", "1:product_changed 0:no_total "},
	} {
		b := sold(soaps(1, 1000))
		if one.sql == "" {
			b = sold(soaps(1, 900))
			b.Lines[0].From = catalog.FromRetail
		} else if err := dbtest.Exec(t, s.pool, one.sql); err != nil {
			t.Fatal(one.what, err)
		}
		equal(t, "BIL-01/S40 "+one.what, s.reasons(t, byte(i+1), b), one.want)
	}
}

func TestTimeOfADevice(t *testing.T) {
	s := setup(t)
	now := time.Now()
	for i, one := range []struct {
		what   string
		device int64
		seq    int
		ago    time.Duration
		want   string
	}{
		{"the fifth comes first", 1, 50, 5 * time.Hour, ""},
		{"then the third", 1, 30, 7 * time.Hour, ""},
		{"the fourth, a little before the third", 1, 40, 7*time.Hour + 4*time.Minute, ""},
		{"the sixth, before the fifth", 1, 60, 5*time.Hour + 6*time.Minute, "sold_backwards"},
		{"the second, after the third", 1, 20, 6 * time.Hour, "sold_backwards"},
		{"another device", 2, 70, 9 * time.Hour, ""},
		{"one that is still to come", 1, 80, -time.Hour, "sold_at_wrong"},
		{"after that one", 1, 90, 4 * time.Hour, ""},
		{"a day less than it can be kept", 2, 60, 29 * 24 * time.Hour, ""},
		{"longer than it can be kept", 2, 50, 31 * 24 * time.Hour, "sold_long_ago"},
	} {
		b := bill(i+1, soaps(1, 1000))
		b.SoldAt = now.Add(-one.ago).Format(time.RFC3339)
		if one.device == 2 {
			b.No = strings.Replace(b.No, "-A-", "-B-", 1)
		}
		s.send(t, one.device, event(i+1), fmt.Sprint(one.seq), body(b))
		equal(t, "BIL-01/S41 "+one.what, s.rows(t, "select why from sale.sale_check c join sale.sale s on s.id = c.sale_id where why <> 'short' and s.event_id = '"+event(i+1)+"' order by c.id"), one.want)
	}
}

func TestLotsOfASale(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 1, new("2026-05-31"), nil) // had expired
	s.receive(t, 2, 2, 5, nil, nil)
	s.receive(t, 3, 2, 5, new("2099-12-31"), nil) // came after the sale
	s.receive(t, 4, 1, 5, new("2026-05-31"), nil)
	s.receive(t, 5, 1, 5, new("2099-12-31"), nil) // is kept apart
	s.receive(t, 6, 1, 5, nil, nil)
	if err := dbtest.Exec(t, s.pool, `update catalog.product set kind = 'food' where id = 2; update stock.lot set created_at = case id when 3 then timestamptz '2026-06-01T10:06:00+07:00' else '2026-01-01Z' end;
		insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, 5, 'sellable', -5, 'quarantine_in', 'made.up:1', 'สมมติ'), (1, 5, 'quarantined', 5, 'quarantine_in', 'made.up:1', 'สมมติ')`); err != nil {
		t.Fatal(err)
	}
	for i, one := range []struct {
		what string
		line Line
		want string
	}{
		{"one that expired, and there are too few", pieces(2, 3, 1, 3), "expired_when_sold, lot_short"},
		{"and nothing is left of it", pieces(2, 1, 1, 1), "lot_short, expired_when_sold"},
		{"one without a known day", pieces(2, 1, 2, 1), "lot_day_unknown"},
		{"nor of something for the house", pieces(1, 1, 6, 1), ""},
		{"one that came after the sale", pieces(2, 1, 3, 1), "lot_received_since"},
		{"both, as the server chose", pieces(2, 6), "lot_received_since, lot_day_unknown"},
		{"what is left has expired or is kept apart", pieces(1, 5), "short, short_some_expired, short_some_held"},
		{"one that is kept apart", pieces(1, 1, 5, 1), "lot_held"},
		{"one of another product", pieces(1, 1, 1, 1), "lot_of_another_product"},
		{"a medical supply without a known day", pieces(2, 1, 2, 1), "lot_day_unknown"},
	} {
		if i == 9 {
			if err := dbtest.Exec(t, s.pool, "update catalog.product set kind = 'medical_supply' where id = 2"); err != nil {
				t.Fatal(err)
			}
		}
		s.record(t, till, byte(i+1), sold(one.line))
		equal(t, "BIL-01/S42 "+one.what, s.rows(t, fmt.Sprintf("select why from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id = '%02x000000-0000-0000-0000-000000000000' and why <> 'bill_no_used' order by c.id", i+1)), one.want)
	}
}
