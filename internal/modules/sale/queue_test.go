package sale

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

var owner = viewer{Actor: till, seesCosts: true}

func (s shop) page(t *testing.T, who viewer, page *string) (out saleapi.BillQueuePage) {
	t.Helper()
	if err := dbtest.Within(t, "the queue", func(ctx context.Context) (err error) {
		out, err = s.queue(ctx, who, page)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

func or(id *int64) int64 {
	if id == nil {
		return -1
	}
	return *id
}

// entries is each entry of the first page as its bill, its reasons, and why each other thing is kept.
func (s shop) entries(t *testing.T, who viewer) string {
	t.Helper()
	all := []string{}
	for _, e := range s.page(t, who, nil).Entries {
		one := fmt.Sprint(or(e.BillId))
		for _, r := range e.Reasons {
			if one += " "; r.Line != nil {
				one += fmt.Sprint(*r.Line, ":")
			}
			one += r.Why
		}
		for _, k := range e.Kept {
			one += " +" + k.Why
		}
		all = append(all, one)
	}
	return strings.Join(all, ", ")
}

// asBefore gives the lines with a price that somebody set, or with some of the discount of the bill, the reasons that they had until there
// was sale.sale_review, and what was below its cost the reason that it had until that was there too. They are still there for the bills of then: BIL-01/S215.
func (s shop) asBefore(t *testing.T) {
	t.Helper()
	s.run(t, `alter table sale.sale_check disable trigger keep; alter table sale.sale_review disable trigger keep;
		insert into sale.sale_check (shop_id, sale_id, line_id, why) select shop_id, sale_id, line_id, topic from sale.sale_review where topic = 'below_cost' order by id on conflict do nothing;
		delete from sale.sale_review where topic = 'below_cost'; alter table sale.sale_review enable trigger keep;
		insert into sale.sale_check (shop_id, sale_id, line_id, why) select l.shop_id, l.sale_id, l.id, w.why from sale.sale_line l join sale.sale s on s.id = l.sale_id
			cross join lateral (values ('price_set', s.content::jsonb -> 'lines' -> (l.position - 1) ->> 'override'), ('over_ceiling', s.content::jsonb ->> 'discount')) w (why, said) where w.said is not null order by l.id on conflict do nothing;
		alter table sale.sale_check enable trigger keep`)
}

func TestQueue(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 100, new("2099-12-31"), nil)
	equal(t, "BIL-01/S45 nothing yet", body(s.page(t, owner, nil)), `{"entries":[],"total":0}`)
	fine, odd := body(bill(1, soaps(1, 1000))), bill(2, soaps(1, 1000), set(soaps(1, 1000), 900))
	s.send(t, 1, event(1), "1", fine)
	equal(t, "BIL-01/S45 a bill with nothing to look at", s.entries(t, owner), "")
	odd.Total = new(int64(1))
	odd.Cash = paid(odd.Total)
	s.send(t, 1, event(2), "2", body(odd))
	s.asBefore(t)
	equal(t, "BIL-01/S45 BIL-01/S215 every reason", s.entries(t, owner), "2 total_other 2:price_set")
	for range 2 {
		s.send(t, 1, event(1), "1", strings.Replace(fine, "1000", "7", 1))
		s.send(t, 1, event(1), "1", strings.Replace(fine, "{", `{"x":1,`, 1))
		s.send(t, 1, event(1), "1", strings.Replace(strings.Replace(fine, "{", `{"x":1,`, 1), "1000", "8", 1))
	}
	equal(t, "BIL-01/S45 other contents", s.entries(t, owner), "1 +other_content +other_fields +other_content, 2 total_other 2:price_set")
	s.send(t, 1, event(3), "3", "x")
	s.send(t, 2, event(3), "3", "y")
	s.send(t, 1, "none", "4", "x")
	s.send(t, 1, "none", "5", "x")
	const before = ", 1 +other_content +other_fields +other_content, 2 total_other 2:price_set"
	equal(t, "BIL-01/S45 no bill yet, and no event", s.entries(t, owner), "-1 +event_wrong, -1 +event_wrong, -1 +unreadable +unreadable"+before)
	s.send(t, 1, event(3), "6", strings.Replace(body(bill(3, soaps(1, 1000))), "{", `{"x":1,`, 1))
	id := s.rows(t, "select max(id)::text from sale.sale")
	equal(t, "BIL-01/S45 a bill at last, in the same place", s.entries(t, owner), "-1 +event_wrong, -1 +event_wrong, "+id+" unknown_fields +unreadable +unreadable"+before)
	other := viewer{Actor: branch, seesCosts: true}
	equal(t, "BIL-01/S50 another shop", s.entries(t, other), "")
	s.send(t, 1, event(9), "9", strings.Replace(body(odd), `"seller":1`, `"seller":2`, 1))
	mine := owner
	mine.onlyOwn = true
	equal(t, "BIL-01/S50 only their own bills", s.entries(t, mine), id+" unknown_fields +unreadable +unreadable"+before)
}

func TestWhatAnEntrySays(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 100, new("2099-12-31"), nil)
	b := off(bill(1, soaps(2, 1000), set(soaps(1, 1000), 900)), 290, 200, 90)
	b.Total, b.Seller = new(int64(5)), new(int64(2)) // of shop 2
	b.Cash = paid(b.Total)
	s.sendIn(t, 1, event(1), "A", "1", body(b))
	s.asBefore(t)
	kept := with(bill(2), func(b *Bill) { b.Total = new(int64(77)) })
	s.sendIn(t, 2, "none", "B", "4", body(kept))
	s.run(t, "alter table sale.sale disable trigger keep; update sale.sale set created_at = '2026-12-01Z', sold_at = '2026-11-30Z'; alter table sale.sale_sent disable trigger keep; update sale.sale_sent set created_at = '2026-12-02Z' where body is not null")
	all := s.page(t, owner, nil)
	if len(all.Entries) != 2 {
		t.Fatalf("BIL-01/S46 %s", body(all))
	}
	all.Entries[0].Reasons, all.Entries[1].Reasons = nil, nil
	equal(t, "BIL-01/S46 no reason of what is no bill", body(all.Entries[0].ReasonCounts), "[]")
	all.Entries[0].ReasonCounts, all.Entries[1].ReasonCounts = nil, nil
	for i := range all.Entries {
		if all.Entries[i].Ref == "" {
			t.Error("BIL-01/S46 nothing to close it by")
		}
		all.Entries[i].Ref = ""
	}
	utc := func(day int) string { return body(time.Date(2026, 11, 30+day, 0, 0, 0, 0, time.UTC).Local()) }
	inUTC := strings.NewReplacer(utc(0), `"2026-11-30T00:00:00Z"`, utc(1), `"2026-12-01T00:00:00Z"`, utc(2), `"2026-12-02T00:00:00Z"`)
	equal(t, "BIL-01/S46 a bill", inUTC.Replace(body(all.Entries[1])), `{"billId":1,"deviceId":1,"deviceName":"หน้าร้าน","kept":[],"lastClosing":null,"lineCount":2,"lines":[{"discountSatang":200,"line":1,"name":"Made-up","qty":2,"serverDiscountSatang":200,"serverTotalSatang":2000,"totalSatang":2000,"unitName":"ชิ้น"},{"discountSatang":90,"line":2,"name":"Made-up","qty":1,"serverDiscountSatang":90,"serverTotalSatang":900,"totalSatang":900,"unitName":"ชิ้น"}],`+
		`"no":"RX-2569-12-A-000001","reasonCounts":null,"reasons":null,"receivedAt":"2026-12-01T00:00:00Z","ref":"","sellerId":2,"sellerName":null,"series":"A","serverTotalSatang":2610,"since":"2026-12-01T00:00:00Z","soldAt":"2026-11-30T00:00:00Z","totalSatang":5}`)
	soldAt := body(all.Entries[0].SoldAt)
	equal(t, "BIL-01/S46 what is no bill", inUTC.Replace(strings.ReplaceAll(body(all.Entries[0]), soldAt, `"then"`)), `{"billId":null,"deviceId":2,"deviceName":"หลังร้าน","kept":[{"bytes":`+fmt.Sprint(len(body(kept)))+`,"deviceId":2,"deviceName":"หลังร้าน","isReadable":true,"no":"RX-2569-12-A-000002",`+
		`"receivedAt":"2026-12-02T00:00:00Z","sellerId":1,"sellerName":"สมมติ เจ้าของ","seq":4,"series":"B","soldAt":"then","totalSatang":77,"why":"event_wrong"}],"lastClosing":null,"lineCount":0,"lines":[],"no":"RX-2569-12-A-000002","reasonCounts":null,"reasons":null,"receivedAt":"2026-12-02T00:00:00Z","ref":"",`+
		`"sellerId":1,"sellerName":"สมมติ เจ้าของ","series":"B","serverTotalSatang":null,"since":"2026-12-02T00:00:00Z","soldAt":"then","totalSatang":77}`)

	s.record(t, till, 3, Bill{}) // it says nothing, and nobody noted how it was sent
	s.run(t, "truncate sale.sale_priced")
	e := s.page(t, owner, nil).Entries[0]
	equal(t, "BIL-01/S46 nobody knows", body([]any{e.No, e.SoldAt, e.SellerId, e.SellerName, e.Series, e.TotalSatang, e.ServerTotalSatang}), "[null,null,null,null,null,null,null]")
	old := s.page(t, owner, nil).Entries[2]
	equal(t, "BIL-01/S46 from before the server kept its amounts", body([]any{old.TotalSatang, old.ServerTotalSatang, old.Lines[0].ServerTotalSatang, old.Lines[0].ServerDiscountSatang}), "[5,null,null,null]")
}

func TestPagesOfTheQueue(t *testing.T) {
	s := setup(t)
	for i := range 2*onPage + 10 {
		s.send(t, int64(1+i%2), event(i+1), fmt.Sprint(i+1), "x")
	}
	refs := func(p saleapi.BillQueuePage) (all []string) {
		for _, e := range p.Entries {
			all = append(all, e.Since.String()+e.Ref)
		}
		return all
	}
	for i, what := range []string{"each at its own time", "all at the same time"} {
		first := s.page(t, owner, nil)
		if len(first.Entries) != onPage || first.Next == nil {
			t.Fatalf("BIL-01/S47 %s: %d entries", what, len(first.Entries))
		}
		rest := len(s.page(t, owner, s.page(t, owner, first.Next).Next).Entries)
		s.send(t, 1, event(900+i), "900", "x")                                 // a new one
		s.send(t, 1, event(1), "1", what)                                      // more for one of the last page
		s.send(t, 2, event(onPage-i), "50", body(bill(900+i, soaps(1, 1000)))) // one of a later page is a bill now
		second := s.page(t, owner, first.Next)
		last := s.page(t, owner, second.Next)
		all := slices.Concat(refs(first), refs(second), refs(last))
		slices.Sort(all)
		if n := len(slices.Compact(all)); len(second.Entries) != onPage || len(last.Entries) != rest || last.Next != nil || n != 2*onPage+rest {
			t.Errorf("BIL-01/S47 %s: %d and %d entries, %d in all, want %d in the last", what, len(second.Entries), len(last.Entries), n, rest)
		}
		s.run(t, "alter table sale.sale_sent disable trigger keep; update sale.sale_sent set created_at = '2026-12-01Z'; alter table sale.sale disable trigger keep; update sale.sale set created_at = '2026-12-01Z'")
	}
	for _, page := range []string{"", "1", "1.", "1.x", "x.1", "1.1.1", "-1.1", "99999999999999999.1", "1." + strings.Repeat("1", 37)} {
		if _, err := s.queue(t.Context(), owner, &page); err == nil {
			t.Errorf("BIL-01/S47 page %q", page)
		}
	}
}

func TestQueueWithWhatNobodyCanRead(t *testing.T) {
	s := setup(t)
	good := body(bill(1))
	secret := `"recipientName":"สมมติ ผู้รับ","buyerName":"สมมติ ผู้ซื้อ"`
	for i, one := range []struct{ body, want string }{
		{"", "unreadable 0 false null null"},
		{"\x00\xff{", "unreadable 3 false null null"},
		{`[1]`, "unreadable 3 false null null"},
		{`{"no":5,"total":1.5,"soldAt":"x","seller":"y"}`, "unreadable 46 true null null"},
		{`{"no":"RX\u0000-1","total":12,` + secret + `}`, "unreadable 135 true \"RX-1\" 12"},
		{strings.Replace(good, "{", `{"y":"`+strings.Repeat("z", mostBody-len(good)-7)+`",`, 1), ""}, // a bill
		{`{"no":"` + strings.Repeat("9", mostBody-9) + `"}`, "unreadable 262144 false null null"},
		{`{"no":"` + strings.Repeat("9", 2000) + `"}`, `unreadable 2009 true "` + strings.Repeat("9", longestNumber) + `" null`},
		{strings.Repeat("[", 60000), "unreadable 60000 false null null"},
	} {
		s.send(t, 1, event(i+1), fmt.Sprint(i+1), one.body)
		p := s.page(t, owner, nil)
		if len(p.Entries) != i+1 {
			t.Fatalf("BIL-01/S48 %d: %d entries", i, len(p.Entries))
		}
		if e := p.Entries[0]; one.want != "" {
			k := e.Kept[0]
			equal(t, "BIL-01/S48 "+one.body[:min(20, len(one.body))], fmt.Sprintf("%s %d %t %s %s", k.Why, k.Bytes, k.IsReadable, body(k.No), body(k.TotalSatang)), one.want)
		} else {
			equal(t, "BIL-01/S48 a bill with very much more", body(e.Reasons[len(e.Reasons)-1].Why), `"unknown_fields"`)
		}
		if text := body(p); strings.Contains(text, "สมมติ ผู้") || strings.Contains(text, "zzz") || len(text) > 1000*(i+1) {
			t.Errorf("BIL-01/S48 the answer has what was sent: %d bytes", len(text))
		}
	}
	bad := bill(20)
	bad.No = "RX\x00" // PostgreSQL has no such letter in a text, and the content has it
	s.send(t, 1, event(20), "20", body(bad))
	bad.Total = new(int64(3))
	s.send(t, 1, event(20), "20", body(bad))
	k := s.page(t, owner, nil).Entries[0].Kept[0]
	equal(t, "BIL-01/S48 another content with such a letter", fmt.Sprint(k.Why, " ", k.IsReadable, " ", body(k.No), body(k.TotalSatang)), `other_content true "RX"3`)
}

func TestQueueWithTimesAndNamesOfAnyKind(t *testing.T) {
	s := setup(t)
	for i, one := range []struct{ said, want string }{
		{"2026-12-01T09:00:00+24:00", `"2026-11-30T09:00:00Z"`},
		{"2026-12-01T09:00:00-24:00", `"2026-12-02T09:00:00Z"`},
		{"2026-12-01T09:00:00+23:60", `"2026-11-30T09:00:00Z"`},
		{"2000-01-01T00:00:00+24:00", `"1999-12-31T00:00:00Z"`},
		{"0000-01-01T00:00:00+07:00", "null"},
		{"9999-12-31T23:59:59-24:00", "null"},
		{"2026-12-01T09:00:00+99:00", "null"},
	} {
		b := bill(100 + i)
		b.SoldAt = one.said
		s.send(t, 1, "none", fmt.Sprint(i+1), body(b)) // no bill
		e := s.page(t, owner, nil).Entries[0]
		equal(t, "BIL-01/S48 "+one.said, body(e.SoldAt)+body(e.Kept[0].SoldAt), one.want+one.want)
		s.send(t, 1, event(100+i), fmt.Sprint(100+i), strings.Replace(body(b), "{", `{"x":1,`, 1)) // a bill
		if text := body(s.page(t, owner, nil)); !json.Valid([]byte(text)) {
			t.Errorf("BIL-01/S48 the page after a bill of %s cannot be written", one.said)
		}
	}
	s.send(t, 1, "none", "50", `{"no":"`+"\xff"+`","total":99999999999999999999,"seller":1e400,"soldAt":5}`)
	k := s.page(t, owner, nil).Entries[0].Kept[0]
	equal(t, "BIL-01/S48 numbers and letters", body([]any{k.IsReadable, k.No, k.TotalSatang, k.SellerId, k.SoldAt}), "[true,\"\ufffd\",null,null,null]")

	named := set(soaps(1, 1000), 900)
	named.Name, named.UnitName = strings.Repeat("ย", longest+1), strings.Repeat("ช", longest)
	s.send(t, 1, event(200), "200", body(wrong(200, named))) // or it would wait only for a lot, and not be here (BIL-01/S290)
	l := s.page(t, owner, nil).Entries[0].Lines[0]
	equal(t, "BIL-01/S48 a long name", l.Name+l.UnitName, strings.Repeat("ย", longest-1)+"…"+named.UnitName)
}

func TestQueueSaysNothingOfCosts(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 500, new("2099-12-31"), new(int64(500*500))) // 5 baht for each
	low := set(soaps(1, 1000), 400)
	low.Override, low.From, low.Normal, low.Total = nil, "retail", new(int64(400)), new(int64(400))
	s.run(t, "update catalog.product_price set price_satang = 400 where product_unit_id = 3")
	s.send(t, 1, event(1), "1", body(bill(1, low)))
	equal(t, "BIL-01/S231 a new one does not wait", s.entries(t, owner), "")
	s.asBefore(t)
	equal(t, "BIL-01/S49 who may see costs", s.entries(t, owner), "1 1:below_cost")
	helper := viewer{Actor: till}
	equal(t, "BIL-01/S49 who may not", body(s.page(t, helper, nil)), `{"entries":[],"total":0}`)

	two := bill(2, low, low)
	two.Total = new(int64(1))
	two.Cash = paid(two.Total)
	s.send(t, 1, event(2), "2", body(two)) // another reason too
	s.send(t, 1, event(3), "3", body(bill(3, low)))
	s.send(t, 1, event(3), "3", body(bill(4, low))) // another content, later
	for i := range onPage - 2 {
		s.send(t, 1, event(100+i), "", "x")
	}
	s.send(t, 1, event(5), "5", body(bill(5, low)))
	s.asBefore(t)
	if p := s.page(t, owner, nil); p.Next == nil || p.Entries[0].Lines[0].Line != 1 {
		t.Error("BIL-01/S49 there are more than a page, for who may see costs")
	}
	seen := body(s.page(t, helper, nil))
	s.run(t, "alter table sale.sale_check disable trigger keep; delete from sale.sale_check where why = 'below_cost'")
	equal(t, "BIL-01/S49 the same as if there were none", seen, body(s.page(t, helper, nil)))
	var p saleapi.BillQueuePage
	if err := json.Unmarshal([]byte(seen), &p); err != nil || len(p.Entries) != onPage || p.Next != nil || strings.Contains(seen, "below") {
		t.Errorf("BIL-01/S49 %d entries: %v", len(p.Entries), err)
	}
}

func TestManyLinesOfABill(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 10000, new("2099-12-31"), nil)
	size := func(lines int) int {
		b := bill(lines, make([]Line, lines)...)
		for i := range b.Lines {
			b.Lines[i] = soaps(1, 1000)
			if i > 0 { // the first has nothing to look at
				b.Lines[i] = set(soaps(1, 1000), 900)
				b.Lines[i].Total = nil // and there is another reason
			}
		}
		b.Total = new(int64(1))
		s.send(t, 1, event(lines), fmt.Sprint(lines), body(b))
		s.asBefore(t)
		e := s.page(t, owner, nil).Entries[0]
		ofLines, ofBill := 0, 0
		for _, r := range e.Reasons {
			if r.Line == nil {
				ofBill++
			} else if ofLines++; *r.Line > 101 {
				t.Errorf("BIL-01/S65 a reason of line %d", *r.Line)
			}
		}
		want := min(lines-1, 100)
		if len(e.Lines) != want || e.Lines[0].Line != 2 || int(e.Lines[want-1].Line) != want+1 || e.LineCount != int64(lines-1) || ofLines != 2*want || ofBill == 0 {
			t.Errorf("BIL-01/S65 of %d lines there are %d, said to be %d, with %d reasons and %d of the bill", lines, len(e.Lines), e.LineCount, ofLines, ofBill)
		}
		return len(body(e))
	}
	size(100)
	if some, many := size(102), size(400); many > some+10 {
		t.Errorf("BIL-01/S65 the answer grows from %d to %d bytes", some, many)
	}
}

// Whoever closes an entry closes all of it, so all of it has to be there to read, also of what is too large to list.
func TestEveryReasonOfALargeBill(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 1000, new("2099-12-31"), new(int64(500*1000))) // 5 baht for each
	b := bill(1, make([]Line, 150)...)
	for i := range b.Lines {
		b.Lines[i] = set(soaps(1, 1000), 900)
	}
	b.Lines[120], b.Lines[140].Product = set(soaps(1, 1000), 1), 99
	b.Total = new(int64(1))
	s.send(t, 1, event(1), "1", body(b))
	s.asBefore(t)
	counts := func(who viewer) (all string) {
		for _, c := range s.page(t, who, nil).Entries[0].ReasonCounts {
			if all += fmt.Sprint(c.Why, ":", c.Lines, " "); c.IsOfBill {
				all += "and the bill "
			}
		}
		return all
	}
	want := s.rows(t, "select string_agg(why || ':' || lines || ' ' || case when of_bill then 'and the bill ' else '' end, '' order by first) from (select why, count(distinct line_id) as lines, bool_or(line_id is null) as of_bill, min(id) as first from sale.sale_check group by why) c")
	equal(t, "BIL-01/S65 every kind of reason", strings.ReplaceAll(counts(owner)+"|", " |", ""), strings.TrimSpace(want))
	for _, one := range []string{"price_set:150", "below_cost:1 ", "product_unknown:1 ", "paid_other:0 and the bill"} {
		if !strings.Contains(want, one) {
			t.Errorf("BIL-01/S65 this bill proves nothing without %s: %s", one, want)
		}
	}
	lines := []int32{}
	e := s.page(t, owner, nil).Entries[0]
	for _, l := range e.Lines {
		lines = append(lines, l.Line)
	}
	if len(lines) != 100 || !slices.IsSorted(lines) || !slices.Contains(lines, 121) || !slices.Contains(lines, 141) || lines[0] != 1 {
		t.Errorf("BIL-01/S65 the reasons that few lines have come first: %v", lines)
	}
	noCosts := viewer{Actor: owner.Actor}
	with := body(s.page(t, noCosts, nil))
	s.run(t, "alter table sale.sale_check disable trigger keep; delete from sale.sale_check where why = 'below_cost'")
	equal(t, "BIL-01/S65 BIL-01/S49 no sign of a cost", with, body(s.page(t, noCosts, nil)))
}

func TestWhatIsNotTheSame(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 100, new("2099-12-31"), nil)
	fine := body(bill(1, soaps(1, 1000)))
	more := func(text string) string { return strings.Replace(text, "{", `{"more":1,`, 1) }
	other := strings.Replace(fine, "1000", "7", 1)
	s.send(t, 1, event(1), "1", fine)
	s.send(t, 1, event(1), "1", other)
	s.send(t, 2, event(1), "1", more(other)) // the first device has kept what a bill holds of it
	equal(t, "BIL-01/S66 another amount", s.entries(t, owner), "1 +other_content +other_content")
	s.send(t, 2, event(1), "1", more(fine))
	equal(t, "BIL-01/S66 the same amounts", s.entries(t, owner), "1 +other_fields +other_content +other_content")
	s.send(t, 1, event(1), "1", strings.Replace(more(fine), "1000", "8", 1))
	equal(t, "BIL-01/S66 both kept by one device are one", s.entries(t, owner), "1 +other_content +other_fields +other_content +other_content")
}

// An earlier version called it other_fields. What was closed under that name stays closed.
func TestClosedUnderTheEarlierName(t *testing.T) {
	s := withClosers(t)
	fine := body(bill(1, soaps(1, 1000)))
	other := strings.Replace(strings.Replace(fine, "{", `{"more":1,`, 1), "1000", "7", 1)
	s.send(t, 1, event(1), "1", fine)
	s.send(t, 1, event(1), "1", other)
	s.run(t, "alter table sale.sale_sent disable trigger keep; update sale.sale_sent set why = 'other_fields' where why = 'other_content'; alter table sale.sale_sent enable trigger keep")
	equal(t, "BIL-01/S66 before", s.closes(t, 3, s.ref(t, 3), why), "สมมติ สาม false")
	s.send(t, 1, event(1), "1", other)
	equal(t, "BIL-01/S66 the same again", s.entries(t, owner), "")
}

func TestTotalOfTheQueue(t *testing.T) {
	s := withClosers(t)
	total := func(who viewer) int {
		t.Helper()
		first := s.page(t, who, nil)
		n := len(first.Entries)
		for p := first; p.Next != nil; n += len(p.Entries) {
			if p = s.page(t, who, p.Next); p.Total != nil {
				t.Error("BIL-01/S339 only the first page says it")
			}
		}
		if *first.Total != int64(n) {
			t.Errorf("BIL-01/S339 %d says %d, and there are %d", who.Staff, *first.Total, n)
		}
		return n
	}
	own := viewer{Actor: db.Actor{Shop: 1, Staff: 5}, seesCosts: true, onlyOwn: true}
	all := func() string { return fmt.Sprint(total(of(3)), " ", total(of(4)), " ", total(own)) }
	equal(t, "BIL-01/S339 nothing", all(), "0 0 0")
	s.run(t, fmt.Sprintf(sales, 2*onPage+20))
	s.send(t, 1, event(1), "1", "x") // no bill, so of nobody
	s.run(t, `alter table sale.sale disable trigger keep; update sale.sale set seller_id = 5 where id > 60;
		alter table sale.sale_check disable trigger keep; update sale.sale_check set why = 'below_cost' where sale_id % 10 = 1; update sale.sale_check set why = 'short' where sale_id % 10 = 2;
		insert into sale.sale_check (shop_id, sale_id, why) select 1, id, why from sale.sale, unnest(array['short', 'below_cost']) why where id % 10 in (1, 3) on conflict do nothing`)
	// Of 120 bills 12 have only what the stock lacked, and 12 others that and a cost. Half are of 5.
	equal(t, "BIL-01/S339 all, without costs, and their own", all(), "109 97 54")
	s.closes(t, 3, s.ref(t, 3), why)
	equal(t, "BIL-01/S339 one less", all(), "108 96 54")
}
