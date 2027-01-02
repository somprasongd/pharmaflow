package server_test

import (
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

func TestCustomersThroughHTTP(t *testing.T) {
	text := logged(t)
	d := dbtest.New(t)
	// Of the three who unlocked a device, 1 may see customers, 2 may not, and nobody unlocked the third.
	token := func(n string) string { return strings.Repeat(n, 43) }
	if err := dbtest.Exec(t, d.Owner, `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a');
		insert into org.shop (legal_entity_id, name) values (1, 'one'); insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ หนึ่ง', 'ภ.00000'), (1, 'สมมติ บัญชี', null);
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (1, 1, 'pharmacist'), (1, 2, 'accountant'); insert into org.device (shop_id, code, name, created_by) select 1, n, 'เครื่อง ' || n, 1 from unnest(array['A', 'B', 'C']) n;
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('`+token("a")+`')), (1, 2, 1, sha256('`+token("b")+`')), (1, 3, 1, sha256('`+token("c")+`'));
		insert into org.staff_unlock (shop_id, device_id, session_id, staff_id) values (1, 1, 1, 1), (1, 2, 2, 2)`); err != nil {
		t.Fatal(err)
	}
	app := server.New("1.2.3", d.App, fstest.MapFS{}, nil)
	ask := func(who, method, path, body string) (int, string) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), method, "http://shop.test"+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Cookie", "__Host-pharmaflow="+token(who))
		status, _, answer := send(t, app, req)
		return status, answer
	}
	const first, second = "00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"
	add := func(key, name string) string {
		return `{"key":"` + key + `","name":"` + name + `","phone":"` + madeUp[5] + `"}`
	}
	change := func(version, name string) string {
		return `{"version":` + version + `,"name":"` + name + `","phone":"` + madeUp[5] + `"}`
	}
	const none = "00000000-0000-4000-8000-000000000009"
	search := `{"q":"` + madeUp[1] + `"}`
	for _, one := range []struct {
		method, path, body string
		status             int
		want               string
	}{
		{"POST", "/api/customers", add(first, madeUp[1]), 204, ""},
		{"POST", "/api/customers", add(first, madeUp[0]), 409, "customer_key_taken"},
		{"POST", "/api/customers", add(second, madeUp[1]), 204, ""},
		{"POST", "/api/customers/search", search, 200, `"isMore":false`},
		{"POST", "/api/customers/search", `{"q":"ก"}`, 422, `"field":"q"`},
		{"GET", "/api/customers/" + first, "", 200, `"phone":"0800000000"`},
		{"GET", "/api/customers/" + none, "", 404, "customer_not_found"},
		{"POST", "/api/customers/" + second + "/change", change("1", madeUp[0]), 204, ""},
		{"POST", "/api/customers/" + second + "/change", change("1", madeUp[1]), 409, `"code":"changed"`},
		{"POST", "/api/customers/" + second + "/change", change("2", "0800000000"), 422, `"field":"name"`},
		{"POST", "/api/customers/" + none + "/change", change("1", madeUp[0]), 404, "customer_not_found"},
		{"GET", "/api/customers/" + second, "", 200, `"changes":[{"changedAt":`},
	} {
		if status, body := ask("a", one.method, one.path, one.body); status != one.status || !strings.Contains(body, one.want) {
			t.Errorf("CUS-01/S1 CUS-01/S5 CUS-01/S8 CUS-01/S16 %s %s: %d %s", one.method, one.path, status, body)
		} else if status >= 400 && (strings.Contains(body, madeUp[0]) || strings.Contains(body, madeUp[1]) || strings.Contains(body, "0800000000")) {
			t.Errorf("CUS-01/S18 %s %s: a refusal tells who it is: %s", one.method, one.path, body)
		}
		for who, want := range map[string]int{"b": http.StatusForbidden, "c": http.StatusUnauthorized} {
			// The same whether there is such a file or not, and whatever is wrong with the request.
			if status, body := ask(who, one.method, one.path, one.body); status != want || strings.Contains(body, "customer") {
				t.Errorf("CUS-01/S7 CUS-01/S19 %s %s: %d %s, want %d", one.method, one.path, status, body, want)
			}
		}
	}
	// Both have a phone that ends the same, and the first one is merged into the second.
	merge, split, into := "/api/customers/"+first+"/merge", "/api/customers/"+first+"/split", `{"intoKey":"`+second+`"`
	status, body := ask("a", "POST", merge, into+"}")
	_, seen, _ := strings.Cut(body, `"seen":"`)
	if status != 409 || !strings.Contains(body, "confirm_required") || !strings.Contains(body, `"file":{"bills":0,"files":0,"name":"`+madeUp[1]) || !strings.Contains(body, `"into":{"bills":0,"files":0,"name":"`+madeUp[0]) || len(seen) < 64 {
		t.Fatalf("CUS-03/S1 %d %s", status, body)
	}
	sure := into + `,"seen":"` + seen[:64] + `"}`
	for _, one := range []struct {
		scenario, method, path, body string
		status                       int
		want                         string
	}{
		{"CUS-03/S4", "POST", "/api/customers/" + none + "/merge", sure, 404, "customer_not_found"},
		{"CUS-03/S4", "POST", split, `{"mergeId":1}`, 404, "merge_not_found"},
		{"CUS-03/S2", "POST", merge, sure, 204, ""},
		{"CUS-03/S10", "POST", merge, sure, 204, ""},
		{"CUS-03/S5", "POST", "/api/customers/" + second + "/merge", `{"intoKey":"` + first + `"}`, 409, "main_merged"},
		{"CUS-03/S6", "GET", "/api/customers/" + first, "", 200, `"isMerged":true`},
		{"CUS-03/S7", "POST", "/api/customers/search", search, 200, `"foundAs":"` + madeUp[1]},
		{"CUS-03/S8", "POST", "/api/customers/" + first + "/change", change("1", madeUp[0]), 409, `"mainKey":"` + second},
		{"CUS-03/S9", "POST", split, `{"mergeId":1}`, 204, ""},
	} {
		if status, body := ask("a", one.method, one.path, one.body); status != one.status || !strings.Contains(body, one.want) || status >= 400 && (strings.Contains(body, madeUp[0]) || strings.Contains(body, madeUp[1]) || strings.Contains(body, "0800000000")) {
			t.Errorf("%s CUS-03/S12 %s %s: %d %s", one.scenario, one.method, one.path, status, body)
		}
		for who, want := range map[string]int{"b": http.StatusForbidden, "c": http.StatusUnauthorized} {
			if status, body := ask(who, one.method, one.path, one.body); status != want || strings.Contains(body, "customer") {
				t.Errorf("CUS-03/S3 %s %s: %d %s, want %d", one.method, one.path, status, body, want)
			}
		}
	}
	// The two are two files again, with one phone.
	const alike, different = "/api/customers/alike", "/api/customers/different"
	const its, withdraw = "/api/customers/" + first + "/different", different + "/withdraw"
	say := func(key, version string) string {
		return `{"customers":[{"key":"` + first + `","version":1},{"key":"` + key + `","version":` + version + `}]}`
	}
	// While the two wait, somebody who has one of the two rights and not the other. The table below shows that they did wait.
	for _, lacks := range []string{"classify-drugs", "view-customers"} {
		if err := dbtest.Exec(t, d.Owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, '"+lacks+"', false)"); err != nil {
			t.Fatal(err)
		}
		if status, body := ask("a", "GET", "/api/pending", ""); status != 200 || strings.Contains(body, "customer.alike") {
			t.Errorf("CUS-03/S56 pending work without %s: %d %s", lacks, status, body)
		}
		for path, body := range map[string]string{alike: "", different: say(second, "2"), its: "", withdraw: `{"answers":[1]}`} {
			method := "GET"
			if body != "" {
				method = "POST"
			}
			if status, body := ask("a", method, path, body); status != 403 || strings.Contains(body, first) || strings.Contains(body, madeUp[1]) {
				t.Errorf("CUS-03/S56 CUS-03/S76 %s without %s: %d %s", path, lacks, status, body)
			}
		}
		if err := dbtest.Exec(t, d.Owner, "delete from org.staff_permission"); err != nil {
			t.Fatal(err)
		}
	}
	for _, one := range []struct {
		scenario, method, path, body string
		status                       int
		want                         string
	}{
		{"CUS-03/S50", "GET", alike, "", 200, `{"groups":[{"by":"phone","customers":[{"differentFrom":[],"key":"` + first + `","name":"` + madeUp[1] + `","phoneEnd":"0000","version":1},{`},
		{"CUS-03/S60", "GET", "/api/pending", "", 200, `{"count":1,"isUrgent":false,"kind":"customer.alike"`},
		{"CUS-03/S54", "POST", different, say(second, "1"), 409, `"code":"changed"`},
		{"CUS-03/S57", "POST", different, say(none, "1"), 404, "customer_not_found"},
		{"CUS-03/S57", "POST", different, `{"customers":[]}`, 422, `"field":"customers"`},
		{"CUS-03/S53 CUS-03/S70", "POST", different, say(second, "2"), 200, `{"answers":[1]}`},
		{"CUS-03/S53", "GET", alike, "", 200, `{"groups":[]}`},
	} {
		if status, body := ask("a", one.method, one.path, one.body); status != one.status || !strings.Contains(body, one.want) || strings.Contains(body, "0800000000") || status >= 400 && strings.Contains(body, madeUp[1]) {
			t.Errorf("%s CUS-03/S59 %s %s: %d %s", one.scenario, one.method, one.path, status, body)
		}
		for who, want := range map[string]int{"b": http.StatusForbidden, "c": http.StatusUnauthorized} {
			if one.path == "/api/pending" && who == "b" {
				want = http.StatusOK // without this kind
			}
			if status, body := ask(who, one.method, one.path, one.body); status != want || strings.Contains(body, "customer") {
				t.Errorf("CUS-03/S56 CUS-03/S60 %s %s: %d %s, want %d", one.method, one.path, status, body, want)
			}
		}
	}
	if by := dbtest.Rows(t, d.Owner, "select said_by || ' ' || said_at_shop_id || ' ' || device_id from customer.customer_different"); by != "1 1 1" {
		t.Errorf("CUS-03/S53 who, where and on which device: %q", by)
	}
	if _, body := ask("a", "GET", "/api/pending", ""); strings.Contains(body, "customer.alike") {
		t.Errorf("CUS-03/S60 nothing waits any more: %s", body)
	}
	for _, one := range []struct {
		scenario, method, path, body string
		status                       int
		want                         string
	}{
		{"CUS-03/S74", "GET", its, "", 200, `{"answers":[{"id":1,"isBeforeMerge":false,"key":"` + second + `","name":"` + madeUp[0] + `","phoneEnd":"0000","saidAt":"`},
		{"CUS-03/S76", "GET", "/api/customers/" + none + "/different", "", 404, "customer_not_found"},
		{"CUS-03/S76", "POST", withdraw, `{"answers":[1,99]}`, 404, "answer_not_found"},
		{"CUS-03/S71", "POST", withdraw, `{"answers":[1]}`, 200, `{"withdrawn":1}`},
		{"CUS-03/S73", "POST", withdraw, `{"answers":[1]}`, 200, `{"withdrawn":0}`},
		{"CUS-03/S71", "GET", "/api/pending", "", 200, `{"count":1,"isUrgent":false,"kind":"customer.alike"`},
		{"CUS-03/S75", "GET", its, "", 200, `{"answers":[],"isMore":false}`},
	} {
		if status, body := ask("a", one.method, one.path, one.body); status != one.status || !strings.Contains(body, one.want) || strings.Contains(body, "0800000000") || status >= 400 && strings.Contains(body, madeUp[0]) {
			t.Errorf("%s CUS-03/S72 %s %s: %d %s", one.scenario, one.method, one.path, status, body)
		}
		for who, want := range map[string]int{"b": http.StatusForbidden, "c": http.StatusUnauthorized} {
			if status, body := ask(who, one.method, one.path, one.body); one.path != "/api/pending" && (status != want || strings.Contains(body, "customer")) {
				t.Errorf("CUS-03/S76 %s %s: %d %s, want %d", one.method, one.path, status, body, want)
			}
		}
	}
	if _, body := ask("a", "POST", "/api/customers/search", `{"q":"`+madeUp[5]+`"}`); strings.Contains(body, "080000") || strings.Count(body, `"phoneEnd":"0000"`) != 2 {
		t.Errorf("CUS-01/S4 CUS-01/S5 the list has only the end of a phone: %s", body)
	}
	if err := dbtest.Exec(t, d.Owner, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception '% %', new.name, new.phone; end $$;
		create trigger fail before insert or update on customer.customer for each row execute function public.fail()`); err != nil {
		t.Fatal(err)
	}
	if status, body := ask("a", "POST", "/api/customers", add("00000000-0000-4000-8000-000000000003", madeUp[1])); status != 500 || strings.Contains(body, madeUp[1]) {
		t.Errorf("CUS-01/S8 a failure: %d %s", status, body)
	}
	if status, body := ask("a", "POST", "/api/customers/"+first+"/change", change("1", madeUp[0])); status != 500 || strings.Contains(body, madeUp[0]) {
		t.Errorf("CUS-01/S18 a failure: %d %s", status, body)
	}
	all := text()
	has(t, all, "POST /api/customers")
	private(t, all)
	if strings.Contains(all, "0800000000") {
		t.Error("CUS-01/S8 the phone is in the log")
	}
}
