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
		insert into org.shop (legal_entity_id, name) values (1, 'one'); insert into org.staff (organization_id, name) values (1, 'สมมติ หนึ่ง'), (1, 'สมมติ บัญชี');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (1, 2, 'accountant'); insert into org.device (shop_id, code, name, created_by) select 1, n, 'เครื่อง ' || n, 1 from unnest(array['A', 'B', 'C']) n;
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
		{"GET", "/api/customers/00000000-0000-4000-8000-000000000009", "", 404, "customer_not_found"},
	} {
		if status, body := ask("a", one.method, one.path, one.body); status != one.status || !strings.Contains(body, one.want) {
			t.Errorf("CUS-01/S1 CUS-01/S5 CUS-01/S8 %s %s: %d %s", one.method, one.path, status, body)
		}
		for who, want := range map[string]int{"b": http.StatusForbidden, "c": http.StatusUnauthorized} {
			// The same whether there is such a file or not, and whatever is wrong with the request.
			if status, body := ask(who, one.method, one.path, one.body); status != want || strings.Contains(body, "customer") {
				t.Errorf("CUS-01/S7 %s %s: %d %s, want %d", one.method, one.path, status, body, want)
			}
		}
	}
	if _, body := ask("a", "POST", "/api/customers/search", search); strings.Contains(body, "080000") || strings.Count(body, `"phoneEnd":"0000"`) != 2 {
		t.Errorf("CUS-01/S4 CUS-01/S5 the list has only the end of a phone: %s", body)
	}
	if err := dbtest.Exec(t, d.Owner, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception '% %', new.name, new.phone; end $$;
		create trigger fail before insert on customer.customer for each row execute function public.fail()`); err != nil {
		t.Fatal(err)
	}
	if status, body := ask("a", "POST", "/api/customers", add("00000000-0000-4000-8000-000000000003", madeUp[1])); status != 500 || strings.Contains(body, madeUp[1]) {
		t.Errorf("CUS-01/S8 a failure: %d %s", status, body)
	}
	all := text()
	has(t, all, "POST /api/customers")
	private(t, all)
	if strings.Contains(all, "0800000000") {
		t.Error("CUS-01/S8 the phone is in the log")
	}
}
