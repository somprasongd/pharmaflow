package sale

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// twice is a server and what became of its backup. What was added after the backup has the same numbers in both: product 3 with unit 4,
// unit 5, which is of product 1 and then of product 2, lots 3 and 4, and person 3. with: what a device had from the first one after all that.
func twice(t *testing.T, before func(was shop)) (restored shop, with SoldWith) {
	t.Helper()
	d := dbtest.New(t)
	of := func(d dbtest.DB) shop {
		at := db.New(d.App)
		return shop{serving(at), at, d.Owner, d.App}
	}
	was := of(d)
	was.run(t, people)
	was.run(t, known)
	was.receive(t, 1, 1, 100, new("2099-12-31"), nil)
	was.receive(t, 2, 2, 100, new("2099-12-31"), nil)
	before(was)
	restored = of(dbtest.Copy(t, d))
	add := func(s shop, name string, unitOf int) {
		s.run(t, fmt.Sprintf(`insert into catalog.product (organization_id, trade_name) values (1, 'สมมติ %[1]s'); insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 3, 'ชิ้น', 1, true), (1, %[2]d, 'ลัง', 20, false);
			insert into org.staff (organization_id, name) values (1, 'สมมติ %[1]s'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 3, 'owner')`, name, unitOf))
		s.receive(t, 3, 1, 100, new("2099-12-31"), nil)
		s.receive(t, 4, 3, 100, new("2099-12-31"), nil)
	}
	add(was, "ก่อนกู้", 1)
	set := was.set(t, till)
	add(restored, "หลังกู้", 2)
	return restored, SoldWith{set.Epoch, set.ServerTime.Format(time.RFC3339Nano)}
}

// lines says of each line of a bill its product, what left the lots, what it lacks, and whether it has the reason.
func (s shop) lines(t *testing.T, no int) string {
	t.Helper()
	return s.rows(t, fmt.Sprintf(`select concat_ws(' ', coalesce(l.product_id::text, '-'), coalesce((select string_agg(m.lot_id || ':' || m.qty_delta, '+' order by m.lot_id) from stock.stock_movement m where m.ref = 'sale.sale_line:' || l.id), '-'),
		(select count(*) from stock.backorder b where b.ref = 'sale.sale_line:' || l.id), (select c.why from sale.sale_check c where c.line_id = l.id and c.why = 'goods_other'))
		from sale.sale_line l join sale.sale s on s.shop_id = l.shop_id and s.id = l.sale_id where s.event_id = '%s' order by l.position`, event(no)))
}

func other(product, unit int64, factor int32) Line {
	l := pieces(product, 1)
	l.Unit, l.Factor = unit, factor
	return l
}

func TestNumbersOfBeforeARestore(t *testing.T) {
	s, with := twice(t, func(shop) {})
	s.run(t, `update catalog.product set trade_name = 'สมมติ ชื่อใหม่', updated_at = now() where id = 1; update catalog.product_unit set name = 'เม็ดใหม่', updated_at = now() where id = 1; update stock.lot set exp_date = '2098-12-31', updated_at = now() where id = 1`)
	now := SoldWith{s.set(t, till).Epoch, "no time"}
	same := pieces(1, 1, 1, 1)
	for i, one := range []struct {
		what string
		with SoldWith
		ago  time.Duration // when it was sold. 0: while the restored server was there, and the device did not know yet
		line Line
		want string
	}{
		{"BIL-01/S68 another product", with, 0, other(3, 4, 1), "- - 0 goods_other, 1 1:-1 0"},
		{"BIL-01/S68 another product, sold before the server was restored", with, time.Hour, other(3, 4, 1), "- - 0 goods_other, 1 1:-1 0"},
		{"BIL-01/S68 another product, and no time of the sale", with, -time.Hour, other(3, 4, 1), "- - 0 goods_other, 1 1:-1 0"},
		{"BIL-01/S68 a unit of another product", with, 0, other(1, 5, 20), "1 - 0 goods_other, 1 1:-1 0"},
		{"BIL-01/S68 a lot in hand", with, 0, pieces(1, 3, 1, 1, 3, 2), "1 - 0 goods_other, 1 1:-1 0"},
		{"BIL-01/S69 the same, and the server chooses the lot", with, 0, pieces(2, 2), "2 2:-2 0, 1 1:-1 0"},
		{"BIL-01/S69 the same, by a clock that is slow", with, 9 * time.Hour, pieces(2, 2, 2, 2), "2 2:-2 0, 1 1:-1 0"},
		{"BIL-01/S69 sold with this server", now, 0, other(3, 4, 1), "3 4:-1 0, 1 1:-1 0"},
		{"BIL-01/S69 it does not say with which", SoldWith{SetAt: with.SetAt}, 0, other(3, 4, 1), "3 4:-1 0, 1 1:-1 0"},
		{"BIL-01/S69 with another one, and no time", SoldWith{Epoch: with.Epoch}, 0, pieces(2, 2), "- - 0 goods_other, - - 0 goods_other"},
	} {
		b := bill(i+1, one.line, same)
		b.SoldAt = time.Now().Add(-one.ago).Format(time.RFC3339)
		for n, result := range []string{"recorded", "same", "same"} { // BIL-01/S71
			if got := s.sendWith(t, one.with, 1, event(i+1), "A", fmt.Sprint(i+1), body(b)); !strings.HasPrefix(got, `{"result":"`+result) {
				t.Errorf("BIL-01/S71 %s, time %d: %s", one.what, n+1, got)
			}
			equal(t, one.what, s.lines(t, i+1), one.want)
		}
		equal(t, one.what+", what is printed and paid", s.rows(t, fmt.Sprintf("select concat_ws(' ', s.total, p.amount, string_agg(l.printed_name || l.qty || ' ' || l.total, ' ' order by l.position)) from sale.sale s join sale.sale_payment p on p.sale_id = s.id join sale.sale_line l on l.sale_id = s.id where s.event_id = '%s' group by s.id, s.total, p.id, p.amount", event(i+1))),
			fmt.Sprintf("%d %[1]d Made-up%d %d Made-up1 1000", *b.Total, one.line.Qty, *one.line.Total))
	}
	many := bill(11, other(3, 4, 1), other(3, 4, 1), same, other(1, 5, 20), pieces(1, 1, 3, 1), pieces(1, 1, 3, 1), pieces(2, 1), other(3, 4, 1))
	s.sendWith(t, with, 1, event(11), "A", "11", body(many))
	equal(t, "BIL-01/S68 many lines, next to each other or not", s.lines(t, 11), "- - 0 goods_other, - - 0 goods_other, 1 1:-1 0, 1 - 0 goods_other, 1 - 0 goods_other, 1 - 0 goods_other, 2 2:-1 0, - - 0 goods_other")
	entry := s.entries(t, viewer{Actor: till, seesCosts: true})
	if !strings.Contains(entry, "goods_other") {
		t.Error("BIL-01/S68 the queue does not say it: ", entry)
	}
}

// Every reason is the same, whether a device says that it sold with this server or nothing, also after somebody changed the names.
func TestBillsOfEveryDay(t *testing.T) {
	s, _ := twice(t, func(shop) {})
	s.run(t, "update catalog.product set trade_name = 'สมมติ ชื่อใหม่' where id = 1; update catalog.product_unit set name = 'เม็ดใหม่' where id = 1; update stock.lot set exp_date = '2098-12-31' where id = 1")
	set := s.set(t, till)
	reasons := func(no int, with SoldWith) string {
		b := bill(no, pieces(1, 1, 1, 1), pieces(2, 1))
		b.SoldAt = time.Now().Add(-9 * time.Hour).Format(time.RFC3339) // slow, and what is here was added after it
		s.sendWith(t, with, 1, event(no), "A", fmt.Sprint(no), body(b))
		return s.lines(t, no) + " | " + s.rows(t, fmt.Sprintf("select coalesce(l.position, 0) || ' ' || c.why from sale.sale_check c join sale.sale s on s.id = c.sale_id left join sale.sale_line l on l.id = c.line_id where s.event_id = '%s' order by c.id", event(no)))
	}
	silent := reasons(1, SoldWith{})
	equal(t, "BIL-01/S69 of now", reasons(2, SoldWith{set.Epoch, set.ServerTime.Format(time.RFC3339Nano)}), silent)
	equal(t, "BIL-01/S69 of now, long ago", reasons(3, SoldWith{set.Epoch, "2020-01-01T00:00:00Z"}), silent)
	equal(t, "BIL-01/S69 what it took", strings.Split(silent, " | ")[0], "1 1:-1 0, 2 2:-1 0")
}

func TestPeopleOfBeforeARestore(t *testing.T) {
	s, with := twice(t, func(shop) {})
	of := func(no int, with SoldWith, seller, giver int64) string {
		b := bill(no, pieces(1, 1), pieces(2, 1))
		b.SoldAt = time.Now().Add(time.Minute).Format(time.RFC3339) // after the new person came, so the time tells nothing
		b.Seller, b.Lines[1].Override, b.Lines[1].OverrideBy, b.Lines[1].From = &seller, new(int64(1000)), &giver, fromOverride
		text := strings.Replace(body(b), "{", `{"coupon":1,`, 1) // so that all of it is in sale.sale_sent too
		s.sendWith(t, with, 1, event(no), "A", fmt.Sprint(no), text)
		return s.rows(t, fmt.Sprintf(`select concat_ws(' ', coalesce(s.seller_id::text, '-'), s.parties, s.has_all_parties, t.parties, t.has_all_parties, s.content ->> 'seller', (select string_agg(c.why, ' ' order by c.id) from sale.sale_check c where c.sale_id = s.id and c.why ~ '_not_here'))
			from sale.sale s join sale.sale_sent t on t.event_id = s.event_id where s.event_id = '%s'`, event(no)))
	}
	equal(t, "BIL-01/S70 who sold", of(1, with, 3, 1), "- {1} f {1} f 3 seller_not_here")
	equal(t, "BIL-01/S70 who set a price", of(2, with, 1, 3), "1 {1} f {1} f 1 giver_not_here")
	equal(t, "BIL-01/S70 the same people", of(3, with, 1, 1), "1 {1} t {1} t 1")
	s.run(t, "delete from org.staff_unlock") // or who used it is part of these too (S189)
	equal(t, "BIL-01/S70 sold with this server", of(4, SoldWith{}, 3, 3), "3 {3} t {3} t 3")

	// Nobody has number 4 when these come, and then somebody new gets it.
	now := SoldWith{Epoch: s.set(t, till).Epoch}
	first := of(5, with, 4, 4)
	equal(t, "BIL-01/S70 a number that nobody has yet", first, "- {} f {} f 4 seller_not_here")
	equal(t, "BIL-01/S70 who set a price has a number that nobody has yet", of(6, with, 1, 4), "1 {1} f {1} f 1 giver_not_here")
	equal(t, "BIL-01/S70 the same, sold with this server", of(7, now, 4, 4), "4 {4} t {4} t 4 seller_not_here")
	noTime := bill(8, pieces(1, 1))
	noTime.SoldAt, noTime.Seller, noTime.Lines[0].OverrideBy = "", new(int64(4)), new(int64(4)) // and no price that was set
	s.sendWith(t, with, 1, event(8), "A", "8", body(noTime))
	equal(t, "BIL-01/S70 nobody knows when it was sold", s.rows(t, "select concat_ws(' ', coalesce(s.seller_id::text, '-'), s.parties, s.has_all_parties, (select string_agg(c.why, ' ' order by c.id) from sale.sale_check c where c.sale_id = s.id)) from sale.sale s where s.event_id = '"+event(8)+"'"),
		"- {} f sold_at_wrong seller_not_here")
	setPrice := bill(11, pieces(1, 1))
	setPrice.SoldAt, setPrice.Lines[0].Override, setPrice.Lines[0].OverrideBy = "", new(int64(1)), new(int64(4))
	s.sendWith(t, with, 1, event(11), "A", "11", body(setPrice))
	equal(t, "BIL-01/S70 BIL-01/S214 the owner is told of nobody", s.rows(t, "select concat_ws(' ', coalesce(staff_id::text, '-'), coalesce(amount::text, '-')) from sale.sale_review order by id desc limit 1"), "- -")
	sure := bill(12, pieces(1, 1))
	inHand(4, 1)(&sure)
	s.sendWith(t, with, 1, event(12), "A", "12", body(sure))
	equal(t, "BIL-01/S237 nobody who said that goods had not expired", s.rows(t, "select concat_ws(' ', r.topic, coalesce(r.staff_id::text, '-'), s.has_all_parties) from sale.sale_review r join sale.sale s on s.id = r.sale_id order by r.id desc limit 1"), "in_date - f")
	kept := "select concat_ws(' ', parties, has_all_parties) from sale.sale_sent where why = 'event_wrong' order by id"
	s.sendWith(t, with, 1, "none", "A", "9", body(noTime))
	s.sendWith(t, now, 1, "none", "A", "10", body(noTime))
	equal(t, "BIL-01/S70 what cannot be recorded", s.rows(t, kept), "{} f, {4} f")

	s.run(t, "insert into org.staff (organization_id, name) values (1, 'สมมติ คนใหม่'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 4, 'owner')")
	for _, one := range s.page(t, viewer{Actor: till, seesCosts: true}, nil).Entries {
		if one.BillId != nil && (*one.No == bill(5).No || *one.No == bill(8).No) && (one.SellerId != nil || one.SellerName != nil) {
			t.Errorf("BIL-01/S70 the queue says that %s was sold by %v", *one.No, one.SellerName)
		}
	}
	mine := []string{}
	for _, one := range s.page(t, viewer{Actor: db.Actor{Shop: 1, Staff: 4, Device: 1}, onlyOwn: true}, nil).Entries {
		mine = append(mine, *one.No)
	}
	equal(t, "BIL-01/S70 what the new person sees as their own", strings.Join(mine, " "), bill(7).No) // that one is as before there was S70
}

func TestSentBeforeARestore(t *testing.T) {
	first := bill(1, pieces(1, 2, 1, 2), pieces(2, 1))
	s, with := twice(t, func(was shop) { was.sendIn(t, 1, event(1), "A", "1", body(first)) })
	all := "select (select count(*) from sale.sale) || ' ' || (select count(*) from sale.sale_check) || ' ' || (select count(*) from stock.stock_movement)"
	before := s.rows(t, all)
	for range 2 {
		if got := s.sendWith(t, with, 1, event(1), "A", "1", body(first)); !strings.HasPrefix(got, `{"result":"same"`) {
			t.Error("BIL-01/S71 ", got)
		}
	}
	equal(t, "BIL-01/S71 nothing more", s.rows(t, all), before)
	equal(t, "BIL-01/S71 what it took", s.lines(t, 1), "1 1:-2 0, 2 2:-1 0")
}

func TestSellerOfWhatIsNoBillAfterARestore(t *testing.T) {
	s, with := twice(t, func(shop) {})
	sent := func(no int, with SoldWith, seller int64) {
		b := bill(no, pieces(1, 1))
		b.Seller = &seller
		s.sendWith(t, with, 1, "none", "A", fmt.Sprint(no), body(b))
	}
	sent(1, with, 3) // somebody else has this number now
	sent(2, with, 4) // nobody yet
	sent(3, with, 1)
	sent(4, SoldWith{Epoch: s.set(t, till).Epoch}, 3)
	s.run(t, "insert into org.staff (organization_id, name) values (1, 'สมมติ คนใหม่'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 4, 'owner')")
	got := []any{}
	for _, e := range s.page(t, owner, nil).Entries {
		got = append(got, []any{*e.No, e.SellerId, e.SellerName, e.Kept[0].SellerId, e.Kept[0].SellerName})
	}
	line := func(no int, seller string) string { return `["` + bill(no).No + `",` + seller + `,` + seller + `]` }
	equal(t, "BIL-01/S343", body(got), "["+strings.Join([]string{line(4, `3,"สมมติ หลังกู้"`), line(3, `1,"สมมติ เจ้าของ"`), line(2, "null,null"), line(1, "null,null")}, ",")+"]")
}
