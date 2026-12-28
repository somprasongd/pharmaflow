package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

func event(n int) string { return fmt.Sprintf("00000000-0000-4000-8000-%012d", n) }

func body(b any) string {
	text, _ := json.Marshal(b) // of numbers and texts, which cannot fail
	return string(text)
}

// send gives the whole answer as JSON, or the code of the refusal.
func (s shop) send(t *testing.T, device int64, event, seq, body string) string {
	t.Helper()
	return s.sendIn(t, device, event, map[int64]string{1: "A", 2: "B"}[device], seq, body)
}

// sendIn says of which series the bill is.
func (s shop) sendIn(t *testing.T, device int64, event, series, seq, body string) string {
	t.Helper()
	return s.sendWith(t, SoldWith{}, device, event, series, seq, body)
}

// sendWith says what the bill was sold with too.
func (s shop) sendWith(t *testing.T, with SoldWith, device int64, event, series, seq, body string) (out string) {
	t.Helper()
	err := dbtest.Within(t, "the answer for a bill", func(ctx context.Context) error {
		answer, err := s.Send(ctx, db.Actor{Shop: 1, Device: device}, event, series, seq, with, "", []byte(body))
		text, _ := json.Marshal(answer)
		out = string(text)
		return err
	})
	if p, ok := errors.AsType[*problem.Problem](err); ok {
		return p.Code
	} else if err != nil {
		return err.Error()
	}
	return out
}

const keptAnswer = `{"result":"kept","billId":null,"checks":1}`

// sent is what the server holds of what came: why, and all of it.
const sent = "select concat_ws(' ', device_id, coalesce(device_seq::text, '-'), why, octet_length(body)) from sale.sale_sent order by id"

func TestSendBill(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 1, 100, new("2099-12-31"), new(int64(500)))
	text, err := os.ReadFile("../../../test/cases/sent-bill.json")
	var file struct{ Bill json.RawMessage }
	if err := errors.Join(err, json.Unmarshal(text, &file)); err != nil {
		t.Fatal(err)
	}
	if err := dbtest.Exec(t, s.pool, `update org.shop set name = 'ร้านสมมติ', address_short = 'ที่อยู่สมมติ' where id = 1; update org.legal_entity set name = 'บริษัทสมมติ', vat_registered = true, vat_rate = 700 where id = 1;
		update catalog.product set kind = 'drug', legal_class = 'general' where id = 1;
		insert into org.shop_option (shop_id, key, enabled, reason, switched_at, switched_by, updated_by) values (1, 'drug_bill_discount', true, 'เหตุสมมติ', '2026-02-01Z', 1, 1)`); err != nil {
		t.Fatal(err)
	}
	whole := regexp.MustCompile(`"rulesVersion": \d+`).ReplaceAllString(string(file.Bill), fmt.Sprintf(`"rulesVersion": %d`, rulesVersion)) // the file has an older one
	whole = regexp.MustCompile(`"soldAt": "[^"]*"`).ReplaceAllString(whole, `"soldAt": "`+time.Now().Format(time.RFC3339)+`"`)              // or some day it was sold too long ago
	first := s.send(t, 1, event(1), "1", whole)
	equal(t, "BIL-01/S14 BIL-01/S26", first, `{"result":"recorded","billId":1,"checks":2}`) // of the drug: two of gates.go
	equal(t, "BIL-01/S14 of the device, and nobody is named who sent it", s.rows(t, "select concat_ws(' ', shop_id, device_id, seller_id, coalesce(created_by::text, '-')) from sale.sale"), "1 1 1 -")
	wrongClock := bill(2, pieces(1, 1))
	wrongClock.SoldAt = "1999-01-01T00:00:00+07:00"
	equal(t, "BIL-01/S14 a clock that is wrong", s.send(t, 1, event(2), "2", body(wrongClock)), `{"result":"recorded","billId":2,"checks":1}`)

	equal(t, "BIL-01/S15 again", s.send(t, 1, event(1), "1", whole), `{"result":"same","billId":1,"checks":2}`)
	equal(t, "BIL-01/S15 again, with its checks", s.send(t, 1, event(2), "2", body(wrongClock)), `{"result":"same","billId":2,"checks":1}`)
	other := strings.Replace(whole, `"total": 1900`, `"total": 1`, 1)
	equal(t, "BIL-01/S15 another content", s.send(t, 1, event(1), "1", other), `{"result":"other","billId":1,"checks":1}`)
	equal(t, "BIL-01/S15 kept", s.rows(t, "select concat_ws(' ', sale_id, content ->> 'total') from sale.sale_other"), "1 1")
	equal(t, "BIL-01/S15 once", s.rows(t, sent), "1 1, 1 2")

	more := strings.Replace(whole, `"no": "RX-2569-12-A-000001"`, `"no": "RX-2569-12-A-000003", "coupon": {"code": "x"}`, 1)
	equal(t, "BIL-01/S18", s.send(t, 1, event(3), "3", more), `{"result":"recorded","billId":6,"checks":3}`) // each one that was there took a number
	equal(t, "BIL-01/S18 again", s.send(t, 1, event(3), "3", more), `{"result":"same","billId":6,"checks":3}`)
	equal(t, "BIL-01/S18 the reason and all of it", s.rows(t, "select c.why || ' ' || convert_from(t.body, 'UTF8') from sale.sale_check c, sale.sale_sent t where c.sale_id = 6 and t.why = c.why"), "unknown_fields "+strings.ReplaceAll(more, "\n", ", "))
	deep := strings.Replace(whole, `"lot": 1,`, `"lot": 1, "shelf": 2,`, 1)
	equal(t, "BIL-01/S18 in a lot of a line", s.send(t, 1, event(4), "4", deep), `{"result":"recorded","billId":8,"checks":4}`) // and its number is used
}

// What only differs in a field that this program does not know is another content too.
func TestOtherFields(t *testing.T) {
	s := setup(t)
	plain := body(bill(1))
	with := func(coupon int) string { return strings.Replace(plain, "{", fmt.Sprintf(`{"coupon":%d,`, coupon), 1) }
	sends := func(what string, device int64, n int, text, result string) {
		t.Helper()
		if got := s.send(t, device, event(n), fmt.Sprint(n), text); !strings.HasPrefix(got, `{"result":"`+result+`"`) {
			t.Errorf("BIL-01/S15 %s: %s", what, got)
		}
	}
	for i, one := range [][4]string{
		{"only in the second", plain, with(1), "other_fields " + with(1)},
		{"only in the first", with(1), plain, "unknown_fields " + with(1) + ", other_fields " + plain},
		{"in both", with(1), with(2), "unknown_fields " + with(1) + ", other_fields " + with(2)},
	} {
		what, first, second, n := one[0], one[1], one[2], i+1
		sends(what, 1, n, first, "recorded")
		for range 2 {
			sends(what, 1, n, first, "same")
			sends(what+", another device", 2, n, first, "same")
			sends(what+", other spaces", 1, n, strings.ReplaceAll(first, ",", ", "), "same")
			sends(what, 1, n, second, "other")
		}
		equal(t, "BIL-01/S15 all of each, once, "+what, s.rows(t, "select concat_ws(' ', why, convert_from(body, 'UTF8')) from sale.sale_sent where event_id = '"+event(n)+"' and body is not null order by id"), one[3])
	}
	for i := range mostKept - 3 {
		sends("until it is too much", 1, 1, with(10+i), "other")
	}
	equal(t, "BIL-01/S15 BIL-01/S17 one too many", s.send(t, 1, event(1), "1", with(9)), "bill_not_kept")
	sends("BIL-01/S17 one that is there already", 1, 1, with(10), "other")
}

func TestManyLinesTakeLittleMemory(t *testing.T) {
	many := []byte(`{"lines":[` + strings.Repeat("{},", mostBody/3-10) + `{}]}`)
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	_, why := understand(many)
	runtime.ReadMemStats(&after)
	if used := (after.TotalAlloc - before.TotalAlloc) >> 20; why != TooMuch || used > 32 {
		t.Errorf("BIL-01/S16 %s after %d MB", why, used)
	}
}

func TestSendAtOnce(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 1, 9, new("2099-12-31"), nil)
	answers, text := make(chan string, 2), body(bill(1, pieces(1, 1)))
	if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
		if err := stock.Lock(ctx, tx, []int64{1}); err != nil {
			return err
		}
		for range 2 {
			go func() { answers <- s.send(t, 1, event(1), "1", text) }()
		}
		for range 1000 {
			if s.rows(t, "select count(*)::text from pg_locks where locktype in ('advisory', 'transactionid') and not granted and database is not distinct from (select oid from pg_database where datname = current_database())") == "2" {
				return nil
			}
			time.Sleep(10 * time.Millisecond)
		}
		return errors.New("the two do not wait")
	}); err != nil {
		t.Fatal("BIL-01/S15 ", err)
	}
	both := []string{soon.From(t, "one", answers), soon.From(t, "the other", answers)}
	slices.Sort(both)
	equal(t, "BIL-01/S15 at once", strings.Join(both, " "), `{"result":"recorded","billId":1,"checks":0} {"result":"same","billId":1,"checks":0}`)
	equal(t, "BIL-01/S15 one bill", s.rows(t, count)+"|"+s.rows(t, sent), "1 1 1 1 0 0 2 0|1 1")
}

func TestWhatCannotBeRead(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 1, 9, new("2099-12-31"), nil)
	good := body(bill(1, pieces(1, 1, 1, 1)))
	change := func(from, to string) string {
		if !strings.Contains(good, from) {
			t.Fatalf("%s is not in %s", from, good)
		}
		return strings.Replace(good, from, to, 1)
	}
	many := bill(1)
	for range 501 {
		many.Lines = append(many.Lines, pieces(1, 1, 1, 1))
	}
	want := []string{}
	for i, one := range []struct{ what, event, body, why string }{
		{"nothing", "", "", "unreadable"},
		{"no JSON", "", `{"no": "RX`, "unreadable"},
		{"more after it", "", good + "{}", "unreadable"},
		{"not UTF-8", "", change("Made-up", "Made\xffup"), "unreadable"},
		{"null", "", "null", "unreadable"},
		{"a list", "", "[]", "unreadable"},
		{"no quantity", "", change(`"factor":1,"qty":1,`, `"factor":1,`), "unreadable"},
		{"a quantity that is null", "", change(`"factor":1,"qty":1,`, `"factor":1,"qty":null,`), "unreadable"},
		{"no factor", "", change(`"factor":1,`, ""), "unreadable"},
		{"no product", "", change(`"product":1,`, ""), "unreadable"},
		{"no unit", "", change(`"unit":1,`, ""), "unreadable"},
		{"no version of the rules", "", change(fmt.Sprintf(`"rulesVersion":%d,`, rulesVersion), ""), "unreadable"},
		{"no quantity of a lot", "", change(`"lot":1,"qty":1`, `"lot":1`), "unreadable"},
		{"no name of a line", "", change(`"name":"Made-up",`, ""), "unreadable"},
		{"half a satang", "", change(`"total":1000`, `"total":1000.5`), "unreadable"},
		{"too much for a quantity", "", change(`"factor":1,"qty":1,`, `"factor":1,"qty":2147483648,`), "unreadable"},
		{"too many lines and lots", "", body(many), "too_much"},
		{"a text that is too long", "", change("Made-up", strings.Repeat("ก", 1001)), "too_much"},
		{"no event", "none", good, "event_wrong"},
	} {
		if one.event == "" {
			one.event = event(i + 1)
		}
		for range 2 {
			equal(t, "BIL-01/S16 "+one.what, s.send(t, 1, one.event, fmt.Sprint(i+1), one.body), keptAnswer)
		}
		want = append(want, fmt.Sprintf("1 %d %s %d", i+1, one.why, len(one.body)))
	}
	equal(t, "BIL-01/S16 all of it, once", s.rows(t, sent), strings.Join(want, ", "))
	equal(t, "OFF-01/S105 the same of another series is kept too", s.sendIn(t, 1, event(1), "A2", "1", "")+s.rows(t, "select string_agg(series, ' ' order by id) from sale.sale_sent where device_seq = 1"), keptAnswer+"A A2")
	equal(t, "BIL-01/S16 no bill", s.rows(t, "select count(*)::text from sale.sale"), "0")
	equal(t, "BIL-01/S16 repaired, the same event is a bill", s.send(t, 1, event(1), "1", good), `{"result":"recorded","billId":1,"checks":0}`)
	for _, sql := range []string{"update sale.sale_sent set why = 'x' where id = 1", "delete from sale.sale_sent"} {
		if err := dbtest.Exec(t, s.pool, sql); db.Violated(err) != "sale_stays" {
			t.Errorf("BIL-01/S16 %s: %v", sql, err)
		}
	}
	if err := dbtest.Read(t, s.db, branch, func(ctx context.Context, r db.Reader) error {
		var n int
		err := r.QueryRow(ctx, "select count(*) from sale.sale_sent").Scan(&n)
		equal(t, "BIL-01/S16 another shop sees nothing", fmt.Sprint(n), "0")
		return err
	}); err != nil {
		t.Error("BIL-01/S16 ", err)
	}
}

func TestTooMuchToKeep(t *testing.T) {
	s := setup(t)
	good := body(bill(1, pieces(1, 1)))
	equal(t, "BIL-01/S17 too large", s.send(t, 1, event(1), "1", good+strings.Repeat(" ", mostBody)), "bill_not_kept")
	s.send(t, 1, event(1), "1", good)
	s.send(t, 1, event(1), "1", strings.Replace(good, "1000", "1", 1)) // what does not match is one of the hundred
	for i := range mostKept - 1 {
		if got := s.send(t, 1, event(2), "2", fmt.Sprint("x", i)); got != keptAnswer {
			t.Fatalf("BIL-01/S17 %d: %s", i, got)
		}
	}
	held := s.rows(t, count) + s.rows(t, sent)
	equal(t, "BIL-01/S17 one more", s.send(t, 1, event(3), "3", "y"), "bill_not_kept")
	equal(t, "BIL-01/S17 one more that does not match", s.send(t, 1, event(1), "1", strings.Replace(good, "1000", "2", 1)), "bill_not_kept")
	equal(t, "BIL-01/S17 nothing of it is there", s.rows(t, count)+s.rows(t, sent), held)
	equal(t, "BIL-01/S17 one that is there already", s.send(t, 1, event(2), "2", "x0"), keptAnswer)
	equal(t, "BIL-01/S17 another device", s.send(t, 2, event(4), "1", "y"), keptAnswer)
	equal(t, "BIL-01/S17 a bill that can be read, with more than is known", s.send(t, 1, event(5), "4", strings.Replace(body(bill(2, pieces(1, 1))), "{", `{"x":1,`, 1)), `{"result":"recorded","billId":4,"checks":2}`) // short too
}

func TestSendWhenSomethingFails(t *testing.T) {
	s := setup(t)
	text := body(bill(1))
	fail := func(code string) {
		if err := dbtest.Exec(t, s.pool, `create or replace function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up' using errcode = '`+code+`'; end $$;
			create or replace trigger fail before insert on sale.sale_payment for each row execute function public.fail()`); err != nil {
			t.Fatal(err)
		}
	}
	fail("53100") // the disk is full
	if got := s.send(t, 1, event(1), "1", text); !strings.HasPrefix(got, "db: not available") {
		t.Errorf("BIL-01/S19 %s", got)
	}
	equal(t, "BIL-01/S19 nothing is written", s.rows(t, sent), "")
	text = strings.Replace(text, "{", `{"coupon":1,`, 1)
	fail("XX000")
	equal(t, "BIL-01/S19 our own mistake", s.send(t, 1, event(1), "1", text), keptAnswer)
	equal(t, "BIL-01/S19 all of it is there", s.rows(t, sent), fmt.Sprintf("1 1 failed %d", len(text)))
	if err := dbtest.Exec(t, s.pool, "drop trigger fail on sale.sale_payment"); err != nil {
		t.Fatal(err)
	}
	equal(t, "BIL-01/S19 sent again when it works", s.send(t, 1, event(1), "1", text), `{"result":"recorded","billId":3,"checks":2}`)
	equal(t, "BIL-01/S15 BIL-01/S19 and once more", s.send(t, 1, event(1), "1", text), `{"result":"same","billId":3,"checks":2}`)
}

func TestNumberInOrder(t *testing.T) {
	s := setup(t)
	send := func(n int, seq string) string { return s.send(t, 1, event(n), seq, body(bill(n))) }
	send(1, "2")
	s.send(t, 1, event(2), "3", "x")
	for i, one := range [][2]string{{"4", "1"}, {"2", "2"}, {"3", "2"}, {"", "2"}, {"0", "2"}, {"-1", "2"}, {"x", "2"}, {"1.0", "2"}, {"9007199254740992", "2"}, {"9007199254740991", "1"}} { // one check: no lines
		equal(t, "BIL-01/S20 "+one[0], send(3+i, one[0]), fmt.Sprintf(`{"result":"recorded","billId":%d,"checks":%s}`, 2+i, one[1]))
	}
	equal(t, "BIL-01/S20 the reasons", s.rows(t, "select concat_ws(' ', sale_id, why) from sale.sale_check where why like 'seq%' order by id"), "3 seq_used, 4 seq_used, 5 seq_wrong, 6 seq_wrong, 7 seq_wrong, 8 seq_wrong, 9 seq_wrong, 10 seq_wrong")
	equal(t, "BIL-01/S20 what is known of each", s.rows(t, "select coalesce(device_seq::text, '-') from sale.sale_sent order by id"), "2, 3, 4, 2, 3, -, -, -, -, -, -, 9007199254740991")
	equal(t, "BIL-01/S20 the same number from another device", s.send(t, 2, event(20), "2", strings.Replace(body(bill(1)), "-A-", "-B-", 1)), `{"result":"recorded","billId":12,"checks":1}`)
}
