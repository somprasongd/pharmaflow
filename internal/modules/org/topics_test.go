package org

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

var prices = []Topic{DrugItemDiscount, DrugBulkPrice, DrugBillDiscount}

// topicNow is a topic as the API gives it to somebody.
func topicNow(t *testing.T, s *Service, who db.Actor, key Topic) orgapi.UnconfirmedTopic {
	t.Helper()
	out, err := handlers{s}.ListUnconfirmed(WithCaller(t.Context(), Caller{Session: Session{Actor: who}}), orgapi.ListUnconfirmedRequestObject{})
	if err != nil {
		t.Fatal(err)
	}
	for _, one := range out.(orgapi.ListUnconfirmed200JSONResponse) {
		if one.Key == string(key) {
			return one
		}
	}
	t.Fatalf("no topic %s", key)
	return orgapi.UnconfirmedTopic{}
}

func isOpen(t *testing.T, s *Service, who db.Actor, key Topic) (open bool) {
	t.Helper()
	if err := dbtest.Read(t, s.db, who, func(ctx context.Context, r db.Reader) (err error) {
		open, err = IsOpen(ctx, r, key)
		all, wrong := OpenTopics(ctx, r)
		if all[key] != open {
			t.Errorf("SYS-09/S32 %s: %v alone, and %v among all", key, open, all)
		}
		return errors.Join(err, wrong)
	}); err != nil {
		t.Fatal(err)
	}
	if shown := topicNow(t, s, who, key).IsOpen; shown != open {
		t.Errorf("SYS-09/S32 %s: the page says %v, other modules hear %v", key, shown, open)
	}
	return open
}

func answer(which string) topicAnswer {
	return topicAnswer{answer: which, by: "สมมติ เจ้าหน้าที่", on: "2026-01-31", message: "สมมติ ข้อความ"}
}

const (
	because      = "สมมติ เหตุผล"
	savedOptions = "select concat_ws(' ', shop_id, key, enabled, reason, switched_by, answer, version) from org.shop_option order by id"
)

func TestTopicsOfANewShop(t *testing.T) {
	s, owner, _ := shopWithAccounts(t)
	who := on(1, boss, 1)
	if len(topics) != 4 {
		t.Errorf("SYS-09/S25 %d topics", len(topics))
	}
	for _, about := range topics {
		one := topicNow(t, s, who, about.key)
		if one.IsOpen || one.LastAnswer != nil || one.IsConfirmed || one.LastChange != nil || len(one.Answers) != 0 || one.Version != 0 || isOpen(t, s, who, about.key) {
			t.Errorf("SYS-09/S25 %+v", one)
		}
		text := strings.Join([]string{one.Title, one.WhileClosed, one.Careful, one.Unknown, one.Ask}, "|")
		if strings.Contains(text, "||") || one.Ask == "" || len(one.Sources) == 0 || strings.Contains(text, "ถูกกฎหมาย") || strings.Contains(text, "ปลอดภัย") {
			t.Errorf("SYS-09/S25 the warning of %s: %s %v", about.key, text, one.Sources)
		}
	}
	if err := s.openTopic(t.Context(), Session{Actor: who}, "free_gifts", because, 0, nil); said(err) != "invalid key" {
		t.Errorf("SYS-09/S25 a topic nobody knows: %v", err)
	}
	if err := dbtest.Exec(t, owner, "insert into org.shop_option (shop_id, key, enabled, updated_by) values (1, 'free_gifts', false, 1)"); db.Violated(err) != "shop_option_known" {
		t.Errorf("SYS-09/S25 in the database: %v", err)
	}
}

func TestWhoOpensPrices(t *testing.T) {
	s, owner, _ := shopWithAccounts(t)
	who := Session{Actor: on(1, boss, 1)}
	for _, id := range []int64{pharm, helper, books, manager} {
		at := Session{Actor: on(1, id, 1)}
		if err := s.openTopic(t.Context(), at, DrugItemDiscount, because, 0, nil); said(err) != "forbidden" {
			t.Errorf("SYS-09/S26 %d opens: %v", id, err)
		}
		if err := s.answerTopic(t.Context(), at, DrugItemDiscount, answer(can), nil, nil, 0, nil); said(err) != "forbidden" {
			t.Errorf("SYS-09/S28 %d answers: %v", id, err)
		}
	}
	if err := meanwhile(t, owner, "select from org.staff where id = 5 for update; insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 5, 'enable-unverified', false)", func() error {
		return s.openTopic(t.Context(), Session{Actor: on(1, both, 1)}, DrugItemDiscount, because, 0, nil)
	}); said(err) != "forbidden" {
		t.Errorf("SYS-09/S26 the right was taken at the same moment: %v", err)
	}
	for _, reason := range []string{"", " ", "...", strings.Repeat("ก", 201)} {
		if err := s.openTopic(t.Context(), who, DrugItemDiscount, reason, 0, nil); said(err) != "invalid reason" {
			t.Errorf("SYS-09/S26 opens because %q: %v", reason, err)
		}
	}
	if got := rows(t, owner, savedOptions); got != "" {
		t.Fatalf("SYS-09/S26 something was saved: %s", got)
	}
	for _, key := range prices {
		if err := s.openTopic(t.Context(), who, key, because, 0, nil); err != nil || !isOpen(t, s, who.Actor, key) {
			t.Errorf("SYS-09/S26 %s: %v", key, err)
		}
	}
	exec(t, owner, "delete from org.staff_permission where staff_id = 5") // an owner with every right again
	before := rows(t, owner, savedOptions+", switched_at")
	for _, id := range []int64{boss, both} {
		if err := s.openTopic(t.Context(), Session{Actor: on(1, id, 1)}, DrugBulkPrice, "สมมติ อื่น", 1, nil); said(err) != "already_open" {
			t.Errorf("SYS-09/S26 %d opens what is open: %v", id, err)
		}
	}
	if got := rows(t, owner, savedOptions+", switched_at"); got != before {
		t.Errorf("SYS-09/S26 who opened it first is gone: %s", got)
	}
	if one := topicNow(t, s, who.Actor, DrugBulkPrice); one.LastChange == nil || one.LastChange.By != "สมมติ เจ้าของ" || *one.LastChange.Reason != because || one.LastChange.At.IsZero() {
		t.Errorf("SYS-09/S26 %+v", one)
	}
	if err := s.closeTopic(t.Context(), Session{Actor: on(1, helper, 1)}, DrugBulkPrice); said(err) != "forbidden" || !isOpen(t, s, who.Actor, DrugBulkPrice) {
		t.Errorf("SYS-09/S26 the helper closes: %v", err)
	}
	if err := s.closeTopic(t.Context(), Session{Actor: on(1, manager, 1)}, DrugBulkPrice); err != nil || isOpen(t, s, who.Actor, DrugBulkPrice) || !isOpen(t, s, who.Actor, DrugItemDiscount) {
		t.Errorf("SYS-09/S26 closed: %v", err)
	}
	if one := topicNow(t, s, who.Actor, DrugBulkPrice); one.LastChange.By != "สมมติ ผู้จัดการ" || one.LastChange.Reason != nil {
		t.Errorf("SYS-09/S26 who closed it: %+v", one.LastChange)
	}
}

func TestPharmacistOpensTramadol(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, boss, pharm, helper)
	if err := s.unlock(t.Context(), device(t, s, token), boss, goodPIN); err != nil {
		t.Fatal(err)
	}
	at := device(t, s, token)
	open := func(by *approver) string {
		t.Helper()
		body := orgapi.UnconfirmedOpen{Key: string(SellTramadol), Reason: because}
		if by != nil {
			body.Pharmacist = &orgapi.Unlock{StaffId: by.staff, Pin: by.pin}
		}
		_, err := handlers{s}.OpenUnconfirmed(WithCaller(t.Context(), Caller{Session: at}), orgapi.OpenUnconfirmedRequestObject{Body: &body})
		return said(err)
	}
	for name, one := range map[string]struct {
		by   *approver
		want string
	}{
		"no PIN": {nil, "invalid pharmacist"}, "half a PIN": {&approver{pharm, "123"}, "invalid pharmacist.pin"}, "the owner": {&approver{boss, goodPIN}, "not_pharmacist"},
		"a helper": {&approver{helper, goodPIN}, "not_pharmacist"}, "nobody": {&approver{0, goodPIN}, "not_found"},
	} {
		if got := open(one.by); got != one.want {
			t.Errorf("SYS-09/S27 %s: %s", name, got)
		}
	}
	if err := s.answerTopic(t.Context(), at, SellTramadol, answer(can), nil, nil, 0, nil); said(err) != "invalid pharmacist" {
		t.Errorf("SYS-09/S28 an answer without a PIN: %v", err)
	}
	if err := s.openTopic(t.Context(), at, DrugBulkPrice, because, 0, &approver{pharm, goodPIN}); said(err) != "invalid pharmacist" {
		t.Errorf("SYS-09/S27 a PIN where none is needed: %v", err)
	}
	if got := rows(t, owner, savedOptions); got != "" {
		t.Fatalf("SYS-09/S27 something was saved: %s", got)
	}
	// Four wrong ones here and one at the lock screen are five for this person.
	for range 4 {
		if got := open(&approver{pharm, wrongPIN}); got != "wrong_pin" {
			t.Errorf("SYS-09/S27 a wrong PIN: %s", got)
		}
	}
	if err := s.unlock(t.Context(), at, pharm, wrongPIN); said(err) != "pin_paused" {
		t.Errorf("SYS-09/S27 the fifth: %v", err)
	}
	if got := open(&approver{pharm, goodPIN}); got != "pin_paused" {
		t.Errorf("SYS-09/S27 a right PIN in the pause: %s", got)
	}
	if n := rows(t, owner, "select count(*)::text from org.pin_attempt where staff_id = 2 and result = 'wrong'"); n != "5" {
		t.Errorf("SYS-09/S27 %s wrong ones are saved", n)
	}
	later(t, owner, "6 minutes")
	exec(t, owner, "update org.staff_unlock set active_at = now()")
	held := at
	held.Staff = manager
	if err := meanwhile(t, owner, "select from org.staff where id = 8 for update; delete from org.staff_permission where staff_id = 8 and permission = 'manage-shop'", func() error {
		return s.openTopic(t.Context(), held, SellTramadol, because, 0, &approver{pharm, goodPIN})
	}); said(err) != "forbidden" || isOpen(t, s, at.Actor, SellTramadol) {
		t.Errorf("SYS-09/S27 who holds the device: %v", err)
	}
	if got := open(&approver{pharm, goodPIN}); got != "<nil>" || !isOpen(t, s, at.Actor, SellTramadol) {
		t.Errorf("SYS-09/S27 %s", got)
	}
	if one := topicNow(t, s, at.Actor, SellTramadol); one.LastChange.By != "สมมติ เภสัช" || !one.NeedsPharmacist {
		t.Errorf("SYS-09/S27 %+v", one)
	}
	if is := now(t, s, token); is != fmt.Sprint(boss) {
		t.Errorf("SYS-09/S27 the device is with %s", is)
	}
	if err := s.closeTopic(t.Context(), at, SellTramadol); err != nil || isOpen(t, s, at.Actor, SellTramadol) {
		t.Errorf("SYS-09/S26 the owner closes without a PIN: %v", err)
	}
	if err := s.answerTopic(t.Context(), at, SellTramadol, answer(cannot), nil, nil, 2, &approver{pharm, goodPIN}); err != nil {
		t.Errorf("SYS-09/S28 %v", err)
	}
	// The PIN was right and stays written down, though nothing was opened.
	before := rows(t, owner, "select count(*)::text from org.pin_attempt where result = 'right'")
	if got := open(&approver{pharm, goodPIN}); got != "answered_no" || rows(t, owner, "select count(*)::text from org.pin_attempt where result = 'right'") == before {
		t.Errorf("SYS-09/S29 SYS-09/S27 %s", got)
	}
}

func TestAnswers(t *testing.T) {
	s, owner, _ := shopWithAccounts(t)
	who := Session{Actor: on(1, boss, 1)}
	save := func(a topicAnswer, version int32) string {
		t.Helper()
		_, err := handlers{s}.AnswerUnconfirmed(WithCaller(t.Context(), Caller{Session: who}), orgapi.AnswerUnconfirmedRequestObject{Body: &orgapi.UnconfirmedAnswer{
			Key: string(DrugItemDiscount), Version: version, Answer: orgapi.UnconfirmedAnswerKind(a.answer), Condition: orNil(a.condition), LetterNo: orNil(a.letterNo), AnsweredBy: a.by, AnsweredOn: a.on, Message: a.message}})
		return said(err)
	}
	for field, how := range map[string]func(*topicAnswer){
		"answeredBy": func(a *topicAnswer) { a.by = " " }, "message": func(a *topicAnswer) { a.message = "-" },
		"answer": func(a *topicAnswer) { a.answer = "maybe" }, "condition": func(a *topicAnswer) { a.answer = conditional }, "condition ": func(a *topicAnswer) { a.condition = "สมมติ" },
		"letterNo": func(a *topicAnswer) { a.letterNo = strings.Repeat("ก", 101) }, "answeredOn": func(a *topicAnswer) { a.on = "2999-01-01" }, "answeredOn ": func(a *topicAnswer) { a.on = "31/01/2026" },
	} {
		a := answer(can)
		if how(&a); save(a, 0) != "invalid "+strings.TrimSpace(field) {
			t.Errorf("SYS-09/S28 %s: %s", field, save(a, 0))
		}
	}
	if got := save(answer(can), 0); got != "<nil>" {
		t.Fatal(got)
	}
	if one := topicNow(t, s, who.Actor, DrugItemDiscount); one.IsOpen || one.IsConfirmed || one.LastAnswer == nil || *one.LastAnswer != can || len(one.Answers) != 1 || one.Answers[0].Condition != nil || one.Answers[0].LetterNo != nil || one.Answers[0].AnsweredOn != "2026-01-31" || one.Answers[0].AnsweredBy != "สมมติ เจ้าหน้าที่" || one.Answers[0].Message != "สมมติ ข้อความ" || one.Answers[0].SavedBy != "สมมติ เจ้าของ" {
		t.Errorf("SYS-09/S28 %+v", one)
	}
	if err := s.openTopic(t.Context(), who, DrugItemDiscount, because, 1, nil); err != nil {
		t.Fatal(err)
	}
	under := answer(conditional)
	under.condition, under.letterNo = "สมมติ เงื่อนไข", "สมมติ 1/2569"
	if got := save(under, 2); got != "<nil>" || !isOpen(t, s, who.Actor, DrugItemDiscount) {
		t.Errorf("SYS-09/S28 a condition closes nothing: %s", got)
	}
	if one := topicNow(t, s, who.Actor, DrugItemDiscount); one.IsConfirmed || *one.LastAnswer != conditional || *one.Answers[0].Condition != under.condition || *one.Answers[0].LetterNo != under.letterNo {
		t.Errorf("SYS-09/S28 the condition: %+v", one)
	}
	if got := save(answer(cannot), 3); got != "<nil>" || isOpen(t, s, who.Actor, DrugItemDiscount) {
		t.Errorf("SYS-09/S29 it stays open: %s", got)
	}
	version := topicNow(t, s, who.Actor, DrugItemDiscount).Version
	if err := s.openTopic(t.Context(), who, DrugItemDiscount, because, version, nil); said(err) != "answered_no" || isOpen(t, s, who.Actor, DrugItemDiscount) {
		t.Errorf("SYS-09/S29 opened again: %v", err)
	}
	if err := dbtest.Exec(t, owner, "update org.shop_option set enabled = true"); db.Violated(err) != "shop_option_refused" {
		t.Errorf("SYS-09/S29 in the database: %v", err)
	}
	for _, sql := range []string{"update org.shop_option_answer set answer = 'can'", "delete from org.shop_option_answer", "delete from org.shop_option"} {
		if asServer(t, s, sql) == nil {
			t.Errorf("SYS-09/S29 allowed: %s", sql)
		}
	}
	if got := save(under, version); got != "<nil>" {
		t.Error(got)
	}
	if err := s.openTopic(t.Context(), who, DrugItemDiscount, because, version+1, nil); err != nil || !isOpen(t, s, who.Actor, DrugItemDiscount) {
		t.Errorf("SYS-09/S29 after a new answer: %v", err)
	}
	if one := topicNow(t, s, who.Actor, DrugItemDiscount); len(one.Answers) != 4 || one.IsConfirmed || one.Answers[0].Answer != conditional || one.Answers[1].Answer != cannot || one.Answers[2].Answer != conditional || one.Answers[3].Answer != can {
		t.Errorf("SYS-09/S29 the old answers: %+v", one.Answers)
	}
}

func TestTraceOfTopics(t *testing.T) {
	s, owner, _ := shopWithAccounts(t)
	exec(t, owner, "delete from platform.audit_log")
	who, second := Session{Actor: on(1, boss, 1)}, Session{Actor: on(1, both, 1)}
	for range 2 { // the second time because the first answer was lost
		if err := s.openTopic(t.Context(), who, DrugItemDiscount, because, 0, nil); err != nil {
			t.Errorf("SYS-09/S30 %v", err)
		}
	}
	for _, reason := range []string{"สมมติ อื่น", because} {
		if err := s.openTopic(t.Context(), second, DrugItemDiscount, reason, 0, nil); said(err) != "changed" {
			t.Errorf("SYS-09/S30 two open it: %v", err)
		}
	}
	if err := s.answerTopic(t.Context(), second, DrugItemDiscount, answer(can), nil, nil, 0, nil); said(err) != "changed" {
		t.Errorf("SYS-09/S30 an answer from an old page: %v", err)
	}
	for range 2 {
		if err := s.answerTopic(t.Context(), who, DrugItemDiscount, answer(cannot), nil, nil, 1, nil); err != nil {
			t.Errorf("SYS-09/S30 %v", err)
		}
		if err := s.closeTopic(t.Context(), who, DrugItemDiscount); err != nil { // the answer did already
			t.Errorf("SYS-09/S30 %v", err)
		}
	}
	const did = "1 unconfirmed.drug_item_discount_changed "
	want := did + `org.shop_option สมมติ เหตุผล {"key": "drug_item_discount", "answer": null, "enabled": true}
` + did + `org.shop_option ได้คำตอบว่าทำไม่ได้ {"enabled": true} {"enabled": false}
` + did + `org.shop_option ได้คำตอบว่าทำไม่ได้ {"answer": null} {"answer": "cannot"}
` + did + `org.shop_option_answer ได้คำตอบว่าทำไม่ได้ {"answer": "cannot", "option_id": 1, "answered_on": "2026-01-31"}`
	if got := rows(t, owner, "select concat_ws(' ', staff_id, action, entity, reason, before, after) from platform.audit_log order by id"); got != want {
		t.Errorf("SYS-09/S30 got\n%s\nwant\n%s", got, want)
	}
	if got := traceOf(t, s, who.Actor, about(orgapi.TraceKindSettings)); !strings.Contains(got, "ลดราคายาทีละรายการ") || !strings.Contains(got, `"after":"ทำไม่ได้"`) || strings.Contains(got, "เจ้าหน้าที่") {
		t.Errorf("SYS-09/S30 the page: %s", got)
	}
	for _, about := range topics {
		if Sentences[about.key.action()] == "" || audit.Check(about.key.action(), "") != nil {
			t.Errorf("SYS-09/S30 no sentence for %s", about.key.action())
		}
	}
}

func TestAnswersInTurn(t *testing.T) {
	s, owner, _ := shopWithAccounts(t)
	first, second := Session{Actor: on(1, boss, 1)}, Session{Actor: on(1, both, 1)}
	save := func(who Session, which, on string, version int32, want string) {
		t.Helper()
		a := answer(which)
		a.on = on
		if err := s.answerTopic(t.Context(), who, DrugItemDiscount, a, nil, nil, version, nil); said(err) != want {
			t.Errorf("SYS-09/S28 SYS-09/S30 %s of %s with version %d: %v, want %s", which, on, version, err, want)
		}
	}
	const day, before = "2026-01-31", "2026-01-30"
	save(first, can, day, 0, "<nil>")
	save(first, can, day, 0, "<nil>") // the first answer was lost
	save(second, can, day, 0, "changed")
	save(second, can, before, 1, "newer_answer")
	save(second, cannot, before, 1, "newer_answer")
	if err := s.openTopic(t.Context(), first, DrugItemDiscount, because, 1, nil); err != nil {
		t.Fatal(err)
	}
	save(second, cannot, day, 0, "<nil>") // from a page of before it was open
	if isOpen(t, s, first.Actor, DrugItemDiscount) {
		t.Error("SYS-09/S30 it stays open")
	}
	save(first, cannot, day, 0, "changed") // it holds already
	if got := rows(t, owner, "select concat_ws(' ', created_by, answer, answered_on) from org.shop_option_answer order by id"); got != "1 can 2026-01-31\n5 cannot 2026-01-31" {
		t.Errorf("SYS-09/S30 %s", got)
	}
	save(first, can, day, topicNow(t, s, first.Actor, DrugItemDiscount).Version, "<nil>")
	if one := topicNow(t, s, first.Actor, DrugItemDiscount); *one.LastAnswer != can {
		t.Errorf("SYS-09/S28 of one day the last one counts: %+v", one)
	}
}

func TestTopicsOfAnotherShop(t *testing.T) {
	s, owner, _ := shopWithAccounts(t)
	first := Session{Actor: on(1, both, 1)}
	if err := s.openTopic(t.Context(), first, DrugItemDiscount, because, 0, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.answerTopic(t.Context(), first, DrugItemDiscount, answer(can), nil, nil, 1, nil); err != nil {
		t.Fatal(err)
	}
	if one := topicNow(t, s, at(2, both), DrugItemDiscount); isOpen(t, s, at(2, both), DrugItemDiscount) || one.LastAnswer != nil || one.IsConfirmed || one.Version != 0 || len(one.Answers) != 0 {
		t.Errorf("SYS-09/S31 the other shop of the same owner: %+v", one)
	}
	exec(t, owner, `insert into org.shop_option (shop_id, id, key, enabled, updated_by) overriding system value values (3, 77, 'sell_tramadol', false, 7);
		insert into org.shop_option_answer (shop_id, option_id, answer, answered_by, answered_on, message, created_by) values (3, 77, 'can', 'x', '2026-01-01', 'x', 7)`)
	seen := ""
	if err := dbtest.Read(t, s.db, on(1, boss, 1), func(ctx context.Context, r db.Reader) error { // a query that forgets the shop
		return r.QueryRow(ctx, "select (select count(*) from org.shop_option) || ' ' || (select count(*) from org.shop_option_answer)").Scan(&seen)
	}); err != nil || seen != "1 1" {
		t.Errorf("SYS-09/S31 rows of shop 3 are seen from shop 1: %s %v", seen, err)
	}
	for _, sql := range []string{"insert into org.shop_option (shop_id, key, enabled, updated_by) values (2, 'sell_tramadol', false, 1)",
		"insert into org.shop_option_answer (shop_id, option_id, answer, answered_by, answered_on, message, created_by) values (3, 77, 'can', 'x', '2026-01-01', 'x', 7)"} {
		if err := asServer(t, s, sql); !strings.Contains(fmt.Sprint(err), "row-level security") {
			t.Errorf("SYS-09/S31 %s: %v", sql, err)
		}
	}
}

func TestTopicThatCannotBeRead(t *testing.T) {
	s, owner, _ := shopWithAccounts(t)
	who := Session{Actor: on(1, boss, 1)}
	if err := s.openTopic(t.Context(), who, DrugItemDiscount, because, 0, nil); err != nil {
		t.Fatal(err)
	}
	ask := func(key Topic) (open bool, err error) {
		failed := dbtest.Read(t, s.db, who.Actor, func(ctx context.Context, r db.Reader) error {
			open, err = IsOpen(ctx, r, key)
			return err
		})
		var all map[Topic]bool
		wrong := dbtest.Read(t, s.db, who.Actor, func(ctx context.Context, r db.Reader) (err error) {
			all, err = OpenTopics(ctx, r)
			return err
		})
		if all[key] != open || (wrong == nil) != (failed == nil) {
			t.Errorf("SYS-09/S32 %s: %v %v alone, and %v %v among all", key, open, failed, all, wrong)
		}
		return open, failed
	}
	if open, err := ask("free_gifts"); open || err != nil {
		t.Errorf("SYS-09/S32 a topic nobody knows: %v %v", open, err)
	}
	if open, err := ask(SellTramadol); open || err != nil {
		t.Errorf("SYS-09/S32 no row: %v %v", open, err)
	}
	exec(t, owner, "revoke select on org.shop_option from pharmaflow_app")
	if open, err := ask(DrugItemDiscount); open || err == nil {
		t.Errorf("SYS-09/S32 it cannot be read: %v %v", open, err)
	}
}
