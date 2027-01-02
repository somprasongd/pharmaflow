package customer

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// A device of shop 1, which nobody unlocked.
var till = db.Actor{Shop: 1, Device: 1}

// fromDevice is what a device sends: with a phone unless it is empty, and added by staff unless that is 0.
func fromDevice(t *testing.T, n int, name, phone string, staff int64) string {
	t.Helper()
	all := map[string]any{"key": key(n), "name": name, "phone": nil, "staffId": nil, "at": "2026-12-31T23:30:00+07:00"}
	if phone != "" {
		all["phone"] = phone
	}
	if staff != 0 {
		all["staffId"] = staff
	}
	text, err := json.Marshal(all)
	if err != nil {
		t.Fatal(err)
	}
	return string(text)
}

func (s *Service) takes(t *testing.T, who db.Actor, texts ...string) string {
	t.Helper()
	all, err := s.addFromTill(t.Context(), who, texts)
	if err != nil {
		t.Fatal(err)
	}
	return strings.Trim(fmt.Sprint(all), "[]")
}

const (
	kept = `select concat_ws(' ', right(key::text, 1), name, coalesce(phone, '-'), version, legal_entity_id, created_shop_id, device_id) from customer.customer order by key, id`
	whom = `select concat_ws(' ', right(key::text, 1), coalesce(created_by::text, '-'), coalesce(said_by::text, '-'), coalesce(to_char(said_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI'), '-')) from customer.customer order by key, id`
)

func TestTakeFromTill(t *testing.T) {
	s, owner := setup(t)
	some := []string{fromDevice(t, 1, " ลูกค้าสมมติ  ก ", "+66 80-000-0001", 1), fromDevice(t, 2, "ลูกค้าสมมติ ข", "", 1)}
	const all = "1 ลูกค้าสมมติ ก 0800000001 1 1 1 1, 2 ลูกค้าสมมติ ข - 1 1 1 1"
	equal(t, "CUS-02/S40", s.takes(t, till, some...), "ok ok")
	equal(t, "CUS-02/S40", rows(t, owner, kept), all)
	equal(t, "CUS-02/S40 the legal entity may use them", rows(t, owner, "select count(*)::text from customer.customer_access where legal_entity_id = 1 and revoked_at is null"), "2")
	equal(t, "CUS-02/S40 everybody finds one", s.finds(t, branch, "0800000001"), "ลูกค้าสมมติ ก 0001")

	entries := rows(t, owner, "select count(*)::text from platform.audit_log")
	equal(t, "CUS-02/S40 sent again, with one twice", s.takes(t, till, some[1], some[0], some[0]), "ok ok ok")
	equal(t, "CUS-02/S40 sent again", rows(t, owner, kept), all)
	equal(t, "CUS-02/S40 and nothing was done", rows(t, owner, "select count(*)::text from platform.audit_log"), entries)
}

func TestTakeTheSameAtOnce(t *testing.T) {
	s, owner := setup(t)
	for n, want := range map[int]string{1: "ok", 2: "other"} {
		name := map[int]string{1: "ลูกค้าสมมติ ก", 2: "ลูกค้าสมมติ อื่น"}[n]
		err := dbtest.Meanwhile(t, owner, `with c as (insert into customer.customer (legal_entity_id, key, name, created_shop_id, device_id) values (1, '`+key(n).String()+`', '`+name+`', 1, 1) returning id)
			insert into customer.customer_access (legal_entity_id, customer_id, owner_entity_id) select 1, id, 1 from c`, func() error {
			all, err := s.addFromTill(t.Context(), till, []string{fromDevice(t, n, "ลูกค้าสมมติ ก", "", 1)})
			equal(t, "CUS-02/S40 CUS-02/S41 two requests at once", all, "["+want+"]")
			return err
		})
		equal(t, "CUS-02/S40 two requests at once", err, nil)
	}
	equal(t, "CUS-02/S40 one file each", rows(t, owner, kept), "1 ลูกค้าสมมติ ก - 1 1 1 1, 2 ลูกค้าสมมติ อื่น - 1 1 1 1")
}

func TestTakeAgainAfterAChange(t *testing.T) {
	s, owner := merging(t)
	first, second := fromDevice(t, 4, "ลูกค้าสมมติ ง", "0000000004", 1), fromDevice(t, 5, "ลูกค้าสมมติ จ", "", 1)
	equal(t, "CUS-02/S41", s.takes(t, till, first, second), "ok ok")
	// Twice, so what came first is not what was there just before.
	equal(t, "CUS-02/S41", s.changes(t, here, 4, changed(1, "ลูกค้าสมมติ ใหม่", "0000000005"))+s.changes(t, here, 4, changed(2, "ลูกค้าสมมติ ใหม่กว่า")), "")
	_, got := s.asks(t, pharmacist, 5, 1, s.seen(t, 5, 1))
	equal(t, "CUS-02/S41 merged", got, "")
	_, got = s.asks(t, pharmacist, 4, 1, s.seen(t, 4, 1))
	equal(t, "CUS-02/S41 changed and merged", got, "")

	const now = `select (select string_agg(c::text, ' ' order by c.id) from customer.customer c) || (select string_agg(m::text, ' ' order by m.id) from customer.customer_merge m) || (select string_agg(h::text, ' ' order by h.id) from customer.customer_change h)`
	before := rows(t, owner, now)
	equal(t, "CUS-02/S41 as it came first", s.takes(t, till, first, second), "ok ok")
	equal(t, "CUS-02/S41 as it is now", s.takes(t, till, fromDevice(t, 4, "ลูกค้าสมมติ ใหม่กว่า", "", 1)), "ok")
	for what, other := range map[string]string{
		"another name":  fromDevice(t, 5, "ลูกค้าสมมติ ฮ", "", 1),
		"a phone":       fromDevice(t, 5, "ลูกค้าสมมติ จ", "0000000009", 1),
		"no phone":      fromDevice(t, 4, "ลูกค้าสมมติ ง", "", 1),
		"of one before": fromDevice(t, 4, "ลูกค้าสมมติ ใหม่", "0000000005", 1),
	} {
		equal(t, "CUS-02/S41 "+what, s.takes(t, till, other), "other")
	}
	equal(t, "CUS-02/S41 nothing changed", rows(t, owner, now), before)
}

func TestTakeTheOthersOfABatch(t *testing.T) {
	s, owner := setup(t)
	good := fromDevice(t, 8, "ลูกค้าสมมติ ซ", "0000000008", 1)
	all := map[string]string{
		"no name":                   fromDevice(t, 1, " - ", "", 1),
		"a phone as the name":       fromDevice(t, 1, "000-000-0001", "", 1),
		"a long name":               fromDevice(t, 1, strings.Repeat("ก", 201), "", 1),
		"what nobody can keep":      fromDevice(t, 1, "ลูกค้า\x00สมมติ", "", 1),
		"a short phone":             fromDevice(t, 1, "ลูกค้าสมมติ ก", "00000000", 1),
		"a long phone":              fromDevice(t, 1, "ลูกค้าสมมติ ก", strings.Repeat("0", 16), 1),
		"more than a phone":         fromDevice(t, 1, "ลูกค้าสมมติ ก", "0000000001 ต่อ 2", 1),
		"no JSON":                   "ลูกค้าสมมติ ก",
		"an empty text":             "",
		"no object":                 `["ลูกค้าสมมติ ก"]`,
		"no key":                    `{"name":"ลูกค้าสมมติ ก","phone":null}`,
		"a key that is none":        strings.Replace(good, "00000000-0000-4000", "0000", 1),
		"a name that is a number":   strings.Replace(fromDevice(t, 1, "ก", "", 1), `"ก"`, "7", 1),
		"more than the server asks": fromDevice(t, 1, "ลูกค้าสมมติ ก", strings.Repeat(" ", longestFromTill), 1),
	}
	n := 0
	for what, bad := range all {
		n++
		next := strings.Replace(good, key(8).String(), key(100+n).String(), 1)
		equal(t, "CUS-02/S42 "+what, s.takes(t, till, bad, next, bad), "refused ok refused")
	}
	equal(t, "CUS-02/S42 only the others", rows(t, owner, "select count(*) || ' ' || min(name) || ' ' || max(name) from customer.customer"), fmt.Sprintf("%d ลูกค้าสมมติ ซ ลูกค้าสมมติ ซ", n))

	change(t, owner, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'no'; end $$;
		create trigger fail before insert on customer.customer for each row when (new.name = 'ลูกค้าสมมติ ล้ม') execute function public.fail()`)
	fails, last := fromDevice(t, 6, "ลูกค้าสมมติ ล้ม", "", 1), fromDevice(t, 7, "ลูกค้าสมมติ ช", "", 1)
	equal(t, "CUS-02/S42 one that cannot be kept now", s.takes(t, till, fails, last, fails), "failed ok failed")
	change(t, owner, "drop trigger fail on customer.customer")
	equal(t, "CUS-02/S42 and later", s.takes(t, till, fails), "ok")

	over, stop := context.WithCancel(t.Context())
	stop()
	if got, err := s.addFromTill(over, till, []string{good}); err == nil || got != nil {
		t.Errorf("CUS-02/S42 nobody waits for the answer: %v %v", got, err)
	}
}

func TestWhoAddedOnTheTill(t *testing.T) {
	s, owner := setup(t)
	change(t, owner, `insert into org.staff (organization_id, name) values (1, 'สมมติ ถูกถอน'), (1, 'สมมติ ออกแล้ว');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 4, 'assistant'), (1, 5, 'assistant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 4, 'view-customers', false);
		update org.staff set active = false where id = 5`)
	wrongTime := strings.Replace(fromDevice(t, 7, "ลูกค้าสมมติ 7", "", 1), "2026-12-31T23:30:00+07:00", "เมื่อวาน", 1)
	// 2 is of another shop, 3 of another legal entity, and 99 is nobody. Nobody unlocked the device, or 1 did: what it says counts.
	equal(t, "CUS-02/S43", s.takes(t, db.Actor{Shop: 1, Staff: 1, Device: 1}, fromDevice(t, 1, "ลูกค้าสมมติ 1", "", 4)), "ok")
	equal(t, "CUS-02/S43", s.takes(t, till, fromDevice(t, 2, "ลูกค้าสมมติ 2", "", 1), fromDevice(t, 3, "ลูกค้าสมมติ 3", "", 3), fromDevice(t, 4, "ลูกค้าสมมติ 4", "", 99),
		fromDevice(t, 5, "ลูกค้าสมมติ 5", "", 0), fromDevice(t, 6, "ลูกค้าสมมติ 6", "", 5), wrongTime, fromDevice(t, 8, "ลูกค้าสมมติ 8", "", 2)), "ok ok ok ok ok ok ok")
	const at = " 2026-12-31 16:30"
	equal(t, "CUS-02/S43", rows(t, owner, whom), "1 - 4"+at+", 2 - 1"+at+", 3 - -"+at+", 4 - -"+at+", 5 - -"+at+", 6 - 5"+at+", 7 - 1 -, 8 - -"+at)

	const trace = `select concat_ws(' ', entity_id, action, job, coalesce(staff_id::text, '-'), device_id, coalesce(before, after)::text) from platform.audit_log where entity = 'customer.customer' order by id`
	want := []string{}
	for n, action := range []string{customerFromTillNoRight, customerFromTill, customerFromTillNoRight, customerFromTillNoRight, customerFromTillNoRight, customerFromTillNoRight, customerFromTill, customerFromTillNoRight} {
		want = append(want, fmt.Sprintf("%d %s customers-from-till - 1", n+1, action))
		if Sentences[action] == "" {
			t.Errorf("CUS-02/S43 no sentence for %s", action)
		}
	}
	equal(t, "CUS-02/S43 the trace", rows(t, owner, trace), strings.Join(want, ", "))

	for n, want := range map[int]string{1: "<nil> สมมติ ถูกถอน", 3: "<nil> <nil>"} {
		one, err := s.open(t.Context(), here, pgtype.UUID{Bytes: key(n), Valid: true})
		if err != nil {
			t.Fatal(err)
		}
		by := "<nil>"
		if one.AddedBySaid != nil {
			by = *one.AddedBySaid
		}
		equal(t, "CUS-02/S43 the file", fmt.Sprint(one.AddedBy, " ", by), want)
	}
	s.has(t, here, asked(9, "ลูกค้าสมมติ 9"))
	one, err := s.open(t.Context(), here, pgtype.UUID{Bytes: key(9), Valid: true})
	equal(t, "CUS-02/S43 added with the server", fmt.Sprint(*one.AddedBy, " ", one.AddedBySaid, one.IsFromTill, err), "สมมติ เจ้าของ <nil> false <nil>")
}

func TestWhatATillMayNotKnow(t *testing.T) {
	s, owner := setup(t)
	const added = `"2026-12-31T23:30:00+07:00"`
	ahead := func(by time.Duration) string { return `"` + time.Now().Add(by).Format(time.RFC3339) + `"` }
	// In the order of their keys. What the file says of them: whether the time and the person are known.
	for i, one := range []struct{ what, old, new, result, known string }{
		{"CUS-02/S55 in order", added, added, "ok", "true true"},
		{"CUS-02/S55 a Buddhist year", added, `"2569-12-31T23:30:00+07:00"`, "ok", "false true"},
		{"CUS-02/S55 before 2000", added, `"1999-12-31T23:30:00+07:00"`, "ok", "false true"},
		{"CUS-02/S55 still to come", added, ahead(7 * time.Minute), "ok", "false true"},
		{"CUS-02/S55 a clock that is a little ahead", added, ahead(3 * time.Minute), "ok", "true true"},
		{"CUS-02/S56 a time that is a number", added, "5", "ok", "false true"},
		{"CUS-02/S56 a person that is a text", `"staffId":1`, `"staffId":"1"`, "ok", "true false"},
		{"CUS-02/S56 a number that is too large", `"staffId":1`, `"staffId":1e30`, "ok", "true false"},
		{"CUS-02/S56 no time at all", `"at"`, `"when"`, "ok", "false true"},
		{"CUS-02/S56 no phone at all", `"phone":null`, `"tel":"0000000001"`, "refused", ""},
	} {
		text := strings.Replace(fromDevice(t, i+1, "ลูกค้าสมมติ", "", 1), one.old, one.new, 1)
		equal(t, one.what, s.takes(t, till, text), one.result)
		equal(t, one.what, rows(t, owner, "select concat_ws(' ', (said_at is not null)::text, (said_by is not null)::text) from customer.customer where key = '"+key(i+1).String()+"'"), one.known)
	}
	one, _ := s.open(t.Context(), here, keyOf(1))
	two, _ := s.open(t.Context(), here, keyOf(2))
	equal(t, "CUS-02/S54", fmt.Sprint(one.IsFromTill, one.AddedAtSaid.UTC(), two.IsFromTill, two.AddedAtSaid), "true 2026-12-31 16:30:00 +0000 UTC true <nil>")
}

func TestTillOfAnotherLegalEntity(t *testing.T) {
	s, owner := setup(t)
	change(t, owner, `insert into org.device (shop_id, code, name, created_by) values (3, 'A', 'หน้าร้าน', 3)`)
	theirs := db.Actor{Shop: 3, Device: 2}
	equal(t, "CUS-02/S44", s.takes(t, till, fromDevice(t, 1, "ลูกค้าสมมติ ก", phone, 1)), "ok")
	// The same answer as for a key that nobody has.
	equal(t, "CUS-02/S44 a key of the others, and a new one", s.takes(t, theirs, fromDevice(t, 1, "ลูกค้าสมมติ ของอีกบริษัท", "", 3), fromDevice(t, 2, "ลูกค้าสมมติ ใหม่", "", 3)), "ok ok")
	equal(t, "CUS-02/S44 each its own", rows(t, owner, kept), "1 ลูกค้าสมมติ ก 0000000001 1 1 1 1, 1 ลูกค้าสมมติ ของอีกบริษัท - 1 2 3 2, 2 ลูกค้าสมมติ ใหม่ - 1 2 3 2")
	equal(t, "CUS-02/S44 not that of the others", s.finds(t, others, phone), "")
}
