package server_test

import (
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

// setRequest asks for the whole set, or with a list for what changed.
func setRequest(t *testing.T, token, list string) *http.Request {
	t.Helper()
	method, path := http.MethodGet, "/api/sale-set"
	if list != "" {
		method, path = http.MethodPost, "/api/sale-set/changes"
	}
	req, err := http.NewRequestWithContext(t.Context(), method, "http://shop.test"+path+"?shop=2&device=2", strings.NewReader(list))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Cookie", "__Host-pharmaflow="+token)
	if list != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	return req
}

func TestSaleSetOfADevice(t *testing.T) {
	dbtest.Alone(t, "each request has a second")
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
		for _, req := range []*http.Request{setRequest(t, token, ""), setRequest(t, token, `{"products":[]}`)} {
			got, header, answer := send(t, app, req)
			if got != status || header.Get("Cache-Control") != "no-store" {
				t.Errorf("%s OFF-01/S75: %s %d, kept as %q: %s", scenario, req.Method, got, header.Get("Cache-Control"), answer)
			}
			for _, one := range want {
				if !strings.Contains(answer, one) {
					t.Errorf("%s OFF-01/S75: %s %s, want %s", scenario, req.Method, answer, one)
				}
			}
		}
	}
	asks("OFF-01/S48 OFF-01/S50 locked, of a shop without products", token, 200, `"shopId":1}`, `"deviceId":1,`, `"productCount":0,"products":[]`, `"lotCount":0,"lots":[]`, `"serverTime":"20`)
	asks("OFF-01/S158 signed in", token, 200, `"installation":"`, `"deviceAddedAt":1`)
	asks("OFF-01/S48 nobody", "", 401, `"code":"signed_out"`)
	if _, _, answer := send(t, app, setRequest(t, "", "")); strings.Contains(answer, "installation") {
		t.Errorf("OFF-01/S158 nobody gets it: %s", answer)
	}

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

func TestSizeOfASaleSet(t *testing.T) {
	dbtest.Alone(t, "each request has a second")
	d := dbtest.New(t)
	token := strings.Repeat("a", 43)
	if err := dbtest.Exec(t, d.Owner, `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name, tax_id, vat_registered, vat_rate) values (1, 'บริษัท ร้านยาสมมติและเพื่อนสมมติ จำกัด (สำนักงานใหญ่)', '0999999999999', true, 700);
		insert into org.shop (legal_entity_id, name, address_short, tax_address, phone, license_no, tax_branch) values (1, 'ร้านยาสมมติ สาขาถนนสมมติ', '99/99 ถนนสมมติ แขวงสมมติ เขตสมมติ กรุงเทพมหานคร 10000',
			'99/99 หมู่บ้านสมมติ ซอยสมมติ 99 แยก 9 ถนนสมมติ แขวงสมมติ เขตสมมติ กรุงเทพมหานคร 10000', '00-000-0000, 000-000-0000', 'สมมติ 999/2569', '00001'); insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'); insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('`+token+`'));
		insert into catalog.product (organization_id, trade_name) select 1, 'Sommut ' || n from generate_series(1, 200) n`); err != nil {
		t.Fatal(err)
	}
	app := server.New("1.2.3", d.App, fstest.MapFS{}, nil)
	type product struct {
		ID          int64  `json:"id"`
		Fingerprint string `json:"fingerprint"`
	}
	var set struct {
		Products []product `json:"products"`
	}
	list := func(all []product) string {
		text, err := json.Marshal(map[string]any{"products": all})
		if err != nil {
			t.Fatal(err)
		}
		return string(text)
	}
	for _, body := range []string{"", `{"products":[]}`} {
		_, header, plain := send(t, app, setRequest(t, token, body))
		if err := json.Unmarshal([]byte(plain), &set); err != nil || header.Get("Content-Encoding") != "" || len(set.Products) != 200 {
			t.Fatalf("OFF-01/S73 nobody asked for less: %v, %q, %d products", err, header.Get("Content-Encoding"), len(set.Products))
		}
		req := setRequest(t, token, body)
		req.Header.Set("Accept-Encoding", "gzip")
		_, header, small := send(t, app, req)
		from, err := gzip.NewReader(strings.NewReader(small))
		if err != nil || header.Get("Content-Encoding") != "gzip" || len(small) > len(plain)/5 {
			t.Fatalf("OFF-01/S73 %d of %d bytes, as %q: %v", len(small), len(plain), header.Get("Content-Encoding"), err)
		}
		again, err := io.ReadAll(from)
		cut := func(s string) string { return s[:strings.Index(s, `"position"`)] } // what follows has the time
		if err != nil || len(again) < len(plain)-20 || cut(string(again)) != cut(plain) {
			t.Errorf("OFF-01/S73 another content: %d and %d bytes, %v", len(again), len(plain), err)
		}
	}
	if status, _, answer := send(t, app, setRequest(t, token, list(set.Products))); status != 200 || len(answer) > 2000 || strings.Count(answer, "null") != 1 || !strings.Contains(answer, `"goneProducts":[]`) || !strings.Contains(answer, `"lotCount":0,"lots":[]`) || !strings.Contains(answer, `"productCount":200,"products":[]`) {
		t.Errorf("OFF-01/S73 nothing changed: %d, %d bytes: %s", status, len(answer), answer)
	}
	many := make([]product, 20_001)
	for i := range many {
		many[i] = product{1_000_000_000 + int64(i), strings.Repeat("x", 16)}
	}
	if status, _, answer := send(t, app, setRequest(t, token, list(many[1:]))); status != 200 || strings.Count(answer, "1000") < 20_000 {
		t.Errorf("OFF-01/S71 as many as there may be: %d, %d bytes", status, len(answer))
	}
	if status, _, answer := send(t, app, setRequest(t, token, list(many))); status != 422 || !strings.Contains(answer, `"field":"products"`) {
		t.Errorf("OFF-01/S71 one more: %d %s", status, answer[:min(300, len(answer))])
	}
}
