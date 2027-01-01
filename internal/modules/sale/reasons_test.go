package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// Every reason here is made up, and so is the code.
const (
	typedReason = "เหตุผลสมมติ"
	allReasons  = "select concat_ws('|', right(bill_event_id::text, 2), right(pin_event_id::text, 2), array_to_string(gates, '+'), coalesce(staff_id::text, '-'), code, words, case when is_late then 'late' end) from sale.sale_reason order by id"
	// notApart counts where a text stands that may only be in sale.sale_reason.
	notApart = `select concat_ws(' ', (select count(*) from sale.sale s where s::text like '%%%[1]s%%'), (select count(*) from sale.sale_other o where o::text like '%%%[1]s%%'),
		(select count(*) from sale.sale_sent t where convert_from(t.body, 'UTF8') like '%%%[1]s%%'), (select count(*) from platform.audit_log a where a::text like '%%%[1]s%%'))`
)

// reasoned is b with what somebody said in it, and with an approval of staff 4 for gates 6 and 7 for each of the PINs.
func reasoned(b Bill, reasons string, pins ...int) string {
	for _, pin := range pins {
		b.Approvals = append(b.Approvals, Approval{Event: pinEvent(pin), Staff: new(int64(4)), Gates: gatesWithReason, Content: ""})
	}
	return strings.Replace(body(b), "{", `{"reasons":`+reasons+",", 1)
}

func because(pin int, gates, code, text string) string {
	return fmt.Sprintf(`{"event":"%s","gates":%s,"code":%s,"text":%s}`, pinEvent(pin), gates, code, text)
}

func (s shop) reasonsOfBill(t *testing.T, who viewer, bill int64) (out saleapi.GateReasons, err error) {
	t.Helper()
	err = dbtest.Within(t, "the reasons", func(ctx context.Context) (err error) {
		out, err = s.reasonsOf(ctx, who, bill)
		return err
	})
	return out, err
}

// idOf is the number of the bill with event n. One that was not recorded, or was there, took a number too.
func (s shop) idOf(t *testing.T, n int) (id int64) {
	t.Helper()
	if err := s.pool.QueryRow(t.Context(), "select id from sale.sale where event_id = $1", event(n)).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestReasonsComeWithTheBill(t *testing.T) {
	s := setup(t)
	typed, ready := because(21, "[6,7]", "null", `"`+typedReason+`"`), because(22, "[7]", `"made_up"`, "null")
	plain := strings.Replace(reasoned(bill(1, pieces(1, 1)), "[]", 21, 22), `"reasons":[],`, "", 1)
	said := strings.Replace(plain, "{", `{"reasons":[`+typed+","+ready+"],", 1)
	first := s.send(t, 1, event(1), "1", said)
	const both = "01|21|6+7|4|เหตุผลสมมติ, 01|22|7|4|made_up"
	equal(t, "BIL-01/S264 apart from the bill", s.rows(t, allReasons), both)
	for _, text := range []string{typedReason, "made_up", "reasons"} {
		equal(t, "BIL-01/S264 nowhere else: "+text, s.rows(t, fmt.Sprintf(notApart, text)), "0 0 0 0")
	}
	equal(t, "BIL-01/S265 sent again, with them and without", s.send(t, 1, event(1), "1", said)+s.send(t, 1, event(1), "1", plain), strings.Repeat(strings.Replace(first, "recorded", "same", 1), 2))
	equal(t, "BIL-01/S265 once", s.rows(t, allReasons), both)
	s.send(t, 1, event(2), "2", strings.Replace(reasoned(bill(2, pieces(1, 1)), "[]", 31, 32), `"reasons":[],`, "", 1))
	checks := func(n int) string {
		return s.rows(t, fmt.Sprintf("select coalesce(string_agg(why, ' ' order by why), 'none') from sale.sale_check where sale_id = %d", s.idOf(t, n)))
	}
	equal(t, "BIL-01/S264 the same reasons to look at the bill as without", checks(1), checks(2))

	shown := body(s.details(t, manager, 1)) + body(s.page(t, manager, nil))
	if strings.Contains(shown, typedReason) || strings.Contains(shown, "made_up") {
		t.Errorf("BIL-01/S264 the page and the queue tell it: %s", shown)
	}
	states := ""
	s.send(t, 1, event(3), "3", body(bill(3, pieces(1, 1))))
	for _, n := range []int{1, 2, 3} {
		states += body(s.details(t, manager, s.idOf(t, n)).HasGateReasons) + " "
	}
	equal(t, "BIL-01/S271 it is there, the device sent none, and nobody went past a gate", states, "true false null ")
}

func TestReasonsThatCannotBeRead(t *testing.T) {
	s := setup(t)
	const hidden = "ความลับสมมติ"
	long := `"` + strings.Repeat("ก", longestReason+1) + `"`
	ok := because(1, "[6]", "null", `"`+hidden+`"`)
	for i, one := range []struct{ what, reasons, want string }{
		{"a field more", "[" + strings.Replace(ok, "{", `{"answer":1,`, 1) + "]", "01||4"},
		{"a field less", "[" + strings.Replace(ok, `"code":null,`, "", 1) + "]", "01||4"},
		{"empty", "[" + because(1, "[6]", "null", `" \u0000"`) + "]", "01||4"},
		{"too long", "[" + because(1, "[6]", "null", long) + "]", "01||4"},
		{"both", "[" + because(1, "[6]", `"made_up"`, `"`+hidden+`"`) + "]", "01||4"},
		{"neither", "[" + because(1, "[6]", "null", "null") + "]", "01||4"},
		{"no code", "[" + because(1, "[6]", `"`+hidden+`"`, "null") + "]", "01||4"},
		{"another gate", "[" + because(1, "[6,15]", "null", `"`+hidden+`"`) + "]", "01||4"},
		{"no gate", "[" + because(1, "[]", "null", `"`+hidden+`"`) + "]", "01||4"},
		{"of no approval", "[" + strings.Replace(ok, pinEvent(1), "x", 1) + "]", "|-"},
		{"no list", `"` + hidden + `"`, "|-"},
		{"too many", "[" + strings.Repeat(ok+",", mostApprovals) + ok + "]", "|-"},
		{"twice", "[" + ok + `],"Reasons":[` + ok + "]", "|-"},
		{"null", "null", ""},
	} {
		n := i + 1
		got := s.send(t, 1, event(n), fmt.Sprint(n), reasoned(bill(n, pieces(1, 1)), one.reasons, 1))
		if !strings.HasPrefix(got, `{"result":"recorded"`) {
			t.Errorf("BIL-01/S266 %s: %s", one.what, got)
		}
		rows := s.rows(t, fmt.Sprintf("select concat_ws('|', right(pin_event_id::text, 2), array_to_string(gates, '+') || coalesce(code, '') || coalesce(words, ''), coalesce(staff_id::text, '-')) from sale.sale_reason where bill_event_id = '%s'", event(n)))
		equal(t, "BIL-01/S266 "+one.what, rows, one.want)
	}
	equal(t, "BIL-01/S266 nothing of it is kept", s.rows(t, fmt.Sprintf(notApart, hidden)), "0 0 0 0")
	equal(t, "BIL-01/S266 no bill waits because of it", s.rows(t, "select count(*)::text from sale.sale_sent where why is not null"), "0")
	got, err := s.reasonsOfBill(t, manager, 1)
	if err != nil || len(got.Reasons) != 1 || got.Reasons[0].Text != nil || got.Reasons[0].Code != nil || len(got.Reasons[0].Gates) > 0 {
		t.Errorf("BIL-01/S266 who may see them hears that it could not be read: %s %v", body(got), err)
	}
}

func TestReasonsOfWhatIsNoBillYet(t *testing.T) {
	s := setup(t)
	said := func(n, pin int, text string, lines ...Line) string {
		return reasoned(bill(n, lines...), "["+because(pin, "[6]", "null", `"`+text+`"`)+"]", pin)
	}
	s.run(t, "create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on sale.sale_payment for each row execute function public.fail()")
	equal(t, "BIL-01/S267 it fails", s.send(t, 1, event(1), "1", said(1, 21, typedReason, pieces(1, 1))), keptAnswer)
	s.run(t, "drop trigger fail on sale.sale_payment")
	const first = "01|21|6|4|เหตุผลสมมติ"
	equal(t, "BIL-01/S267 and the reason is there", s.rows(t, allReasons), first)
	equal(t, "BIL-01/S267 nowhere else", s.rows(t, fmt.Sprintf(notApart, typedReason)), "0 0 0 0")
	s.send(t, 1, event(1), "1", said(1, 21, typedReason, pieces(1, 1)))
	equal(t, "BIL-01/S267 once, when it is a bill", s.rows(t, allReasons), first)
	s.send(t, 1, event(1), "1", said(1, 22, "อีกข้อสมมติ", pieces(1, 2)))
	s.send(t, 1, event(1), "1", strings.Replace(said(1, 23, "ข้อที่สามสมมติ"), `"no":`, `"no":1,"was":`, 1))
	equal(t, "BIL-01/S267 of something else with its event", s.rows(t, allReasons), first+", 01|22|6|4|อีกข้อสมมติ|late, 01|23|6|4|ข้อที่สามสมมติ|late")
	got, err := s.reasonsOfBill(t, manager, s.idOf(t, 1))
	if err != nil || len(got.Reasons) != 3 || got.Reasons[0].IsLate || !got.Reasons[1].IsLate || !got.Reasons[2].IsLate {
		t.Errorf("BIL-01/S267 who sees them: %s %v", body(got), err)
	}
}

func TestReasonsFromTheQueue(t *testing.T) {
	s := withClosers(t)
	all, blind, onlyOwn, there := manager, manager, manager, manager
	all.seesHealth, onlyOwn.seesHealth, there.seesHealth = true, true, true
	onlyOwn.onlyOwn, there.Actor = true, branch
	said := func(n, pin int) string {
		return reasoned(bill(n, pieces(1, 1)), "["+because(pin, "[6]", "null", `"`+typedReason+`"`)+","+because(pin+1, "[7]", `"made_up"`, "null")+"]", pin, pin+1)
	}
	ask := func(who viewer, ref string) (out saleapi.GateReasons, err error) {
		t.Helper()
		err = dbtest.Within(t, "the reasons of an entry", func(ctx context.Context) (err error) {
			out, err = s.keptReasons(ctx, who, ref)
			return err
		})
		return out, err
	}
	tells := func(who viewer) (out string, refs map[string]string) {
		t.Helper()
		page := s.page(t, who, nil)
		if text := body(page); strings.Contains(text, typedReason) || strings.Contains(text, "made_up") {
			t.Errorf("BIL-01/S300 the queue tells it: %s", text)
		}
		refs = map[string]string{}
		for _, n := range []int{1, 2, 3, 4, 5} {
			for _, e := range page.Entries {
				if strings.HasPrefix(e.Ref, event(n)) {
					refs[fmt.Sprint(n)] = e.Ref
					out += fmt.Sprint(n, ":", e.BillId != nil, body(e.HasGateReasons), body(e.GateReasonCount), " ")
				}
			}
		}
		return out, refs
	}
	s.send(t, 1, event(4), "4", strings.Replace(said(4, 41), `"total":`, `"total":1,"was":`, 1)) // recorded, and people look at it
	s.run(t, "create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on sale.sale_payment for each row execute function public.fail()")
	s.send(t, 1, event(1), "1", said(1, 21))
	s.send(t, 1, event(2), "2", body(bill(2, pieces(1, 1))))
	s.send(t, 1, event(3), "3", `{"reasons":`)
	s.send(t, 1, event(5), "5", said(5, 51))
	s.run(t, "drop trigger fail on sale.sale_payment")

	got, refs := tells(all)
	equal(t, "BIL-01/S300 with the right", got, "1:falsetrue2 2:falsenullnull 3:falsenullnull 4:truenullnull 5:falsetrue2 ")
	got, _ = tells(blind)
	equal(t, "BIL-01/S300 without it", got, "1:falsetruenull 2:falsenullnull 3:falsenullnull 4:truenullnull 5:falsetruenull ")

	const seen = "select concat_ws(' ', shop_id, staff_id, device_id, entity, entity_id, change, before::text, after::text) from platform.audit_log where action = 'bill.reasons_seen' order by id"
	for what, c := range map[string]struct {
		who viewer
		ref string
	}{"who sees only their own bills": {onlyOwn, refs["1"]}, "another shop": {there, refs["1"]}, "made up": {all, "x"}, "nothing there": {all, event(9) + ".0.1"}, "one that is a bill": {all, refs["4"]}} {
		if got, err := ask(c.who, c.ref); !errors.Is(err, errNoEntry) || len(got.Reasons) > 0 {
			t.Errorf("BIL-01/S301 %s: %s, %v", what, body(got), err)
		}
	}
	if got, err := ask(all, refs["2"]); err != nil || len(got.Reasons) > 0 {
		t.Errorf("BIL-01/S301 one without: %s, %v", body(got), err)
	}
	equal(t, "BIL-01/S302 nobody saw one yet", s.rows(t, seen), "")
	kept, err := ask(all, refs["1"])
	if err != nil || len(kept.Reasons) != 2 || *kept.Reasons[0].Text != typedReason || *kept.Reasons[1].Code != "made_up" || *kept.Reasons[0].StaffId != 4 || kept.Reasons[0].IsLate {
		t.Fatalf("BIL-01/S301 %s, %v", body(kept), err)
	}
	equal(t, "BIL-01/S302 who looked, and at what", s.rows(t, seen), "1 1 1 sale.sale_sent "+s.rows(t, fmt.Sprintf("select id::text from sale.sale_sent where event_id = '%s'", event(1)))+" event")
	s.run(t, "create trigger fail before insert on platform.audit_log for each row execute function public.fail()")
	if got, err := ask(all, refs["1"]); err == nil || len(got.Reasons) > 0 || strings.Contains(err.Error(), typedReason) {
		t.Errorf("BIL-01/S302 a reason without a trace: %s, %v", body(got), err)
	}
	s.run(t, "drop trigger fail on platform.audit_log")

	equal(t, "BIL-01/S303 it is closed", s.closes(t, 3, refs["5"], why), "สมมติ สาม false")
	s.send(t, 1, event(1), "1", said(1, 21))
	for what, n := range map[string]string{"closed": "5", "a bill by now": "1"} {
		if got, err := ask(all, refs[n]); !errors.Is(err, errNoEntry) || len(got.Reasons) > 0 {
			t.Errorf("BIL-01/S303 %s: %s, %v", what, body(got), err)
		}
	}
	now, err := s.reasonsOfBill(t, all, s.idOf(t, 1))
	equal(t, "BIL-01/S303 the same ones with the bill", fmt.Sprint(body(now), err), fmt.Sprint(body(kept), nil))
}

func TestReasonsStay(t *testing.T) {
	s := setup(t)
	s.send(t, 1, event(1), "1", reasoned(bill(1, pieces(1, 1)), "["+because(21, "[6]", "null", `"`+typedReason+`"`)+"]", 21))
	for _, sql := range []string{"update sale.sale_reason set words = 'x'", "delete from sale.sale_reason"} {
		if err := dbtest.Exec(t, s.pool, sql); err == nil || !strings.Contains(err.Error(), "a bill stays as it is") {
			t.Errorf("BIL-01/S268 %s: %v", sql, err)
		}
	}
	for shop, want := range map[int64]string{1: "1", 2: "0"} {
		var n string
		if err := dbtest.Read(t, s.db, db.Actor{Shop: shop, Staff: 1}, func(ctx context.Context, r db.Reader) error {
			return r.QueryRow(ctx, "select count(*)::text from sale.sale_reason").Scan(&n)
		}); err != nil {
			t.Fatal(err)
		}
		equal(t, fmt.Sprint("BIL-01/S268 shop ", shop), n, want)
	}
	if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
		of := Approval{Event: pinEvent(22), Staff: new(int64(4))}
		return keepReasons(ctx, tx, idOf(event(1)), []reason{{Event: of.Event, Gates: []int{6}, Text: new("x")}}, []Approval{of}, []int64{4}, true)
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "BIL-01/S268 a number that is of somebody else now", s.rows(t, "select coalesce(staff_id::text, '-') from sale.sale_reason order by id"), "4, -")
}

func TestWhoSawAReason(t *testing.T) {
	s := setup(t)
	s.send(t, 1, event(1), "1", reasoned(bill(1, pieces(1, 1)), "["+because(21, "[6]", "null", `"`+typedReason+`"`)+"]", 21))
	s.send(t, 1, event(2), "2", body(bill(2, pieces(1, 1))))
	for _, bill := range []int64{1, 2, 1} {
		got, err := s.reasonsOfBill(t, manager, bill)
		if err != nil || strings.Contains(body(got), typedReason) != (bill == 1) {
			t.Errorf("BIL-01/S270 bill %d: %s %v", bill, body(got), err)
		}
	}
	seen := "select concat_ws(' ', shop_id, staff_id, device_id, entity, entity_id, change, before::text, after::text) from platform.audit_log where action = 'bill.reasons_seen' order by id"
	equal(t, "BIL-01/S270 who looked, each time that there was one", s.rows(t, seen), "1 1 1 sale.sale 1 event, 1 1 1 sale.sale 1 event")
	if Sentences[reasonsSeen] == "" {
		t.Error("BIL-01/S270 no words for the trace")
	}
	s.run(t, "create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on platform.audit_log for each row execute function public.fail()")
	if got, err := s.reasonsOfBill(t, manager, 1); err == nil || len(got.Reasons) > 0 {
		t.Errorf("BIL-01/S270 a reason without a trace: %s", body(got))
	}
}

func TestTheReasonsInTheExample(t *testing.T) {
	text, err := os.ReadFile("../../../test/cases/sent-bill.json")
	var file struct{ Reasons []json.RawMessage }
	if err := errors.Join(err, json.Unmarshal(text, &file)); err != nil {
		t.Fatal(err)
	}
	for _, said := range file.Reasons {
		if r := readReason(said); len(r.Gates) == 0 || (r.Code == nil) == (r.Text == nil) {
			t.Errorf("BIL-01/S264 %s is not read: %+v", said, r)
		}
	}
}
