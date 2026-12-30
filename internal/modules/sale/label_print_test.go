package sale

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// sample is the print of test/cases/printed-labels.json, of lines 1 and 2 of bill 1.
func sample(t *testing.T) string {
	t.Helper()
	text, err := os.ReadFile("../../../test/cases/printed-labels.json")
	var file struct{ Print json.RawMessage }
	var plain bytes.Buffer
	if err := errors.Join(err, json.Unmarshal(text, &file), json.Compact(&plain, file.Print)); err != nil {
		t.Fatal(err)
	}
	return plain.String()
}

// but is a text with something else in it, for each pair.
func but(t *testing.T, text string, pairs ...string) string {
	t.Helper()
	for pair := range slices.Chunk(pairs, 2) {
		if strings.Count(text, pair[0]) != 1 {
			t.Fatalf("%q is there %d times", pair[0], strings.Count(text, pair[0]))
		}
		text = strings.Replace(text, pair[0], pair[1], 1)
	}
	return text
}

// asPrint is that print as number n of a bill.
func asPrint(t *testing.T, text string, n, bill int) string {
	t.Helper()
	return but(t, text, `"`+event(501)+`"`, `"`+event(n)+`"`, `"billEventId":"`+event(1)+`"`, `"billEventId":"`+event(bill)+`"`)
}

func (s shop) prints(t *testing.T, who db.Actor, clock string, texts ...string) (out string) {
	t.Helper()
	if err := dbtest.Within(t, "the answers for printed labels", func(ctx context.Context) error {
		all, err := s.takeLabelPrints(ctx, who, clock, texts)
		out = strings.Trim(fmt.Sprint(all), "[]")
		return err
	}); err != nil {
		return err.Error()
	}
	return out
}

const (
	allPrints  = "select right(print_id::text, 3) || ':' || right(bill_event_id::text, 1) from sale.label_print order by id"
	allPersons = "select concat_ws(' ', name, years, months) from sale.label_print_person order by id"
	allLabels  = "select (select string_agg(to_jsonb(l)::text, ' ' order by l.id) from sale.label_printed l) || (select string_agg((to_jsonb(p) - 'id')::text, ' ' order by p.id) from sale.label_print p)"
	onlyChecks = "select coalesce(staff_id::text, '-') || ':' || array_to_string(checks, '+') from sale.label_print order by id desc limit 1"
)

// withBill has bill 1 with two lines.
func withBill(t *testing.T) shop {
	t.Helper()
	s := setup(t)
	s.receive(t, 1, 1, 100, new("2099-12-31"), nil)
	s.receive(t, 2, 2, 100, new("2099-12-31"), nil)
	s.send(t, 1, event(1), "1", body(bill(1, pieces(1, 1), pieces(2, 2))))
	return s
}

func TestPrintedLabels(t *testing.T) {
	s, one := withBill(t), sample(t)
	equal(t, "LBL-04/S1 LBL-04/S14", s.prints(t, till, "", one), "ok")
	equal(t, "LBL-04/S1 LBL-04/S14 the print, of the device and the shop that signed in", s.rows(t, "select concat_ws('|', shop_id, device_id, bill_event_id, extract(epoch from printed_at)::bigint, is_before_sale, staff_id, cardinality(checks), shop_name, shop_address, shop_phone, printed_day, pharmacist, has_person, created_at > now() - interval '1 hour') from sale.label_print"),
		"1|1|"+event(1)+"|1785553500|f|1|0|ร้านสมมติ|ที่อยู่สมมติ|02-000-0000|1 ส.ค. 2569|สมมติ เภสัชกร|t|t")
	equal(t, "LBL-04/S1 LBL-04/S14 each label", s.rows(t, "select (to_jsonb(l) - 'id' - 'print' - 'shop_id')::text from sale.label_printed l order by id"),
		`{"dose": "ขนาดสมมติ", "drug": "ยาสมมติ ก", "line": 1, "meal": "มื้อสมมติ", "copies": 2, "edited": ["warning"], "generic": "ตัวยาสมมติ", "warning": "คำเตือนสมมติ", "quantity": "1 เม็ด", "strength": "ความแรงสมมติ", "used_for": "ใช้สำหรับสมมติ", "frequency": "ความถี่สมมติ", "is_checked": false, "is_reprint": false, "label_code": "LBL-00000", "label_release": 3}, `+
			`{"dose": "เขียนเองสมมติ", "drug": "ยาสมมติ ข", "line": 2, "meal": null, "copies": 1, "edited": ["dose"], "generic": null, "warning": null, "quantity": null, "strength": null, "used_for": null, "frequency": null, "is_checked": null, "is_reprint": true, "label_code": null, "label_release": null}`)
	equal(t, "LBL-04/S11 LBL-04/S14 the person", s.rows(t, allPersons), "สมมติ ผู้รับยา 5 6")
	before := s.rows(t, allLabels)

	equal(t, "LBL-04/S2 again, and from another device", s.prints(t, till, "", one, one)+" "+s.prints(t, second, "", one), "ok ok ok")
	for what, pair := range map[string][2]string{"another text": {"ขนาดสมมติ", "ขนาดอื่นสมมติ"}, "another name": {"สมมติ ผู้รับยา", "สมมติ คนอื่น"}, "another age": {`"months":6`, `"months":7`}, "nobody": {`{"name":"สมมติ ผู้รับยา","years":5,"months":6}`, "null"},
		"another bill that is here": {`"` + event(1) + `"`, `"` + event(2) + `"`}} {
		s.send(t, 1, event(2), "2", body(bill(2, pieces(1, 1), pieces(1, 1))))
		equal(t, "LBL-04/S3 "+what, s.prints(t, till, "", but(t, one, pair[0], pair[1])), "other")
	}
	equal(t, "LBL-04/S2 LBL-04/S3 nothing changed", s.rows(t, allLabels)+s.rows(t, allPersons), before+"สมมติ ผู้รับยา 5 6")

	blank := asPrint(t, but(t, one, `"02-000-0000"`, `" "`, `{"name":"สมมติ ผู้รับยา","years":5,"months":6}`, `{"name":"","years":null,"months":null}`, `"ตัวยาสมมติ"`, `""`), 502, 1)
	equal(t, "LBL-04/S1 what was left blank", s.prints(t, till, "", blank), "ok")
	equal(t, "LBL-04/S1 is null, and nobody was entered", s.rows(t, "select concat_ws(' ', p.shop_phone is null, l.generic is null, p.has_person, (select count(*) from sale.label_print_person o where o.id = p.id)) from sale.label_print p join sale.label_printed l on l.print = p.id where p.print_id::text like '%502' and l.line = 1"), "t t f 0")

	answers, twin := make(chan string, 2), asPrint(t, one, 503, 1)
	for _, who := range []db.Actor{till, second} {
		go func() {
			all, err := s.takeLabelPrints(t.Context(), who, "", []string{twin})
			answers <- fmt.Sprint(all, err)
		}()
	}
	equal(t, "LBL-04/S2 both at once", <-answers+<-answers, "[ok] <nil>[ok] <nil>")
	equal(t, "LBL-04/S2 each is there once, with its labels", s.rows(t, "select right(p.print_id::text, 3) || ':' || count(*) from sale.label_print p join sale.label_printed l on l.print = p.id group by p.print_id order by p.print_id"), "501:2, 502:2, 503:2")
}

func TestPrintsOfAnyBill(t *testing.T) {
	s, one := withBill(t), sample(t)
	early := asPrint(t, one, 510, 3)
	equal(t, "LBL-04/S4 before its bill", s.prints(t, till, "", early), "no_bill")
	s.record(t, branch, 9, bill(1, pieces(1, 1), pieces(1, 1))) // shop 2, of another legal entity
	theirs := but(t, one, `"billEventId":"`+event(1)+`"`, `"billEventId":"09000000-0000-0000-0000-000000000000"`, `"staffId":1`, `"staffId":2`)
	equal(t, "LBL-04/S4 LBL-04/S13 of a bill of another shop", s.prints(t, till, "", theirs), "no_bill")
	equal(t, "LBL-04/S4 nothing is kept", s.rows(t, "select count(*)::text from sale.label_print"), "0")
	equal(t, "LBL-04/S13 that shop", s.prints(t, branch, "", theirs), "ok")
	equal(t, "LBL-04/S13 the same number of a print is another one here", s.prints(t, till, "", one), "ok")
	s.record(t, till, 9, bill(5, pieces(1, 1), pieces(1, 1)))
	equal(t, "LBL-04/S13 the same number of a bill too", s.prints(t, till, "", but(t, theirs, event(501), event(511))), "ok")
	equal(t, "LBL-04/S13 each in its shop", s.rows(t, "select concat_ws(' ', shop_id, device_id, right(print_id::text, 3), staff_id, nullif(array_to_string(checks, '+'), '')) from sale.label_print order by id"), "2 3 501 2, 1 1 501 1, 1 1 511 2 staff_not_here")
	for who, want := range map[db.Actor]string{till: "2 4 2", branch: "1 2 1"} {
		var seen string
		if err := dbtest.Read(t, s.db, who, func(ctx context.Context, r db.Reader) error {
			return r.QueryRow(ctx, "select concat_ws(' ', (select count(*) from sale.label_print), (select count(*) from sale.label_printed), (select count(*) from sale.label_print_person))").Scan(&seen)
		}); err != nil {
			t.Fatal(err)
		}
		equal(t, fmt.Sprintf("LBL-04/S13 shop %d sees only its own", who.Shop), seen, want)
	}

	s.send(t, 1, event(3), "3", body(bill(3, pieces(1, 1), pieces(2, 1))))
	equal(t, "LBL-04/S4 after its bill", s.prints(t, till, "", early), "ok")
	s.send(t, 1, event(4), "4", `{"no":`)
	equal(t, "LBL-04/S5 a bill that nobody could read", s.rows(t, "select count(*) || (select ' ' || count(*) from sale.sale where event_id::text like '%4') from sale.sale_sent where event_id::text like '%4'"), "1 0")
	equal(t, "LBL-04/S5 its print", s.prints(t, till, "", asPrint(t, one, 512, 4)), "ok")
	waits := bill(6, pieces(1, 1), pieces(2, 1))
	waits.Seller = new(int64(99))
	s.send(t, 1, event(6), "6", body(waits))
	equal(t, "LBL-04/S5 a bill that waits for people", s.rows(t, "select string_agg(c.why, ' ') from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id::text like '%6'"), "seller_not_here seller_unproven")
	line3 := but(t, one, `"line":2`, `"line":3`)
	equal(t, "LBL-04/S6 a line that the bill lacks", s.prints(t, till, "", asPrint(t, line3, 516, 6)), "refused")
	waits.Lines = append(waits.Lines, pieces(1, 1))
	s.send(t, 1, event(6), "6", body(waits))
	equal(t, "LBL-04/S5 a bill with two contents", s.prints(t, till, "", asPrint(t, line3, 516, 6), asPrint(t, one, 517, 6), asPrint(t, line3, 518, 1)), "ok ok refused")
	equal(t, "LBL-04/S5 and why", s.rows(t, "select concat_ws(' ', right(p.print_id::text, 3), array_to_string(p.checks, '+'), (select max(l.line) from sale.label_printed l where l.print = p.id)) from sale.label_print p where p.checks <> '{}' and p.shop_id = 1 and p.print_id::text like '%51_' and p.bill_event_id::text like '%6' order by p.id"), "516 bill_other 3, 517 bill_other 2")
	s.send(t, 1, event(7), "7", `{"no":`)
	s.send(t, 1, event(7), "7", body(bill(7, pieces(1, 1))))
	equal(t, "LBL-04/S5 also when nobody can read one of them", s.prints(t, till, "", asPrint(t, one, 519, 7)), "ok")
	id := func(n string) (id int64) {
		_, _ = fmt.Sscan(s.rows(t, "select id::text from sale.sale where shop_id = 1 and event_id::text like '%"+n+"'"), &id)
		return id
	}
	if got := s.gives(t, till, id("1"), 1, asks(1000, back(1, 1, 1, "sellable"))); !strings.HasPrefix(got, "RF-") {
		t.Fatal(got)
	}
	if got := s.gives(t, till, id("3"), 2, voids(asks(2000, back(1, 1, 1, "sellable"), back(2, 2, 1, "sellable")))); !strings.HasPrefix(got, "RF-") {
		t.Fatal(got)
	}
	equal(t, "LBL-04/S5 one that waits, one that came back and one that was cancelled", s.prints(t, till, "", asPrint(t, one, 513, 6), asPrint(t, one, 514, 1), asPrint(t, one, 515, 3)), "ok ok ok")
}

func TestWhatIsNoPrint(t *testing.T) {
	s, one := withBill(t), sample(t)
	first := one[strings.Index(one, `{"line":1`) : strings.Index(one, `{"line":2`)-1]
	many := func(n int) string { return but(t, one, first, strings.TrimSuffix(strings.Repeat(first+",", n), ",")) } // and line 2
	wrong := map[string]string{
		"no JSON": `{"printId":`, "null": `null`, "a list": `[]`, "nothing in it": `{}`, "no number": but(t, one, event(501), "x"), "no number of a bill": but(t, one, event(1), "x"),
		"it does not say before or after": but(t, one, `"isBeforeSale":false,`, ``), "it does not say how many": but(t, one, `"copies":2,`, ``), "no copy": but(t, one, `"copies":2`, `"copies":0`), "too many copies": but(t, one, `"copies":2`, `"copies":100`), "half of one": but(t, one, `"copies":2`, `"copies":1.5`),
		"a field that nobody knows": but(t, one, `"copies":2`, `"copies":2,"answers":"x"`), "no drug": but(t, one, "ยาสมมติ ก", " "), "a line that is none": but(t, one, `"line":1`, `"line":0`), "a line that the bill does not have": but(t, one, `"line":1`, `"line":3`),
		"edited what is no field": but(t, one, `["warning"]`, `["name"]`), "a source without a number": but(t, one, `"LBL-00000"`, `" "`), "half of a source": but(t, one, `"release":3`, `"release":null`), "a source without checked": but(t, one, `"isChecked":false`, `"isChecked":null`), "older than anybody": but(t, one, `"years":5`, `"years":151`), "a month too many": but(t, one, `"months":6`, `"months":12`),
		"no label": one[:strings.Index(one, `"labels"`)] + `"labels":[]}`, "31 labels": many(30), "a text too long": but(t, one, "ขนาดสมมติ", strings.Repeat("ก", longestText+1)), "too large": but(t, one, `"at"`, strings.Repeat(" ", longestPrint)+`"at"`),
	}
	var all map[string]any
	others := len(wrong)
	if err := json.Unmarshal([]byte(one), &all); err != nil {
		t.Fatal(err)
	}
	for in, fields := range map[string]map[string]any{"the print": all, "the person": all["person"].(map[string]any), "a label": all["labels"].([]any)[0].(map[string]any), "a label with blanks": all["labels"].([]any)[1].(map[string]any)} {
		for name, value := range maps.Clone(fields) {
			delete(fields, name)
			wrong[in+" without "+name] = body(all)
			fields[name] = value
		}
	}
	equal(t, "LBL-04/S6 with every field of each", fmt.Sprint(len(wrong)-others), "49")
	for what, text := range wrong {
		equal(t, "LBL-04/S6 "+what, s.prints(t, till, "", text), "refused")
	}
	equal(t, "LBL-04/S6 nothing is kept", s.rows(t, "select concat_ws(' ', (select count(*) from sale.label_print), (select count(*) from sale.label_printed))"), "0 0")
	equal(t, "LBL-04/S6 it keeps no other out", s.prints(t, till, "", "x", one, `{}`, asPrint(t, many(29), 520, 1)), "refused ok refused ok")
}

func TestClockAndStaffOfAPrint(t *testing.T) {
	s, one := withBill(t), sample(t)
	s.run(t, more+";"+crew)
	n := 520
	kept := func(scenario, clock, text, want string) {
		t.Helper()
		n++
		equal(t, scenario, s.prints(t, till, clock, asPrint(t, text, n, 1)), "ok")
		equal(t, scenario+", and why", s.rows(t, onlyChecks), want)
	}
	const at = "2026-08-01T10:05:00+07:00"
	in := func(d time.Duration) string { return time.Now().Add(d).UTC().Format(time.RFC3339) }
	kept("LBL-04/S7 the clock is right", in(0), one, "1:")
	kept("LBL-04/S7 a little ahead", in(4*time.Minute), but(t, one, at, in(4*time.Minute)), "1:")
	kept("LBL-04/S7 printed in the future", in(0), but(t, one, at, in(time.Hour)), "1:time_wrong")
	equal(t, "LBL-04/S7 with the time as it was said, and when it came", s.rows(t, "select concat_ws(' ', printed_at > now() + interval '50 minutes', created_at <= now()) from sale.label_print order by id desc limit 1"), "t t")
	kept("LBL-04/S7 no time", in(0), but(t, one, at, "สิบโมง"), "1:time_wrong")
	equal(t, "LBL-04/S7 is not known", s.rows(t, "select coalesce(printed_at::text, '-') from sale.label_print order by id desc limit 1"), "-")
	for _, year := range []string{"1970", "1999", "2400", "2569"} { // the last one of the calendar on paper
		kept("LBL-04/S7 the year "+year, in(0), but(t, one, `"2026-08`, `"`+year+"-08"), "1:time_wrong")
		equal(t, "LBL-04/S7 is not known either", s.rows(t, "select coalesce(printed_at::text, '-') from sale.label_print order by id desc limit 1"), "-")
	}
	kept("LBL-04/S7 the clock is behind as it sends", in(-time.Hour), one, "1:clock_other")
	kept("LBL-04/S7 ahead", in(time.Hour), one, "1:clock_other")
	kept("LBL-04/S7 no clock can be read", "x", one, "1:clock_other")
	kept("LBL-04/S7 it does not say", "", one, "1:")

	by := func(who string) string { return but(t, one, `"staffId":1`, `"staffId":`+who) }
	kept("LBL-04/S8 a pharmacist", "", by("11"), "11:")
	kept("LBL-04/S8 it does not say who", "", by("null"), "-:staff_unknown")
	kept("LBL-04/S8 no such number", "", by("99"), "99:staff_not_here")
	kept("LBL-04/S8 of another shop", "", by("8"), "8:staff_not_here")
	kept("LBL-04/S8 closed", "", by("6"), "6:staff_closed")
	kept("LBL-04/S8 who may not sell", "", by("9"), "9:staff_no_right")
	s.run(t, "insert into org.staff_permission (shop_id, staff_id, permission, allowed, updated_at) values (1, 11, 'sell', false, '2026-01-01Z'), (1, 14, 'sell', false, '2026-01-01Z'), (1, 7, 'sell', true, '2026-01-01Z'), (1, 15, 'manage-cash', false, '2026-01-01Z')")
	kept("LBL-04/S8 a pharmacist who may not sell, but move cash", "", by("11"), "11:staff_no_right")
	kept("LBL-04/S8 such an owner", "", by("14"), "14:staff_no_right")
	kept("LBL-04/S8 an accountant who may sell", "", by("7"), "7:")
	kept("LBL-04/S8 who may sell, but not move cash", "", by("15"), "15:")
	kept("LBL-04/S7 LBL-04/S8 both", "x", by("99"), "99:staff_not_here+clock_other")

	cart := but(t, one, `"isBeforeSale":false`, `"isBeforeSale":true`)
	kept("LBL-04/S9 from the cart, long before the bill", in(0), cart, "1:")
	equal(t, "LBL-04/S9 it says so", s.rows(t, "select concat_ws(' ', p.is_before_sale, p.printed_at < s.sold_at) from sale.label_print p join sale.sale s on s.event_id = p.bill_event_id order by p.id desc limit 1"), "t t")
	kept("LBL-04/S9 a line that was taken out", in(0), but(t, cart, `"line":1`, `"line":null`), "1:")
	equal(t, "LBL-04/S9 has none", s.rows(t, "select string_agg(coalesce(line::text, '-'), ' ' order by id) from sale.label_printed where print = (select max(id) from sale.label_print)"), "- 2")
	equal(t, "LBL-04/S9 after the sale it has to say one", s.prints(t, till, "", but(t, one, `"line":1`, `"line":null`)), "refused")
}

func TestStaffOfAPrintAfterARestore(t *testing.T) {
	s, with := twice(t, func(shop) {})
	s.send(t, 1, event(1), "1", body(bill(1, pieces(1, 1), pieces(1, 1))))
	from := func(staff int) string {
		return but(t, sample(t), `"staffId":1`, fmt.Sprintf(`"staffId":%d`, staff), `"epoch":null,"setAt":null`, fmt.Sprintf(`"epoch":%q,"setAt":%q`, with.Epoch, with.SetAt), event(501), event(530+staff))
	}
	equal(t, "LBL-04/S8 after a restore", s.prints(t, till, "", from(1), from(3)), "ok ok")
	equal(t, "LBL-04/S8 the number of somebody else is not kept", s.rows(t, "select coalesce(staff_id::text, '-') || ':' || array_to_string(checks, '+') from sale.label_print order by id"), "1:, -:staff_not_here")
}

func TestPrintedLabelsStay(t *testing.T) {
	s, one := withBill(t), sample(t)
	equal(t, "LBL-04/S10", s.prints(t, till, "", one), "ok")
	before := s.rows(t, allLabels)
	const print = "insert into sale.label_print_person (shop_id, id, name) values (1, 1, 'x')"
	refused := []string{print, "insert into sale.label_printed (shop_id, print, line, copies, is_reprint, drug, edited) values (1, 1, 1, 1, false, 'x', '{}')"}
	for _, table := range []string{"label_print", "label_printed", "label_print_person"} {
		refused = append(refused, "update sale."+table+" set shop_id = shop_id")
		if table != "label_print_person" {
			refused = append(refused, "delete from sale."+table)
		}
	}
	stay := func(scenario string) {
		t.Helper()
		for _, sql := range refused {
			if err := dbtest.Exec(t, s.pool, sql); db.Violated(err) != "label_print_stays" {
				t.Errorf("%s %s: %v", scenario, sql, err)
			}
		}
	}
	stay("LBL-04/S10")

	const remove = "select set_config('pf.shop_id', '1', true), set_config('pf.staff_id', '1', true)%s; delete from sale.label_print_person"
	if err := dbtest.Exec(t, s.pool, fmt.Sprintf(remove, "")); err == nil || !strings.Contains(err.Error(), "say what is done") {
		t.Errorf("LBL-04/S11 a name is removed without a word: %v", err)
	}
	s.run(t, fmt.Sprintf(remove, ", set_config('pf.action', 'made.up', true)"))
	equal(t, "LBL-04/S11 the trace", s.rows(t, "select concat_ws(' ', action, change, entity, entity_id, before::text, after::text) from platform.audit_log where action = 'made.up'"), "made.up delete sale.label_print_person 1")
	refused = []string{print}
	stay("LBL-04/S11 a name comes back:")
	equal(t, "LBL-04/S11 sent again", s.prints(t, till, "", one, but(t, one, "สมมติ ผู้รับยา", "สมมติ คนอื่น"), but(t, one, "ขนาดสมมติ", "x")), "ok ok other")
	equal(t, "LBL-04/S11 no name, all of the labels, and that there was one", s.rows(t, allPersons)+s.rows(t, allLabels)+s.rows(t, "select has_person::text from sale.label_print"), before+"true")
}

func TestNoNameWithABill(t *testing.T) {
	s, one := withBill(t), sample(t)
	const name = "สมมติ ผู้รับยา"
	equal(t, "LBL-04/S12", s.prints(t, till, "", one), "ok")
	page, err := s.billsAt(t, manager, time.Now(), saleapi.ListBillsParams{})
	if err != nil || len(page.Bills) != 1 {
		t.Fatal(page, err)
	}
	if all := body(page) + body(s.details(t, manager, 1)); strings.Contains(all, "ผู้รับยา") || strings.Contains(all, "ขนาดสมมติ") {
		t.Errorf("LBL-04/S12 with the bill: %s", all)
	}
	for _, asked := range []saleapi.ListBillsParams{{No: new(name)}, {Product: new(name)}, {Barcode: new(name)}, {Product: new("ยาสมมติ ก")}} {
		equal(t, "LBL-04/S12 found by what is on a label", s.found(t, manager, time.Now(), asked), "")
	}
	equal(t, "LBL-04/S12 the trace", s.rows(t, "select count(*)::text from platform.audit_log a where a::text like '%สมมติ%'"), "0")

	// Whatever fails, nothing of the print stays, and the one beside it is kept.
	s.run(t, "create function public.fail() returns trigger language plpgsql as $$ begin if new.name = 'สมมติ ล้ม' then raise exception '%', new.name; end if; return new; end $$; create trigger fail before insert on sale.label_print_person for each row execute function public.fail()")
	fails := asPrint(t, but(t, one, name, "สมมติ ล้ม"), 540, 1)
	equal(t, "LBL-04/S12 one that fails", s.prints(t, till, "", fails, asPrint(t, one, 541, 1)), "failed ok")
	equal(t, "LBL-04/S12 nothing of it is there", s.rows(t, allPrints), "501:1, 541:1")
	s.run(t, "drop trigger fail on sale.label_print_person")
	equal(t, "LBL-04/S12 sent again", s.prints(t, till, "", fails), "ok")
}
