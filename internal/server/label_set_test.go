package server_test

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
	"github.com/somprasongd/pharmaflow/internal/server"
)

func TestLabelSetOfADevice(t *testing.T) {
	d := dbtest.New(t)
	exec := func(sql string) {
		t.Helper()
		if err := dbtest.Exec(t, d.Owner, sql); err != nil {
			t.Fatal(err)
		}
	}
	token, second := strings.Repeat("a", 43), strings.Repeat("b", 43)
	exec(`insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a');
		insert into org.shop (legal_entity_id, name) values (1, 'one'); insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'); insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (1, 'B', 'หลังร้าน', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('` + token + `')), (1, 2, 1, sha256('` + second + `'));
		insert into catalog.product (organization_id, trade_name) select 1, 'Sommut ' || n from generate_series(1, 200) n; insert into catalog.shop_product (shop_id, product_id) select 1, id from catalog.product`)
	app := server.New("1.2.3", d.App, fstest.MapFS{}, nil)
	asks := func(token, path, accept string) (int, http.Header, string) {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://shop.test/api/sale-set"+path, nil)
		if err != nil {
			t.Error(err)
			return 0, nil, ""
		}
		req.Header.Set("Cookie", "__Host-pharmaflow="+token)
		req.Header.Set("Accept-Encoding", accept)
		res, err := app.Test(req, fiber.TestConfig{Timeout: 0})
		if err != nil {
			t.Error(err)
			return 0, nil, ""
		}
		defer res.Body.Close()
		body, err := io.ReadAll(res.Body)
		if err != nil {
			t.Error(err)
		}
		return res.StatusCode, res.Header, string(body)
	}
	is := func(what, token, path string, status int, want string) {
		t.Helper()
		if got, header, answer := asks(token, path, ""); got != status || !strings.Contains(answer, want) || header.Get("Cache-Control") != "no-store" {
			t.Errorf("%s: %d, kept as %q: %s", what, got, header.Get("Cache-Control"), answer[:min(300, len(answer))])
		}
	}
	status, header, all := asks(token, "/labels?shop=2&device=2", "")
	var set struct{ TextsVersion, ProductsVersion string }
	if err := json.Unmarshal([]byte(all), &set); err != nil || status != 200 || header.Get("Content-Encoding") != "" || !strings.Contains(all, `"deviceId":1,`) || !strings.Contains(all, `"shopId":1,`) || strings.Count(all, `"noneBecause":"ingredients_unknown"`) != 200 {
		t.Fatalf("OFF-01/S364 locked: %d, %v, %s", status, err, all[:min(300, len(all))])
	}
	_, header, small := asks(token, "/labels", "gzip")
	from, err := gzip.NewReader(strings.NewReader(small))
	if err != nil || header.Get("Content-Encoding") != "gzip" || len(small) > len(all)/3 {
		t.Fatalf("OFF-01/S364 %d of %d bytes: %v", len(small), len(all), err)
	}
	if again, err := io.ReadAll(from); err != nil || string(again) != all {
		t.Errorf("OFF-01/S364 another content: %d and %d bytes, %v", len(again), len(all), err)
	}
	if _, _, same := asks(token, "/labels?haveTexts="+set.TextsVersion+"&haveProducts="+set.ProductsVersion, ""); len(same) > 200 || !strings.Contains(same, `"products":null,`) || !strings.Contains(same, `"texts":null,`) {
		t.Errorf("OFF-01/S362 the device has both: %s", same[:min(300, len(same))])
	}
	is("OFF-01/S364 nobody", "", "/labels", 401, `"code":"signed_out"`)

	// The labels wait for something that the test holds.
	hold, err := d.Owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(context.WithoutCancel(t.Context())) }()
	if _, err := hold.Exec(t.Context(), "lock table drugref.label in access exclusive mode"); err != nil {
		t.Fatal(err)
	}
	first := make(chan string, 1)
	go func() { status, _, _ := asks(token, "/labels", ""); first <- fmt.Sprint(status) }()
	for end := time.Now().Add(20 * time.Second); dbtest.Rows(t, d.Owner, "select count(*)::text from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()") == "0" && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
	}
	is("OFF-01/S365 asked twice at once", token, "/labels", 429, `"code":"labels_busy"`)
	is("OFF-01/S365 the set to sell with", token, "", 200, `"productCount":200`)
	is("OFF-01/S365 what drugs are checked with", token, "/drugs", 200, `"data":{`)
	if len(first) > 0 {
		t.Error("OFF-01/S365 the first one did not wait")
	}
	if err := hold.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := soon.From(t, "the labels", first); got != "200" {
		t.Errorf("OFF-01/S365 the first one: %s", got)
	}
	is("OFF-01/S365 after the first one", token, "/labels", 200, `"textsVersion":"`)

	exec("revoke select on drugref.label_target from pharmaflow_app") // the last thing that it reads
	is("OFF-01/S364 it fails halfway", second, "/labels", 500, `"code":"internal"`)
	is("OFF-01/S365 the set to sell with, when labels fail", second, "", 200, `"productCount":200`)
	is("OFF-01/S365 what drugs are checked with, when labels fail", second, "/drugs", 200, `"data":{`)
	exec("update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'x' where id = 1; update org.device_session set ended_at = now(), ended_by = 1")
	is("OFF-01/S364 revoked", token, "/labels", 401, `"code":"device_revoked"`)
	is("OFF-01/S364 signed out, and not revoked", second, "/labels", 401, `"code":"signed_out"`)
}
