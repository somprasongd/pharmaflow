package org

import (
	"context"
	"fmt"
	"io"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
)

// letter is a made-up PDF.
func letter() io.Reader {
	return strings.NewReader("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n")
}

// told saves an answer about the price of a drug, and gives its number.
func (l logos) told(t *testing.T, who db.Actor, which, letterNo string) int64 {
	t.Helper()
	a := answer(which)
	var condition *string
	if which == conditional {
		condition = ptr("สมมติ เงื่อนไข")
	}
	a.message = fmt.Sprintf("สมมติ %d", topicNow(t, l.Service, who, DrugItemDiscount).Version) // or it is the one before, sent again
	if err := l.answerTopic(t.Context(), Session{Actor: who}, DrugItemDiscount, a, condition, &letterNo, topicNow(t, l.Service, who, DrugItemDiscount).Version, nil); err != nil {
		t.Fatal(err)
	}
	return topicNow(t, l.Service, who, DrugItemDiscount).Answers[0].Id
}

func (l logos) attach(t *testing.T, who db.Actor, answer, after int64, reason string, from io.Reader) string {
	t.Helper()
	return said(l.AttachToAnswer(t.Context(), who, l.shelf, Attachment{Answer: answer, After: after, Reason: reason}, from))
}

func TestWhatConfirmsATopic(t *testing.T) {
	l, who := withLogos(t), at(1, boss)
	holds := func(when string, confirmed bool, missing ...string) (file int64) {
		t.Helper()
		one := topicNow(t, l.Service, who, DrugItemDiscount)
		if got := fmt.Sprint(one.IsConfirmed, one.Missing); got != fmt.Sprint(confirmed, append([]string{}, missing...)) || one.IsOpen {
			t.Errorf("SYS-09/S41 %s: %s, open %v", when, got, one.IsOpen)
		}
		if len(one.Answers) > 0 && len(one.Answers[0].Files) > 0 {
			return one.Answers[0].Files[0].Id
		}
		return 0
	}
	holds("no answer", false, "answer")
	first := l.told(t, who, can, "")
	holds("an answer alone", false, "letterNo", "file")
	if got := l.attach(t, who, first, 0, "", letter()); got != "<nil>" {
		t.Fatal("SYS-09/S40", got)
	}
	file := holds("a letter without its number", false, "letterNo")
	second := l.told(t, who, conditional, "สมมติ 1/2569")
	holds("a new answer without a file", false, "file")
	if got := l.attach(t, who, first, file, "more", letter()); got != "changed" {
		t.Errorf("SYS-09/S43 to an answer that is not the last: %s", got)
	}
	if got := l.attach(t, who, second, 0, "", picture(t, 1)); got != "<nil>" {
		t.Fatal("SYS-09/S40", got)
	}
	file = holds("under a condition, with everything", true)
	if one := topicNow(t, l.Service, who, DrugItemDiscount).Answers[0]; one.Condition == nil || one.Files[0].AttachedBy != "สมมติ เจ้าของ" || one.Files[0].Reason != nil {
		t.Errorf("SYS-09/S41 %+v", one)
	}
	stored := l.stored(t)
	for want, c := range map[string]struct {
		after  int64
		reason string
	}{"changed": {0, ""}, "invalid reason": {file, ""}, "invalid reason ": {file, "because"}, "changed ": {file + 99, "more"}} {
		if got := l.attach(t, who, second, c.after, c.reason, picture(t, 2)); got != strings.TrimSpace(want) {
			t.Errorf("SYS-09/S43 after %d because %q: %s", c.after, c.reason, got)
		}
	}
	if n := l.stored(t); n != stored {
		t.Errorf("SYS-09/S43 %d files are stored, %d before", n, stored)
	}
	if got := l.attach(t, who, second, file, "wrong_file", letter()); got != "<nil>" {
		t.Error("SYS-09/S43", got)
	}
	if all := topicNow(t, l.Service, who, DrugItemDiscount).Answers[0].Files; len(all) != 2 || all[1].Id != file || all[0].Reason == nil || *all[0].Reason != orgapi.WrongFile {
		t.Errorf("SYS-09/S43 %+v", all)
	}
	l.told(t, who, can, "สมมติ 2/2569")
	holds("another answer without a file", false, "file")
	last := l.told(t, who, cannot, "สมมติ 3/2569")
	if got := l.attach(t, who, last, 0, "", letter()); got != "<nil>" {
		t.Fatal("SYS-09/S40", got)
	}
	holds("a letter that says no", false)
	for _, sql := range []string{"update org.shop_option_file set reason = null", "delete from org.shop_option_file"} {
		if asServer(t, l.Service, sql) == nil {
			t.Errorf("SYS-09/S43 allowed: %s", sql)
		}
	}
}

// Before the file came in, everything was as the page showed it.
func TestAnotherAnswerOrFileWhileOneComesIn(t *testing.T) {
	l, who := withLogos(t), at(1, boss)
	const saved = "select concat_ws(' ', answer_id, file_id, reason) from org.shop_option_file order by id"
	first := l.told(t, who, can, "สมมติ 1/2569")
	for _, reason := range []string{"because", "more"} {
		if got := l.attach(t, who, first, 0, reason, letter()); got != "invalid reason" || l.stored(t) != 0 {
			t.Errorf("SYS-09/S43 the first file because %q: %s", reason, got)
		}
	}
	var second int64
	if got := l.attach(t, who, first, 0, "", &slowly{func() { second = l.told(t, who, can, "สมมติ 2/2569") }, letter()}); got != "changed" || rows(t, l.owner, saved) != "" {
		t.Errorf("SYS-09/S43 another answer while the file came in: %s, %s", got, rows(t, l.owner, saved))
	}
	other := func() {
		if got := l.attach(t, who, second, 0, "", picture(t, 1)); got != "<nil>" {
			t.Error(got)
		}
	}
	if got := l.attach(t, who, second, 0, "", &slowly{other, letter()}); got != "changed" {
		t.Errorf("SYS-09/S43 the first file of somebody else while this one came in: %s", got)
	}
	before := rows(t, l.owner, saved)
	seen := topicNow(t, l.Service, who, DrugItemDiscount).Answers[0].Files[0].Id
	other = func() {
		if got := l.attach(t, who, second, seen, "more", picture(t, 2)); got != "<nil>" {
			t.Error(got)
		}
	}
	if got := l.attach(t, who, second, seen, "wrong_file", &slowly{other, letter()}); got != "changed" {
		t.Errorf("SYS-09/S43 another file while this one came in: %s", got)
	}
	now := topicNow(t, l.Service, who, DrugItemDiscount).Answers[0].Files
	if want := fmt.Sprintf("%s\n%d %d more", before, second, now[0].Id); rows(t, l.owner, saved) != want || len(now) != 2 {
		t.Errorf("SYS-09/S43 got\n%s\nwant\n%s", rows(t, l.owner, saved), want)
	}
	exec(t, l.owner, `with more as (insert into platform.file_object (organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size)
		select organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size from platform.file_object, generate_series(3, 20) where id = (select max(id) from platform.file_object) returning id)
		insert into org.shop_option_file (shop_id, answer_id, file_id, reason, created_by) select 1, (select max(id) from org.shop_option_answer), id, 'more', 1 from more order by id`)
	exec(t, l.owner, "delete from platform.audit_log") // not the pause of a day
	if got := l.attach(t, who, second, topicNow(t, l.Service, who, DrugItemDiscount).Answers[0].Files[0].Id, "more", letter()); got != "answer_full" {
		t.Errorf("SYS-09/S43 the twenty-first file of an answer: %s", got)
	}
}

func TestWhoAttachesAndOpens(t *testing.T) {
	l := withLogos(t)
	mine, theirs := l.told(t, at(1, boss), can, "สมมติ 1/2569"), l.told(t, at(2, both), can, "สมมติ 1/2569")
	for _, who := range []int64{pharm, helper, books, floats} {
		if got := l.attach(t, at(1, who), mine, 0, "", letter()); got != "forbidden" {
			t.Errorf("SYS-09/S42 %d attaches: %s", who, got)
		}
	}
	for _, c := range []struct {
		who    db.Actor
		answer int64
	}{{at(1, both), theirs}, {at(2, both), mine}, {at(3, other), mine}, {at(1, boss), 999}} {
		if got := l.attach(t, c.who, c.answer, 0, "", letter()); got != "not_found" {
			t.Errorf("SYS-09/S42 %+v attaches to an answer of another shop: %s", c.who, got)
		}
	}
	if n := l.stored(t); n != 0 {
		t.Errorf("SYS-09/S42 %d files are stored", n)
	}
	late := &slowly{func() { exec(t, l.owner, "delete from org.staff_permission where staff_id = 8") }, letter()}
	if got := l.attach(t, at(1, manager), mine, 0, "", late); got != "forbidden" || rows(t, l.owner, "select count(*)::text from org.shop_option_file") != "0" {
		t.Errorf("SYS-09/S42 the right was taken while the file came in: %s", got)
	}
	if got := l.attach(t, at(1, boss), mine, 0, "", letter()); got != "<nil>" {
		t.Fatal(got)
	}
	file := topicNow(t, l.Service, at(1, boss), DrugItemDiscount).Answers[0].Files[0].Id
	for _, who := range []db.Actor{at(2, both), at(3, other)} { // the first is an owner of shop 1 too
		if _, err := l.shelf.Open(t.Context(), who, files.Answer, file); err == nil {
			t.Errorf("SYS-09/S42 %+v opens a file of shop 1", who)
		}
	}
	if len(topicNow(t, l.Service, at(2, both), DrugItemDiscount).Answers[0].Files) != 0 {
		t.Error("SYS-09/S42 shop 2 sees a file of shop 1")
	}
	// A bug that names the file or the answer of another shop.
	for _, c := range [][2]int64{{theirs, file}, {mine, file}} {
		if err := dbtest.Write(t, l.db, at(2, both), func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, DrugItemDiscount.attached(), ""); err != nil {
				return err
			}
			return addFile(ctx, tx, c[0], c[1], "")
		}); err == nil {
			t.Errorf("SYS-09/S42 shop 2 has file %d with answer %d", c[1], c[0])
		}
	}
}

func TestTraceOfAnAttachment(t *testing.T) {
	l, who := withLogos(t), at(1, boss)
	mine := l.told(t, who, can, "สมมติ 1/2569")
	exec(t, l.owner, "delete from platform.audit_log")
	if got := l.attach(t, who, mine, 0, "", letter()); got != "<nil>" {
		t.Fatal(got)
	}
	if got := l.attach(t, who, mine, 1, "more", picture(t, 1)); got != "<nil>" {
		t.Fatal(got)
	}
	const did = "1 unconfirmed.drug_item_discount_attached "
	const want = did + "platform.file_object 1\n" + did + `org.shop_option_file 1 {"reason": null, "file_id": 1, "answer_id": 1}
` + did + "platform.file_object 2\n" + did + `org.shop_option_file 2 {"reason": "more", "file_id": 2, "answer_id": 1}`
	if got := rows(t, l.owner, "select concat_ws(' ', staff_id, action, entity, entity_id, after) from platform.audit_log order by id"); got != want {
		t.Errorf("SYS-09/S44 got\n%s\nwant\n%s", got, want)
	}
	for _, about := range topics {
		if Sentences[about.key.attached()] == "" || audit.Check(about.key.attached(), "") != nil {
			t.Errorf("SYS-09/S44 no sentence for %s", about.key.attached())
		}
	}
	exec(t, l.owner, `insert into platform.audit_log (organization_id, legal_entity_id, shop_id, staff_id, action, change, entity, entity_id, write_id)
		select organization_id, legal_entity_id, shop_id, staff_id, action, change, entity, entity_id, write_id from platform.audit_log, generate_series(1, 18) where id = (select min(id) from platform.audit_log)`)
	if got := l.attach(t, who, mine, 2, "more", picture(t, 2)); got != "too_many_files" {
		t.Errorf("SYS-09/S40 the twenty-first of a day: %s", got)
	}
}

func TestWhoseScreenThePINWasEnteredOn(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, boss, pharm)
	pages := []string{}
	page := func() {
		pages = append(pages, rows(t, owner, "select concat_ws(' ', staff_id, action, entity, entity_id) from platform.audit_log where change = 'event' order by id"))
		exec(t, owner, "delete from platform.audit_log")
	}
	for _, holder := range []int64{boss, pharm} {
		if err := s.unlock(t.Context(), device(t, s, token), holder, goodPIN); err != nil {
			t.Fatal(err)
		}
		exec(t, owner, "delete from org.shop_option_answer; delete from org.shop_option; delete from platform.audit_log")
		exec(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 2, 'manage-shop', true) on conflict do nothing")
		for range 2 { // the second time because the first answer was lost
			if err := s.openTopic(t.Context(), device(t, s, token), SellTramadol, because, 0, &approver{pharm, goodPIN}); err != nil {
				t.Fatal(err)
			}
		}
		page()
		if err := s.answerTopic(t.Context(), device(t, s, token), SellTramadol, answer(can), nil, nil, 1, &approver{pharm, goodPIN}); err != nil {
			t.Fatal(err)
		}
		page()
	}
	onAnother := "2 " + onScreenOf + " org.staff 1"
	if want := []string{onAnother, onAnother, "", ""}; !slices.Equal(pages, want) {
		t.Errorf("SYS-09/S44 got %q, want %q", pages, want)
	}
}
