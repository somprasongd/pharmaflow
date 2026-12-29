package org

import (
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

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// More made-up pharmacists.
const (
	second int64 = iota + 9 // of shops 1 and 2
	far                     // of shop 3
	gone                    // of shop 1, whose last day was yesterday
	shut                    // of shop 1, closed
)

const pharmacists = `insert into org.staff (organization_id, name, license_no, active) values (1, 'สมมติ เภสัชสอง', 'ภ.00009', true), (1, 'สมมติ เภสัชไกล', 'ภ.00010', true),
		(1, 'สมมติ เภสัชออก', 'ภ.00011', true), (1, 'สมมติ เภสัชปิด', 'ภ.00012', false);
	insert into org.staff_shop (shop_id, staff_id, role, valid_until) values (1, 9, 'pharmacist', null), (2, 9, 'pharmacist', null), (3, 10, 'pharmacist', null), (1, 11, 'pharmacist', org.today() - 1), (1, 12, 'pharmacist', null)`

// days gives the day that is so many days from today, in Thai time.
func days(t *testing.T, owner *pgxpool.Pool) func(int) string {
	t.Helper()
	today, err := time.Parse(time.DateOnly, rows(t, owner, "select org.today()::text"))
	if err != nil {
		t.Fatal(err)
	}
	return func(n int) string { return today.AddDate(0, 0, n).Format(time.DateOnly) }
}

func postsOf(t *testing.T, s *Service, who db.Actor) (out orgapi.ListPharmacistPosts200JSONResponse, err error) {
	t.Helper()
	got, err := handlers{s}.ListPharmacistPosts(WithCaller(t.Context(), Caller{Session: Session{Actor: who}}), orgapi.ListPharmacistPostsRequestObject{})
	return *got.(*orgapi.ListPharmacistPosts200JSONResponse), err
}

func (s *Service) addPost(ctx context.Context, who db.Actor, form postForm) error {
	return s.savePost(ctx, who, form, postChange{})
}

func TestPharmacistPosts(t *testing.T) {
	s, owner := setup(t)
	exec(t, owner, pharmacists)
	d, me := days(t, owner), at(1, boss)
	wrong := func(err error) string {
		if code := said(err); !strings.HasPrefix(code, "invalid") {
			return code
		}
		var all []string
		if p, ok := errors.AsType[*problem.Problem](err); ok {
			for _, f := range p.Fields {
				all = append(all, f.Name)
			}
		}
		return strings.Join(all, " ")
	}
	is := func(what, want string, who db.Actor, f postForm) {
		t.Helper()
		if got := wrong(s.addPost(t.Context(), who, f)); got != want {
			t.Errorf("%s: %q, want %q", what, got, want)
		}
	}
	const ok = "<nil>"
	full := postForm{staff: second, replaces: pharm, kind: substitute, starts: d(1), ends: d(60), notified: d(0), ref: " จภก.  1 "}
	with := func(how func(*postForm)) postForm { f := full; how(&f); return f }

	is("SYS-04/S2 the kind and the days", "type startsOn endsOn notifiedOn", me, postForm{staff: pharm, kind: "x", starts: "2026-02-30", ends: "x", notified: "0001-01-01"})
	is("SYS-04/S2 nothing of a substitute", "endsOn notifiedOn replacesStaffId", me, postForm{staff: pharm, kind: substitute, starts: d(0)})
	is("SYS-04/S2 for themselves", "replacesStaffId", me, with(func(f *postForm) { f.replaces = second }))
	is("SYS-04/S2 in charge for somebody", "replacesStaffId", me, postForm{staff: pharm, replaces: helper, kind: inCharge, starts: d(0)})
	is("SYS-04/S2 told tomorrow", "notifiedOn", me, with(func(f *postForm) { f.starts, f.notified = d(5), d(1) }))
	is("SYS-04/S2 in charge and told tomorrow", "notifiedOn", me, postForm{staff: pharm, kind: inCharge, starts: d(5), notified: d(1)})
	is("SYS-04/S2 a long number", "noticeRef", me, with(func(f *postForm) { f.ref = strings.Repeat("ก", 101) }))
	for _, who := range []int64{0, helper, boss, far, gone, shut, 99} {
		is(fmt.Sprint("SYS-04/S3 not a pharmacist who works here: ", who), "staffId", me, postForm{staff: who, kind: inCharge, starts: d(0)})
		if who != 0 {
			is(fmt.Sprint("SYS-04/S3 for somebody who is none: ", who), "replacesStaffId", me, with(func(f *postForm) { f.replaces = who }))
		}
	}
	if got := rows(t, owner, "select count(*)::text from org.pharmacist_post"); got != "0" {
		t.Fatalf("SYS-04/S2 SYS-04/S3 %s were saved", got)
	}

	before := rows(t, owner, "select now()::text")
	is("SYS-04/S1 SYS-04/S4 since last year", ok, me, postForm{staff: pharm, kind: inCharge, starts: d(-400)})
	is("SYS-04/S5 sent again", ok, me, postForm{staff: pharm, kind: inCharge, starts: d(-400)})
	is("SYS-04/S5 another one meanwhile, for some days", ok, me, postForm{staff: second, kind: inCharge, starts: d(-3), ends: d(-1)})
	is("SYS-04/S5 the same person once more", ok, me, postForm{staff: second, kind: inCharge, starts: d(-2), ends: d(3)})
	is("SYS-04/S2 60 days with the first", ok, me, full)
	is("SYS-04/S5 sent again, with other spaces", ok, me, with(func(f *postForm) { f.ref = "จภก. 1" }))
	exec(t, owner, "update org.staff set active = false where id = 2")
	is("SYS-04/S3 for one who left and is in the list", ok, me, with(func(f *postForm) { f.ends = d(9) }))
	is("SYS-04/S3 in it and left", "staffId", me, postForm{staff: pharm, kind: inCharge, starts: d(0)})

	out, err := postsOf(t, s, me)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, p := range out.Posts {
		text, err := json.Marshal(p.Post)
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, fmt.Sprint(p.State, " ", p.Staff, " ", p.SavedBy, " ", string(text)))
	}
	want := []string{
		`later สมมติ เภสัชสอง สมมติ เจ้าของ {"endsOn":"` + d(9) + `","noticeRef":"จภก. 1","notifiedOn":"` + d(0) + `","replacesStaffId":2,"staffId":9,"startsOn":"` + d(1) + `","type":"substitute"}`,
		`later สมมติ เภสัชสอง สมมติ เจ้าของ {"endsOn":"` + d(60) + `","noticeRef":"จภก. 1","notifiedOn":"` + d(0) + `","replacesStaffId":2,"staffId":9,"startsOn":"` + d(1) + `","type":"substitute"}`,
		`now สมมติ เภสัชสอง สมมติ เจ้าของ {"endsOn":"` + d(3) + `","noticeRef":null,"notifiedOn":null,"replacesStaffId":null,"staffId":9,"startsOn":"` + d(-2) + `","type":"in_charge"}`,
		`over สมมติ เภสัชสอง สมมติ เจ้าของ {"endsOn":"` + d(-1) + `","noticeRef":null,"notifiedOn":null,"replacesStaffId":null,"staffId":9,"startsOn":"` + d(-3) + `","type":"in_charge"}`,
		`now สมมติ เภสัช สมมติ เจ้าของ {"endsOn":null,"noticeRef":null,"notifiedOn":null,"replacesStaffId":null,"staffId":2,"startsOn":"` + d(-400) + `","type":"in_charge"}`,
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("SYS-04/S1 got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if here := fmt.Sprint(out.Pharmacists); here != "[{9 สมมติ เภสัชสอง}]" || out.Posts[4].ReplacesStaff != nil || *out.Posts[0].ReplacesStaff != "สมมติ เภสัช" {
		t.Errorf("SYS-04/S3 who may be in one: %s", here)
	}
	if n := rows(t, owner, "select count(*)::text from org.pharmacist_post where created_at >= '"+before+"' and created_at <= now()"); n != "5" {
		t.Errorf("SYS-04/S4 %s have the time of the server", n)
	}

	trail := traceOf(t, s, me, about(orgapi.TraceKindStaff))
	for part, isIn := range map[string]bool{ // the page says "ไม่ทราบ" where a text has no value
		`"sentence":"บันทึกเภสัชกรผู้มีหน้าที่ปฏิบัติการหรือผู้แทน"`: true, `"name":"สมมติ เภสัชสอง"`: true, `{"after":"ผู้แทน","before":null,"isKept":true,"label":"ชนิด","type":"text"}`: true,
		`{"after":"สมมติ เภสัช","before":null,"isKept":true,"label":"แทนใคร","type":"text"}`: true, `"after":null,"before":null,"isKept":true,"label":"แทนใคร"`: false,
		`{"after":null,"before":null,"isKept":true,"label":"วันสิ้นสุด","type":"text"}`: true, `{"after":null,"before":null,"isKept":true,"label":"วันที่แจ้ง","type":"text"}`: true,
	} {
		if strings.Contains(trail, part) != isIn {
			t.Errorf("SYS-04/S7 %s: it should be there: %v\n%s", part, isIn, trail)
		}
	}
	for id, c := range map[int64]postChange{3: {reason: "สมมติ"}, 4: {reason: "สมมติ", cancels: true}} {
		c.of = id
		if err := s.savePost(t.Context(), me, postForm{staff: second, kind: inCharge, starts: d(-2), ends: d(2)}, c); err != nil {
			t.Fatal(err)
		}
	}
	done := strings.Split(rows(t, owner, "select distinct action from platform.audit_log where action <> '' order by 1"), "\n")
	if known := slices.DeleteFunc(slices.Sorted(maps.Keys(Sentences)), func(action string) bool { return !strings.HasPrefix(action, "pharmacist_post.") }); !slices.Equal(done, known) {
		t.Errorf("SYS-04/S7 actions %v, sentences for %v", done, known)
	}
	if log := rows(t, owner, "select l::text from platform.audit_log l"); strings.Contains(log, "จภก") {
		t.Error("SYS-04/S7 the number of the notice is in the audit log")
	}
}

func TestChangePosts(t *testing.T) {
	s, owner := setup(t)
	exec(t, owner, pharmacists)
	d, me := days(t, owner), at(1, boss)
	is := func(what, want string, err error) {
		t.Helper()
		if got := said(err); got != want {
			t.Errorf("%s: %q, want %q", what, got, want)
		}
	}
	const ok = "<nil>"
	as := func(who db.Actor) context.Context {
		return WithCaller(t.Context(), Caller{Session: Session{Actor: who}})
	}
	body := func(f postForm) orgapi.PharmacistPostInput {
		return orgapi.PharmacistPostInput{StaffId: f.staff, Type: orgapi.PharmacistPostType(f.kind), StartsOn: f.starts, EndsOn: orNil(f.ends), NotifiedOn: orNil(f.notified), NoticeRef: orNil(f.ref)}
	}
	add := func(f postForm, seen int64) error {
		_, err := handlers{s}.AddPharmacistPost(as(me), orgapi.AddPharmacistPostRequestObject{Params: orgapi.AddPharmacistPostParams{Seen: &seen}, Body: new(body(f))})
		return err
	}
	change := func(who db.Actor, id int64, f postForm, reason string) error {
		_, err := handlers{s}.ChangePharmacistPost(as(who), orgapi.ChangePharmacistPostRequestObject{Id: id, Body: &orgapi.PharmacistPostChange{Reason: reason, Details: body(f)}})
		return err
	}
	cancel := func(who db.Actor, id int64, reason string) error {
		_, err := handlers{s}.CancelPharmacistPost(as(who), orgapi.CancelPharmacistPostRequestObject{Id: id, Body: &orgapi.PharmacistPostCancel{Reason: reason}})
		return err
	}
	first := postForm{staff: pharm, kind: inCharge, starts: d(-30)}
	with := func(how func(*postForm)) postForm { f := first; how(&f); return f }
	ends := with(func(f *postForm) { f.ends = d(5) })
	is("a post", ok, s.addPost(t.Context(), me, first)) // 1
	kept := rows(t, owner, "select p::text from org.pharmacist_post p where id = 1")

	is("SYS-04/S20 without a reason", "invalid reason", change(me, 1, ends, " "))
	is("SYS-04/S20 a long reason", "invalid reason", change(me, 1, ends, strings.Repeat("ก", 201)))
	is("SYS-04/S21 without a reason", "invalid reason", cancel(me, 1, ""))
	is("SYS-04/S20 the rules hold", "invalid details.endsOn", change(me, 1, with(func(f *postForm) { f.ends = d(-31) }), "สมมติ"))
	is("SYS-04/S20 to somebody who is no pharmacist", "invalid details.staffId", change(me, 1, with(func(f *postForm) { f.staff = helper }), "สมมติ"))
	is("SYS-04/S20 as it is", ok, change(me, 1, first, "สมมติ"))
	is("SYS-04/S22 without the right", "forbidden", change(at(1, helper), 1, ends, "สมมติ"))
	is("SYS-04/S22 without the right", "forbidden", cancel(at(1, helper), 1, "สมมติ"))
	is("SYS-04/S22 of another shop", "not_found", change(at(2, both), 1, with(func(f *postForm) { f.staff = second }), "สมมติ"))
	is("SYS-04/S22 of another shop", "not_found", cancel(at(2, both), 1, "สมมติ"))
	for _, id := range []int64{99, 0, -1} {
		is(fmt.Sprint("SYS-04/S22 of nobody: ", id), "not_found", cancel(me, id, "สมมติ"))
		is(fmt.Sprint("SYS-04/S22 of nobody: ", id), "not_found", change(me, id, first, "สมมติ"))
	}
	if got := rows(t, owner, "select count(*)::text from org.pharmacist_post"); got != "1" {
		t.Fatalf("SYS-04/S20 SYS-04/S22 %s rows", got)
	}

	is("SYS-04/S20 with an end", ok, change(me, 1, ends, "ใส่วันสิ้นสุด  สมมติ")) // 2
	is("SYS-04/S20 sent again", ok, change(me, 1, ends, "ใส่วันสิ้นสุด สมมติ"))
	is("SYS-04/S22 changed by somebody else", "changed", change(at(1, both), 1, ends, "ใส่วันสิ้นสุด สมมติ"))
	is("SYS-04/S22 changed before", "changed", change(me, 1, first, "สมมติ"))
	is("SYS-04/S22 changed before", "changed", cancel(me, 1, "สมมติ"))
	is("SYS-04/S29 the new one sent again after somebody changed it", "ended", add(first, 0))
	is("SYS-04/S21 cancelled", ok, cancel(me, 2, "ผิดคน สมมติ")) // 3
	is("SYS-04/S21 sent again", ok, cancel(me, 2, "ผิดคน สมมติ"))
	is("SYS-04/S22 cancelled before", "changed", change(me, 2, first, "สมมติ"))
	is("SYS-04/S22 that is a cancellation", "changed", cancel(me, 3, "สมมติ"))
	is("SYS-04/S22 sent again after it was cancelled", "changed", change(me, 1, ends, "ใส่วันสิ้นสุด สมมติ"))
	is("SYS-04/S29 one like it was cancelled since", "ended", add(ends, 2))
	is("SYS-04/S21 the same one again, by who knows of the end", ok, add(first, 2)) // 4
	is("SYS-04/S29 and sent again", ok, add(first, 2))
	if got := rows(t, owner, "select p::text from org.pharmacist_post p where id = 1"); got != kept {
		t.Errorf("SYS-04/S20 the first one is %s, and was %s", got, kept)
	}
	out, err := postsOf(t, s, me)
	if err != nil {
		t.Fatal(err)
	}
	got := map[int64]string{}
	for _, p := range out.Posts {
		of, reason := int64(0), ""
		if p.ReplacesId != nil {
			of, reason = *p.ReplacesId, *p.Reason
		}
		got[p.Id] = fmt.Sprint(p.State, " ", of, " ", reason)
		if p.SavedAt.IsZero() || p.SavedBy != "สมมติ เจ้าของ" {
			t.Errorf("SYS-04/S24 %d was saved by %s at %v", p.Id, p.SavedBy, p.SavedAt)
		}
	}
	if want := (map[int64]string{1: "replaced 0 ", 2: "replaced 1 ใส่วันสิ้นสุด สมมติ", 3: "cancelled 2 ผิดคน สมมติ", 4: "now 0 "}); !maps.Equal(got, want) {
		t.Errorf("SYS-04/S24 got %v, want %v", got, want)
	}

	exec(t, owner, "update org.staff set active = false where id = 2")
	is("SYS-04/S23 left, and would go on", "invalid details.staffId", change(me, 4, with(func(f *postForm) { f.notified = d(-31) }), "สมมติ"))
	is("SYS-04/S23 left, until tomorrow", "invalid details.staffId", change(me, 4, with(func(f *postForm) { f.ends = d(1) }), "สมมติ"))
	is("SYS-04/S23 left, until today", ok, change(me, 4, with(func(f *postForm) { f.ends = d(0) }), "ลาออก สมมติ")) // 5
	is("SYS-04/S23 left, and cancelled", ok, cancel(me, 5, "สมมติ"))
	exec(t, owner, "update org.staff set active = true where id = 2")

	is("another one", ok, add(first, 6)) // 7
	if err := meanwhile(t, owner, `select from org.shop where id = 1 for no key update; insert into org.pharmacist_post (shop_id, staff_id, type, starts_on, replaces_id, is_cancelled, reason, created_by)
		values (1, 2, 'in_charge', org.today() - 30, 7, true, 'สมมติ', 5)`, func() error { return change(me, 7, ends, "สมมติ") }); said(err) != "changed" {
		t.Errorf("SYS-04/S22 cancelled at the same moment: %v", err)
	}

	is("one with an end", ok, add(ends, 8))  // 9
	is("and one without", ok, add(first, 8)) // 10
	is("SYS-04/S20 as another one that counts, but for the notice", "invalid details.staffId", change(me, 10, with(func(f *postForm) { f.ends, f.notified = d(5), d(-31) }), "สมมติ"))

	trail := traceOf(t, s, me, about(orgapi.TraceKindStaff))
	for _, part := range []string{`{"reason":"ใส่วันสิ้นสุด สมมติ","sentence":"` + Sentences[postChanged] + `"}`, `{"reason":"ผิดคน สมมติ","sentence":"` + Sentences[postCancelled] + `"}`,
		`{"after":"true","before":null,"isKept":true,"label":"ยกเลิก","type":"yesNo"}`} {
		if !strings.Contains(trail, part) {
			t.Errorf("SYS-04/S25 %s is not in\n%s", part, trail)
		}
	}
	saved := out.Posts[slices.IndexFunc(out.Posts, func(p orgapi.PharmacistPost) bool { return p.Id == 1 })].SavedAt.Format(time.RFC3339)
	if !strings.Contains(trail, `{"after":"`+saved+`","before":null,"isKept":true,"label":"แทนรายการที่บันทึกเมื่อ","type":"time"}`) {
		t.Errorf("SYS-04/S25 what was replaced is not from %s in\n%s", saved, trail)
	}
	if n := strings.Count(trail, "แทนรายการที่บันทึกเมื่อ"); n != 4 || strings.Contains(trail, `"after":"false","before":null,"isKept":true,"label":"ยกเลิก"`) {
		t.Errorf("SYS-04/S25 %d of 4 replace one, or a new one says that it is not cancelled:\n%s", n, trail)
	}
}

func TestWhoMayRecordPosts(t *testing.T) {
	s, owner := setup(t)
	exec(t, owner, pharmacists)
	d := days(t, owner)
	f := postForm{staff: second, kind: inCharge, starts: d(0)}
	if err := s.addPost(t.Context(), at(1, boss), f); err != nil {
		t.Fatal(err)
	}
	try := func(who db.Actor) string {
		out, err := postsOf(t, s, who)
		return fmt.Sprint(len(out.Posts), said(err), " ", said(s.addPost(t.Context(), who, f)))
	}
	// The guard asked before this. Shop 2 is of the same legal entity, and shop 3 of another, where the pharmacist does not work.
	for who, want := range map[db.Actor]string{at(1, pharm): "0forbidden forbidden", at(1, helper): "0forbidden forbidden", at(1, manager): "0forbidden forbidden", at(1, other): "0forbidden forbidden",
		at(3, other): "0<nil> invalid staffId", at(2, both): "0<nil> <nil>", at(1, both): "1<nil> <nil>"} {
		if got := try(who); got != want {
			t.Errorf("SYS-04/S6 %d in shop %d: %s, want %s", who.Staff, who.Shop, got, want)
		}
	}
	exec(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 5, 'record-duty-pharmacists', false), (1, 3, 'record-duty-pharmacists', true)")
	if a, b := try(at(1, both)), try(at(1, helper)); a != "0forbidden forbidden" || b != "1<nil> <nil>" {
		t.Errorf("SYS-04/S6 the right was taken: %s, and given: %s", a, b)
	}
	if err := meanwhile(t, owner, "select from org.staff where id = 9 for no key update; update org.staff set active = false where id = 9", func() error {
		return s.addPost(t.Context(), at(1, boss), postForm{staff: second, kind: inCharge, starts: d(1)})
	}); said(err) != "invalid staffId" {
		t.Errorf("SYS-04/S3 closed at the same moment: %v", err)
	}

	for sql, want := range map[string]string{
		"update org.pharmacist_post set ends_on = starts_on": "permission denied",
		"delete from org.pharmacist_post":                    "permission denied",
		"insert into org.pharmacist_post (staff_id, type, starts_on, created_at) values (9, 'in_charge', '2026-01-01', '2026-01-01')":                          "permission denied",
		"insert into org.pharmacist_post (shop_id, staff_id, type, starts_on) values (2, 9, 'in_charge', '2026-01-01')":                                        "permission denied",
		"insert into org.pharmacist_post (staff_id, type, starts_on, replaces_staff_id) values (9, 'in_charge', '2026-01-01', 2)":                              "pharmacist_post_substitute",
		"insert into org.pharmacist_post (staff_id, type, starts_on, ends_on, notified_on) values (9, 'substitute', '2026-01-02', '2026-01-02', '2026-01-01')": "pharmacist_post_substitute",
	} {
		if err := asServer(t, s, sql); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("SYS-04/S7 %s: %v", sql, err)
		}
	}
	for _, sql := range []string{"update org.pharmacist_post set ends_on = starts_on", "delete from org.pharmacist_post"} {
		if _, err := owner.Exec(t.Context(), sql); db.Violated(err) != "pharmacist_post_stays" {
			t.Errorf("SYS-04/S7 the owner of the tables, %s: %v", sql, err)
		}
	}
}

// The device goes by packages/rules, which reads the same file (posts.test.ts).
func TestPostHoldsAsOnTheDevice(t *testing.T) {
	text, err := os.ReadFile("../../../test/cases/pharmacist-posts.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Cases []struct {
			Name string
			Post struct {
				Type, StartsOn     string
				EndsOn, NotifiedOn *string
			}
			Holds, Not, Wrong []string
		}
	}
	if err := json.Unmarshal(text, &file); err != nil || len(file.Cases) == 0 {
		t.Fatal(err, len(file.Cases))
	}
	_, owner := setup(t)
	for _, c := range file.Cases {
		in := orgapi.PharmacistPostInput{StaffId: pharm, Type: orgapi.PharmacistPostType(c.Post.Type), StartsOn: c.Post.StartsOn, EndsOn: c.Post.EndsOn, NotifiedOn: c.Post.NotifiedOn}
		if c.Post.Type == substitute {
			in.ReplacesStaffId = new(boss)
		}
		f := postOf(in)
		var wrong []string
		for _, one := range f.clean("2399-12-31") {
			wrong = append(wrong, one.Name)
		}
		if fmt.Sprint(wrong) != fmt.Sprint(c.Wrong) {
			t.Errorf("SYS-04/S8 %s: wrong %v, want %v", c.Name, wrong, c.Wrong)
		}
		_, err := owner.Exec(t.Context(), "insert into org.pharmacist_post (shop_id, staff_id, type, replaces_staff_id, starts_on, ends_on, notified_on, created_by) values (1, 2, $1, $5, $2::text::date, $3::text::date, $4::text::date, 1)",
			c.Post.Type, c.Post.StartsOn, c.Post.EndsOn, c.Post.NotifiedOn, in.ReplacesStaffId)
		if (err == nil) != (len(c.Wrong) == 0) {
			t.Errorf("SYS-04/S8 %s: the database says %v", c.Name, err)
		}
		for want, all := range map[bool][]string{true: c.Holds, false: c.Not} {
			for _, day := range all {
				if got := len(wrong) == 0 && f.holds(day); got != want {
					t.Errorf("SYS-04/S8 %s: on %s %v", c.Name, day, got)
				}
			}
		}
		if len(wrong) == 0 && !f.holds(f.starts) {
			t.Errorf("SYS-04/S8 %s: it was saved and does not hold on its first day", c.Name)
		}
	}
}

func TestPostsForADevice(t *testing.T) {
	s, owner, at, _ := tills(t)
	exec(t, owner, pharmacists)
	d := days(t, owner)
	add := func(shop int64, more string) string {
		return "insert into org.pharmacist_post (shop_id, created_by, staff_id, type, starts_on, ends_on, replaces_staff_id, notified_on, replaces_id, is_cancelled, reason) values (" + fmt.Sprint(shop) + ", 1, " + more + ");"
	}
	exec(t, owner, add(1, "2, 'in_charge', org.today() - 9, null, null, null, null, false, null")+ // 1
		add(1, "9, 'substitute', org.today() + 7, org.today() + 8, 2, org.today(), null, false, null")+ // 2, on the last day of the data
		add(1, "9, 'in_charge', org.today() + 8, null, null, null, null, false, null")+ // 3, after it
		add(1, "9, 'in_charge', org.today() - 9, org.today() - 1, null, null, null, false, null")+ // 4, over
		add(1, "9, 'in_charge', org.today() - 5, null, null, null, null, false, null")+ // 5, which 6 took the place of
		add(1, "9, 'in_charge', org.today() - 5, org.today(), null, null, 5, false, 'สมมติ'")+
		add(1, "9, 'in_charge', org.today() - 4, null, null, null, null, false, null")+ // 7, which 8 cancelled
		add(1, "9, 'in_charge', org.today() - 4, null, null, null, 7, true, 'สมมติ'")+
		add(1, "11, 'in_charge', org.today() - 4, null, null, null, null, false, null")+ // 9 and 10 do not work here any more
		add(1, "12, 'in_charge', org.today() - 4, null, null, null, null, false, null")+
		add(2, "9, 'in_charge', org.today() - 1, null, null, null, null, false, null")) // 11
	posts := func(who db.Actor) string {
		t.Helper()
		text, err := json.Marshal(offline(t, s, who).Posts)
		if err != nil {
			t.Fatal(err)
		}
		return string(text)
	}
	charge := `{"endsOn":null,"notifiedOn":null,"staffId":2,"startsOn":"` + d(-9) + `","type":"in_charge"}`
	others := `{"endsOn":"` + d(8) + `","notifiedOn":"` + d(0) + `","staffId":9,"startsOn":"` + d(7) + `","type":"substitute"},{"endsOn":"` + d(0) + `","notifiedOn":null,"staffId":9,"startsOn":"` + d(-5) + `","type":"in_charge"}`
	if got, want := posts(at[1]), "["+others+","+charge+"]"; got != want {
		t.Errorf("SYS-04/S9 SYS-04/S24 got %s\nwant %s", got, want)
	}
	if got, want := posts(at[2]), `[{"endsOn":null,"notifiedOn":null,"staffId":9,"startsOn":"`+d(-1)+`","type":"in_charge"}]`; got != want {
		t.Errorf("SYS-04/S9 another shop: %s, want %s", got, want)
	}
	if got := posts(at[3]); got != "[]" {
		t.Errorf("SYS-04/S9 another legal entity: %s", got)
	}
	for how, sql := range map[string][2]string{
		"left":         {"update org.staff_shop set valid_until = org.today() - 1 where staff_id = 2", "update org.staff_shop set valid_until = null where staff_id = 2"},
		"closed":       {"update org.staff set active = false where id = 2", "update org.staff set active = true where id = 2"},
		"another role": {"update org.staff_shop set role = 'assistant' where staff_id = 2", "update org.staff_shop set role = 'pharmacist' where staff_id = 2"},
	} {
		exec(t, owner, sql[0])
		if got := posts(at[1]); got != "["+others+"]" {
			t.Errorf("SYS-04/S10 %s: %s", how, got)
		}
		if out, err := postsOf(t, s, at[1]); err != nil || len(out.Posts) != 10 {
			t.Errorf("SYS-04/S10 %s: %d are in the list, %v", how, len(out.Posts), err)
		}
		exec(t, owner, sql[1])
	}
}
