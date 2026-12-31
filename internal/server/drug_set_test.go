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

func TestDrugSetOfADevice(t *testing.T) {
	dbtest.Alone(t, "each request has a second")
	d := dbtest.NewWithCentralData(t)
	token, second := strings.Repeat("a", 43), strings.Repeat("b", 43)
	if err := dbtest.Exec(t, d.Owner, `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a');
		insert into org.shop (legal_entity_id, name) values (1, 'one'); insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'); insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (1, 'B', 'หลังร้าน', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('`+token+`')), (1, 2, 1, sha256('`+second+`'))`); err != nil {
		t.Fatal(err)
	}
	app := server.New("1.2.3", d.App, fstest.MapFS{}, nil)
	asks := func(token, have, accept string) (int, http.Header, string) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://shop.test/api/sale-set/drugs?shop=2&device=2&have="+have, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Cookie", "__Host-pharmaflow="+token)
		req.Header.Set("Accept-Encoding", accept)
		return send(t, app, req)
	}
	is := func(what, token, have string, status int, want string) {
		t.Helper()
		if got, header, answer := asks(token, have, ""); got != status || !strings.Contains(answer, want) || header.Get("Cache-Control") != "no-store" {
			t.Errorf("OFF-01/S85 %s: %d, kept as %q: %s", what, got, header.Get("Cache-Control"), answer[:min(300, len(answer))])
		}
	}
	status, header, all := asks(token, "", "")
	var set struct{ Version string }
	if err := json.Unmarshal([]byte(all), &set); err != nil || status != 200 || header.Get("Content-Encoding") != "" || !strings.Contains(all, `"deviceId":1,"shopId":1,`) {
		t.Fatalf("OFF-01/S85 locked: %d, %v, %s", status, err, all[max(0, len(all)-200):])
	}
	for part, want := range map[string]int{`"kind":"disease"`: 2 * 23, `"kind":"gene"`: 2 * 3, `"kind":"state"`: 3, `"kind":"age"`: 2, `"code":"allergy_`: 12, `"code":"WRN-`: 17 + 325, `"code":"INT-`: 316, `"code":"`: 2*(23+3) + 3 + 2 + 12 + 17 + 325 + 316, `"knowsGroupMembers":false`: 1} {
		if got := strings.Count(all, part); got != want {
			t.Errorf("OFF-01/S82 OFF-01/S83 OFF-01/S350 of the central data: %d times %s, want %d", got, part, want)
		}
	}
	_, header, small := asks(token, "", "gzip")
	from, err := gzip.NewReader(strings.NewReader(small))
	if err != nil || header.Get("Content-Encoding") != "gzip" || len(small) > len(all)/3 {
		t.Fatalf("OFF-01/S85 %d of %d bytes: %v", len(small), len(all), err)
	}
	if again, err := io.ReadAll(from); err != nil || string(again) != all {
		t.Errorf("OFF-01/S85 another content: %d and %d bytes, %v", len(again), len(all), err)
	}
	if _, _, same := asks(token, set.Version, ""); len(same) > 200 || !strings.Contains(same, `"data":null,`) {
		t.Errorf("OFF-01/S84 the device has it: %d bytes, %s", len(same), same[:min(300, len(same))])
	}
	is("nobody", "", "", 401, `"code":"signed_out"`)

	if err := dbtest.Exec(t, d.Owner, "update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'x' where id = 1; update org.device_session set ended_at = now(), ended_by = 1 where device_id = 1"); err != nil {
		t.Fatal(err)
	}
	is("revoked", token, set.Version, 401, `"code":"device_revoked"`)
	if err := dbtest.Exec(t, d.Owner, "revoke select on catalog.shop_product from pharmaflow_app"); err != nil { // the last thing that it reads
		t.Fatal(err)
	}
	is("it fails halfway", second, "", 500, `"code":"internal"`)
	if err := dbtest.Exec(t, d.Owner, "update org.device_session set ended_at = now(), ended_by = 1 where device_id = 2"); err != nil {
		t.Fatal(err)
	}
	is("signed out, and not revoked", second, "", 401, `"code":"signed_out"`)
}
