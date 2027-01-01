package server_test

import (
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

func TestCustomerSetOfADevice(t *testing.T) {
	d := dbtest.New(t)
	token := strings.Repeat("a", 43)
	if err := dbtest.Exec(t, d.Owner, `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a');
		insert into org.shop (legal_entity_id, name) values (1, 'one'); insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'); insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('`+token+`'));
		insert into customer.customer (legal_entity_id, key, name, phone, created_shop_id, created_by, updated_by) values (1, '00000000-0000-4000-8000-000000000001', 'ลูกค้าสมมติ', '0800000001', 1, 1, 1)`); err != nil {
		t.Fatal(err)
	}
	app := server.New("1.2.3", d.App, fstest.MapFS{}, nil)
	is := func(what, token string, status int, want string) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://shop.test/api/sale-set/customers", nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Cookie", "__Host-pharmaflow="+token)
		got, header, answer := send(t, app, req)
		if got != status || !strings.Contains(answer, want) || header.Get("Cache-Control") != "no-store" || (status != 200 && strings.Contains(answer, "ลูกค้า")) {
			t.Errorf("CUS-02/S23 %s: %d, kept as %q: %s", what, got, header.Get("Cache-Control"), answer)
		}
	}
	is("locked", token, 200, `"customers":[{"key":"00000000-0000-4000-8000-000000000001","name":"ลูกค้าสมมติ","phone":"0800000001"}],"deviceId":1,`)
	is("nobody", "", 401, `"code":"signed_out"`)
	if err := dbtest.Exec(t, d.Owner, "update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'x' where id = 1; update org.device_session set ended_at = now(), ended_by = 1 where device_id = 1"); err != nil {
		t.Fatal(err)
	}
	is("revoked", token, 401, `"code":"device_revoked"`)
}
