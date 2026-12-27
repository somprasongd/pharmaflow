package server_test

import (
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

func TestSaleSetOfADevice(t *testing.T) {
	d := dbtest.New(t)
	token, second := strings.Repeat("a", 43), strings.Repeat("b", 43)
	if err := dbtest.Exec(t, d.Owner, `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a');
		insert into org.shop (legal_entity_id, name) values (1, 'one'); insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'); insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (1, 'B', 'หลังร้าน', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('`+token+`')), (1, 2, 1, sha256('`+second+`'))`); err != nil {
		t.Fatal(err)
	}
	app := server.New("1.2.3", d.App, fstest.MapFS{}, nil)
	asks := func(scenario, token string, status int, want ...string) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://shop.test/api/sale-set?shop=2&device=2", nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Cookie", "__Host-pharmaflow="+token)
		got, header, answer := send(t, app, req)
		if got != status || header.Get("Cache-Control") != "no-store" {
			t.Errorf("%s: %d, kept as %q: %s", scenario, got, header.Get("Cache-Control"), answer)
		}
		for _, one := range want {
			if !strings.Contains(answer, one) {
				t.Errorf("%s: %s, want %s", scenario, answer, one)
			}
		}
	}
	asks("OFF-01/S48 OFF-01/S50 locked, of a shop without products", token, 200, `"shopId":1}`, `"deviceId":1,`, `"productCount":0,"products":[]`, `"lotCount":0,"lots":[]`, `"serverTime":"20`)
	asks("OFF-01/S48 nobody", "", 401, `"code":"signed_out"`)

	if err := dbtest.Exec(t, d.Owner, `update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'x' where id = 1; update org.device_session set ended_at = now(), ended_by = 1 where device_id = 1`); err != nil {
		t.Fatal(err)
	}
	asks("OFF-01/S48 revoked", token, 401, `"code":"device_revoked"`)
	if err := dbtest.Exec(t, d.Owner, "revoke select on stock.stock_balance from pharmaflow_app"); err != nil { // the last thing that it reads
		t.Fatal(err)
	}
	asks("OFF-01/S50 it fails halfway", second, 500, `"code":"internal"`)
	if err := dbtest.Exec(t, d.Owner, "update org.device_session set ended_at = now(), ended_by = 1 where device_id = 2"); err != nil {
		t.Fatal(err)
	}
	asks("OFF-01/S48 signed out, and not revoked", second, 401, `"code":"signed_out"`)
}
