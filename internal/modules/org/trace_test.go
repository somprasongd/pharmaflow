package org

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

var clock = regexp.MustCompile(`"at":"[^"]+",?`)

// traceOf is what the API answers, one line for each save and without the time.
func traceOf(t *testing.T, s *Service, who db.Actor, p orgapi.ListTraceParams) string {
	t.Helper()
	out, err := s.trace(t.Context(), who, p)
	if err != nil {
		t.Fatal(err)
	}
	var all []string
	for _, one := range out.Saves {
		text, err := json.Marshal(one)
		if err != nil {
			t.Fatal(err)
		}
		all = append(all, clock.ReplaceAllString(string(text), ""))
	}
	return strings.Join(all, "\n")
}

func about(kind orgapi.TraceKind) orgapi.ListTraceParams { return orgapi.ListTraceParams{About: &kind} }

func TestTraceOfAShop(t *testing.T) {
	s, owner, first, second := shopWithTwoTills(t)
	who := on(1, boss, 1)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(set(t, s, who, "theme", "pandan"))
	must(editShop(t, s, who, func(f *shopForm) { f.Phone, f.Name = ptr("02-000-0000"), "one" }))
	must(change(t, s, who, helper, func(f *staffForm) {
		f.name = "สมมติ ชื่อใหม่"
		until("2099-12-31")(f)
		rights(true, "refund")(f)
	}))
	must(s.signOut(t.Context(), device(t, s, second), second, "owner-1", phrase))
	must(dbtest.Write(t, s.db, db.Actor{Shop: 1, Job: "made-up"}, func(ctx context.Context, tx *db.Tx) error {
		return audit.Event(ctx, tx, pauseLifted, "สมมติ เหตุผล", audit.Row{Table: "org.staff", ID: pharm})
	}))
	const none = `"reason":null`
	want := strings.Join([]string{
		`{"device":null,"did":[{"reason":"สมมติ เหตุผล","sentence":"ปลดพักหลังใส่ PIN ผิดหลายครั้ง"}],"isSystem":true,"moreRows":0,"rows":[{"change":"event","fields":[],"kind":"staff","label":"พนักงาน","name":"สมมติ เภสัช"}],"who":null}`,
		`{"device":"หลังร้าน","did":[{` + none + `,"sentence":"ให้เครื่องออกจากการเข้าใช้"}],"isSystem":false,"moreRows":0,"rows":[{"change":"update","fields":[{"after":null,"before":null,"isKept":false,"label":"ออกเมื่อ","type":"time"},{"after":null,"before":null,"isKept":false,"label":"คนที่ให้ออก","type":"text"}],"kind":"device","label":"การเข้าใช้ของเครื่อง","name":"หลังร้าน"}],"who":"สมมติ เจ้าของ"}`,
		`{"device":"หน้าร้าน","did":[{` + none + `,"sentence":"แก้ข้อมูล บทบาท หรือสิทธิ์ของพนักงาน"}],"isSystem":false,"moreRows":0,"rows":[{"change":"update","fields":[{"after":"2099-12-31","before":null,"isKept":true,"label":"วันสุดท้าย","type":"day"}],"kind":"staff","label":"บทบาทในสาขานี้","name":"สมมติ ชื่อใหม่"},{"change":"insert","fields":[{"after":"refund","before":null,"isKept":true,"label":"สิทธิ์","type":"right"},{"after":"true","before":null,"isKept":true,"label":"ให้ทำได้","type":"yesNo"}],"kind":"staff","label":"สิทธิ์ที่ตั้งให้รายคน","name":"สมมติ ชื่อใหม่"}],"who":"สมมติ เจ้าของ"}`,
		`{"device":"หน้าร้าน","did":[{` + none + `,"sentence":"แก้ข้อมูลร้าน"}],"isSystem":false,"moreRows":0,"rows":[{"change":"update","fields":[{"after":"02-000-0000","before":null,"isKept":true,"label":"โทรศัพท์","type":"text"}],"kind":"shop","label":"ข้อมูลร้าน","name":null}],"who":"สมมติ เจ้าของ"}`,
		`{"device":"หน้าร้าน","did":[{` + none + `,"sentence":"เปลี่ยนธีมสีของร้าน"}],"isSystem":false,"moreRows":0,"rows":[{"change":"insert","fields":[{"after":"pandan","before":null,"isKept":true,"label":"ค่าที่ตั้ง","type":"setting"}],"kind":"settings","label":"ค่าตั้งของร้าน","name":null}],"who":"สมมติ เจ้าของ"}`,
	}, "\n")
	if got := traceOf(t, s, who, orgapi.ListTraceParams{}); got != want {
		t.Errorf("SYS-06/S36 got\n%s\nwant\n%s", got, want)
	}
	if got := traceOf(t, s, on(3, other, 3), orgapi.ListTraceParams{}); got != "" {
		t.Errorf("SYS-06/S26 the other shop reads %s", got)
	}
	lines := strings.Split(want, "\n")
	for kind, want := range map[orgapi.TraceKind][]string{orgapi.TraceKindShop: lines[3:4], orgapi.TraceKindSettings: lines[4:], orgapi.TraceKindDevice: lines[1:2], orgapi.TraceKindStaff: {lines[0], lines[2]}} {
		if got := traceOf(t, s, who, about(kind)); got != strings.Join(want, "\n") {
			t.Errorf("SYS-06/S32 %s: %s", kind, got)
		}
	}
	wrong := orgapi.TraceKind("payroll")
	if _, err := s.trace(t.Context(), who, orgapi.ListTraceParams{About: &wrong}); said(err) != "invalid about" {
		t.Errorf("SYS-06/S36 %v", err)
	}
	if _, err := s.trace(t.Context(), who, orgapi.ListTraceParams{Page: ptr("1")}); said(err) != "invalid page" {
		t.Errorf("SYS-06/S31 %v", err)
	}

	_, err := s.revokeDevice(t.Context(), Session{Actor: who}, first, 2, "หายสมมติ", "owner-1", phrase)
	must(err)
	got, _, _ := strings.Cut(traceOf(t, s, who, about(orgapi.TraceKindDevice)), "\n")
	if !strings.Contains(got, `{"after":null,"before":null,"isKept":false,"label":"คนที่เพิกถอน","type":"text"}`) || strings.Count(got, "หายสมมติ") != 1 || strings.Count(got, `"label"`) != 3 {
		t.Errorf("SYS-06/S36 a revoked device: %s", got)
	}

	signIn(t, s, "", form1(func(f *deviceForm) { f.name = ptr("เครื่องสาม") }))
	if got, _, _ := strings.Cut(traceOf(t, s, who, about(orgapi.TraceKindDevice)), "\n"); !strings.Contains(got, `{"after":"สมมติ เจ้าของ","before":null,"isKept":true,"label":"เข้าใช้ด้วยบัญชีของ","type":"text"}`) {
		t.Errorf("SYS-06/S36 the name of a person, not the number: %s", got)
	}

	// Numbers that are nowhere else, to look for in the answer.
	exec(t, owner, "update platform.audit_log set write_id = write_id + 7770000; alter table platform.audit_log alter column id restart with 8880000; alter table org.staff_permission alter column id restart with 9990000")
	must(change(t, s, who, helper, rights(true, "refund", "sell")))
	out, err := s.trace(t.Context(), who, orgapi.ListTraceParams{})
	text, _ := json.Marshal(out)
	if err != nil || len(out.Saves) != 8 || regexp.MustCompile(`777\d{4}|888\d{4}|999\d{4}`).Match(clock.ReplaceAll(text, nil)) {
		t.Errorf("SYS-06/S36 a number of the database is in %s %v", text, err)
	}

	// Nothing says of whom the row was once it is gone. Nobody guesses.
	must(change(t, s, who, helper, func(f *staffForm) { f.changes = nil }))
	exec(t, owner, "update platform.audit_log set before = before - 'staff_id' where change = 'delete'")
	if got, _, _ := strings.Cut(traceOf(t, s, who, orgapi.ListTraceParams{}), "\n"); !strings.Contains(got, `"name":null}`) {
		t.Errorf("SYS-06/S36 a row that is gone: %s", got)
	}
}

func TestTraceOfAFile(t *testing.T) {
	s, owner := setup(t)
	exec(t, owner, `begin; select set_config('pf.action', 'details.shop_changed', true), set_config('pf.staff_id', '1', true);
		update org.shop set phone = '02' where id = 1;
		insert into platform.file_object (organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size) values (1, 1, 1, 'logo', repeat('a', 64), 'image/png', 1); commit`)
	if n := rows(t, owner, "select count(*)::text from platform.audit_log where shop_id = 1 and entity in ('org.shop', 'platform.file_object')"); n != "2" {
		t.Fatalf("SYS-06/S35 %s entries, so this proves nothing", n)
	}
	if got := traceOf(t, s, at(1, boss), orgapi.ListTraceParams{}); got != "" {
		t.Errorf("SYS-06/S35 %s", got)
	}
}

func TestFirstShopIsInItsTrace(t *testing.T) {
	d := dbtest.New(t)
	s := New(db.New(d.App))
	if _, err := s.CreateFirstShop(t.Context(), FirstShop{"กลุ่มสมมติ", "บริษัทสมมติ", "ร้านสมมติ", "สมมติ เจ้าของ", "made-up", phrase}); err != nil {
		t.Fatal(err)
	}
	got := traceOf(t, s, at(1, boss), orgapi.ListTraceParams{})
	if !strings.Contains(got, `"ร้านสมมติ"`) || !strings.Contains(got, `"after":"owner"`) || strings.Count(got, `"change"`) != 2 {
		t.Errorf("SYS-06/S36 the shop and its owner: %s", got)
	}
	for _, private := range []string{"กลุ่มร้าน", "กลุ่มสมมติ", "นิติบุคคล", "บริษัทสมมติ", "บัญชี", "made-up"} {
		if strings.Contains(got, private) {
			t.Errorf("SYS-06/S26 %q of the group or legal entity is in %s", private, got)
		}
	}
}

func TestWhoReadsTheTrace(t *testing.T) {
	s, owner := setup(t)
	read := func(who db.Actor) string {
		out, err := s.trace(t.Context(), who, orgapi.ListTraceParams{})
		return said(err) + fmt.Sprint(len(out.Saves))
	}
	// Nobody checked anything before this: only the transaction does.
	for id, want := range map[int64]string{boss: "<nil>0", both: "<nil>0", manager: "<nil>0", pharm: "forbidden0", helper: "forbidden0", books: "forbidden0", floats: "forbidden0", other: "forbidden0"} {
		if got := read(at(1, id)); got != want {
			t.Errorf("SYS-06/S25 %d: %s, want %s", id, got, want)
		}
	}
	exec(t, owner, "delete from org.staff_permission where staff_id = 8; update org.staff_shop set valid_until = org.today() - 1 where staff_id = 5 and shop_id = 1")
	if a, b := read(at(1, manager)), read(at(1, both)); a != "forbidden0" || b != "forbidden0" {
		t.Errorf("SYS-06/S25 the right was taken away: %s, the last day was yesterday: %s", a, b)
	}
	exec(t, owner, "update org.staff set active = false where id = 8")
	if got := read(at(1, manager)); got != "signed_out0" {
		t.Errorf("SYS-06/S25 closed: %s", got)
	}
}

// undecidedInTrace says what is missing in traced and notInTrace, and what is there and does not exist.
func undecidedInTrace(t *testing.T, owner *pgxpool.Pool) (wrong []string) {
	t.Helper()
	now := strings.Split(rows(t, owner, tracedNow), "\n")
	decided := map[string]bool{}
	for one := range notInTrace {
		decided[one] = true
	}
	for table, about := range traced {
		decided[table] = true
		for _, f := range about.fields {
			decided[table+"."+f.column] = true
		}
	}
	for _, one := range now {
		if parts := strings.Split(one, "."); !decided[one] && (len(parts) == 2 || notInTrace[parts[0]+"."+parts[1]] == "") {
			wrong = append(wrong, one)
		}
	}
	for one := range decided {
		if !slices.Contains(now, one) {
			wrong = append(wrong, one+" is gone")
		}
	}
	return wrong
}

func TestEveryColumnIsDecided(t *testing.T) {
	_, owner := setup(t)
	if wrong := undecidedInTrace(t, owner); len(wrong) != 0 {
		t.Errorf("SYS-06/S29 write each in traced in trace.go, with a label, or in notInTrace in exceptions_test.go, with the reason: %q", wrong)
	}
	for table, about := range traced {
		private := regexp.MustCompile(`^(customer|care|payroll)\.`).MatchString(table)
		if private || !about.kind.Valid() || about.label == "" || notInTrace[table] != "" || slices.ContainsFunc(about.fields, func(f tracedField) bool { return f.label == "" || notInTrace[table+"."+f.column] != "" }) {
			t.Errorf("SYS-06/S29 %s may not be there, or has no label, or is in both lists", table)
		}
	}
	exec(t, owner, `alter table org.device add column made_up text;
		create table stock.made_up (shop_id bigint, id bigint); create trigger trace after insert or update or delete on stock.made_up for each row execute function platform.trace();
		alter table org.shop_setting rename column value to made_up`)
	wrong := undecidedInTrace(t, owner)
	slices.Sort(wrong)
	if want := []string{"org.device.made_up", "org.shop_setting.made_up", "org.shop_setting.value is gone", "stock.made_up"}; !slices.Equal(wrong, want) {
		t.Errorf("SYS-06/S29 got %q, want %q", wrong, want)
	}
}

func TestTraceOfAReturn(t *testing.T) {
	n := names{people: map[int64]string{3: "สมมติ สาม"}}
	said := func(staff int64, by, amount *string) string {
		row := n.row(audit.Entry{Change: "insert", Row: audit.Row{Table: "sale.sale_return", ID: 1}, After: audit.Values{"sale_id": new("1"), "n": new("1"), "amount": amount, "is_void": new("false"), "returned_by": by}}, staff)
		labels := []string{}
		for _, f := range row.Fields {
			if f.After == nil {
				f.After = new("-") // the page says that nobody knows
			}
			labels = append(labels, f.Label+" "+*f.After)
		}
		return strings.Join(labels, ", ")
	}
	const all = "เลขภายในของบิล 1, ลำดับใบคืนของบิล 1, คืนเงิน 10.00 บาท, ยกเลิกทั้งบิล false"
	if got := said(1, nil, new("1000")); got != all {
		t.Errorf("BIL-03/S67 with the server it says nothing more: %s", got)
	}
	if got := said(0, new("3"), new("1000")); got != all+", คนที่คืนตอนไม่มีเซิร์ฟเวอร์ สมมติ สาม" {
		t.Errorf("BIL-03/S67 %s", got)
	}
	if got := said(0, nil, nil); got != strings.Replace(all, "10.00 บาท", "-", 1)+", คนที่คืนตอนไม่มีเซิร์ฟเวอร์ -" {
		t.Errorf("BIL-03/S67 nobody knows who, or how much: %s", got)
	}
	gone := n.row(audit.Entry{Change: "delete", Row: audit.Row{Table: "sale.sale_return", ID: 1}, Before: audit.Values{"returned_by": new("3")}}, 1)
	if len(gone.Fields) != 1 || *gone.Fields[0].Before != "สมมติ สาม" {
		t.Errorf("BIL-03/S67 a row that is gone: %v", gone.Fields)
	}
}

func TestTraceOfWhoSawALabel(t *testing.T) {
	s, owner := setup(t)
	saw := func(table string, id int64) {
		t.Helper()
		if err := dbtest.Write(t, s.db, at(1, boss), func(ctx context.Context, tx *db.Tx) error {
			return audit.Event(ctx, tx, labelSeen, "", audit.Row{Table: table, ID: id})
		}); err != nil {
			t.Fatal(err)
		}
	}
	saw("sale.sale", 57)
	saw("sale.sale_sent", 8)
	const one = `{"device":null,"did":[{"reason":null,"sentence":"เปิดดูฉลากที่มีชื่อหรืออายุผู้รับยา"}],"isSystem":false,"moreRows":0,"rows":[{"change":"event","fields":[{"after":"%s","before":null,"isKept":true,"label":"%s","type":"text"}],"kind":"bill","label":"%s","name":null}],"who":"สมมติ เจ้าของ"}`
	want := fmt.Sprintf(one, "8", "เลขภายใน", "ของที่เครื่องส่งมาและยังไม่เป็นบิล") + "\n" + fmt.Sprintf(one, "57", "เลขภายในของบิล", "บิล")
	for what, asks := range map[string]orgapi.ListTraceParams{"everything": {}, "of bills": about(orgapi.TraceKindBill)} {
		if got := traceOf(t, s, at(1, boss), asks); got != want {
			t.Errorf("LBL-04/S38 %s: %s, want %s", what, got, want)
		}
	}
	exec(t, owner, "update org.staff set sales_scope = 'own' where id = 1")
	if got := traceOf(t, s, at(1, boss), orgapi.ListTraceParams{}); got != "" {
		t.Errorf("LBL-04/S38 who cannot open every bill: %s", got)
	}
}
