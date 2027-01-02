package server_test

import (
	"net/http"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

// Nobody can agree yet, so there is never anything of a customer in the answer. TestOpenHealthWithConsent has the rest.
func TestCustomerHealthThroughHTTP(t *testing.T) {
	text := logged(t)
	d := dbtest.New(t)
	token := func(n string) string { return strings.Repeat(n, 43) }
	// On the devices: a a pharmacist, b an assistant, c an accountant, and nobody on d.
	if err := dbtest.Exec(t, d.Owner, `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b');
		insert into org.shop (legal_entity_id, name) values (1, 'one'), (2, 'two'); insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ หนึ่ง', 'ภ.00000'), (1, 'สมมติ สอง', null), (1, 'สมมติ สาม', null), (1, 'สมมติ เจ้าของ', null);
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'pharmacist'), (1, 2, 'assistant'), (1, 3, 'accountant'), (1, 4, 'owner'); insert into org.device (shop_id, code, name, created_by) select 1, n, 'เครื่อง ' || n, 1 from unnest(array['A', 'B', 'C', 'D']) n;
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 4, sha256('`+token("a")+`')), (1, 2, 4, sha256('`+token("b")+`')), (1, 3, 4, sha256('`+token("c")+`')), (1, 4, 4, sha256('`+token("d")+`'));
		insert into org.staff_unlock (shop_id, device_id, session_id, staff_id) select 1, n, n, n from generate_series(1, 3) n;
		insert into drugref.warning_topic (code, name_th, kind) values ('made_up_condition', 'โรคสมมติ', 'disease');
		insert into customer.customer (legal_entity_id, key, name, created_by, updated_by, created_shop_id) select e, ('00000000-0000-4000-8000-00000000000' || n)::uuid, 'ลูกค้าสมมติ', 1, 1, e from (values (1, 1), (1, 2), (2, 3)) v (e, n);
		insert into customer.customer_access (legal_entity_id, owner_entity_id, customer_id) values (1, 1, 1), (1, 1, 2), (2, 2, 3);
		insert into customer.customer_asked (legal_entity_id, customer_id, about, is_yes, asked_at, asked_by, asked_at_shop_id) select 1, 1, about, true, '2026-03-01', 1, 1 from unnest(array['allergy', 'medicine', 'made_up_condition']) about;
		insert into customer.customer_allergy (legal_entity_id, customer_id, asked_id, raw_text, created_by, created_shop_id) values (1, 1, 1, 'made-up-allergy', 1, 1);
		insert into customer.customer_medicine (legal_entity_id, customer_id, asked_id, raw_text, created_by) values (1, 1, 2, 'made-up-medicine', 1)`); err != nil {
		t.Fatal(err)
	}
	app := server.New("1.2.3", d.App, fstest.MapFS{}, nil)
	number := regexp.MustCompile(`"requestId":"[^"]*"`)
	asks := func(who, file, about string) (int, string) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://shop.test/api/customers/00000000-0000-4000-8000-00000000000"+file+"/health"+about, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Cookie", "__Host-pharmaflow="+token(who))
		status, header, body := send(t, app, req)
		if header.Get("Cache-Control") != "no-store" || strings.Contains(body, "made") || strings.Contains(body, "สมมติ") {
			t.Errorf("CUS-01/S40 CUS-01/S41 CUS-01/S42 %s %s%s: kept as %q: %s", who, file, about, header.Get("Cache-Control"), body)
		}
		return status, number.ReplaceAllString(strings.TrimSpace(body), "")
	}
	const allergies, health = `"allergies":{"answer":null,"drugs":null,"use":"no_consent"}`, `"health":{"conditions":null,"medicine":null,"medicines":null,"use":`
	for _, one := range []struct {
		what, who, files, about string
		status                  int
		want                    string
	}{
		{"CUS-01/S40 a pharmacist", "a", "12", "?about=both", 200, "{" + allergies + "," + health + `"no_consent"}}`},
		{"CUS-01/S39 CUS-01/S40 an assistant", "b", "12", "?about=both", 200, "{" + allergies + "," + health + `"no_right"}}`},
		{"CUS-01/S39 an assistant asks for the rest", "b", "1239", "?about=health", 200, "{" + health + `"no_right"}}`},
		{"CUS-01/S42 another legal entity, and nobody", "a", "39", "?about=both", 404, "customer_not_found"},
		{"CUS-01/S38 nothing like that", "a", "139", "?about=x", 422, `"field":"about"`},
		{"CUS-01/S38 it does not say what", "a", "139", "", 400, ""},
		{"CUS-01/S42 who may not see customers", "c", "139", "?about=both", 403, "forbidden"},
		{"CUS-01/S42 a locked device", "d", "139", "?about=both", 401, "locked"},
	} {
		_, first := asks(one.who, one.files[:1], one.about)
		for _, file := range strings.Split(one.files, "") {
			if status, body := asks(one.who, file, one.about); status != one.status || !strings.Contains(body, one.want) || body != first {
				t.Errorf("%s: file %s: %d %s, and of the first %s", one.what, file, status, body, first)
			}
		}
	}
	if n := dbtest.Rows(t, d.Owner, "select count(*) from customer.health_access_log"); n != "0" {
		t.Errorf("CUS-01/S40 nobody saw anything, and the log has %s", n)
	}
	if err := dbtest.Exec(t, d.Owner, "revoke select on customer.customer from pharmaflow_app"); err != nil {
		t.Fatal(err)
	}
	if status, body := asks("a", "1", "?about=both"); status != 500 {
		t.Errorf("CUS-01/S42 it broke: %d %s", status, body)
	}
	all := text()
	has(t, all, "GET /api/customers/:key/health")
	if strings.Contains(all, "made-up") || strings.Contains(all, "made_up") {
		t.Error("CUS-01/S42 health data is in the log")
	}
}
