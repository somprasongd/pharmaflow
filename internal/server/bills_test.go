package server_test

import (
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

func TestBillsOfADevice(t *testing.T) {
	text := logged(t)
	d := dbtest.New(t)
	token := strings.Repeat("a", 43)
	if err := dbtest.Exec(t, d.Owner, `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a');
		insert into org.shop (legal_entity_id, name) values (1, 'one'), (1, 'two'); insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'); insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (1, 'B', 'หลังร้าน', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('`+token+`')), (1, 2, 1, sha256('`+strings.Repeat("b", 43)+`'))`); err != nil {
		t.Fatal(err)
	}
	app := server.New("1.2.3", d.App, fstest.MapFS{}, nil)
	const bills = "/api/bills?seq=1&shop=2&device=2&event=00000000-0000-4000-8000-00000000000"
	bill := `{"no":"RX-1","soldAt":"2026-12-01T10:15:00+07:00","rulesVersion":1,"shop":{"name":"` + madeUp[0] + `"},"shopId":2,"deviceId":2}`
	change := func(*http.Request) {} // of the next one
	asks := func(scenario, token, path, kind, body string, status int, want string) {
		t.Helper()
		method := http.MethodPost
		if kind == "" {
			method = http.MethodGet
		}
		req, err := http.NewRequestWithContext(t.Context(), method, "http://shop.test"+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", kind)
		req.Header.Set("Cookie", "__Host-pharmaflow="+token)
		change(req)
		change = func(*http.Request) {}
		if got, _, answer := send(t, app, req); got != status || !strings.Contains(answer, want) {
			t.Errorf("%s %s: %d %s, want %d %s", scenario, path, got, answer, status, want)
		}
	}
	sends := func(scenario, token, event, bill string, status int, want string) {
		t.Helper()
		asks(scenario, token, bills+event, "application/vnd.pharmaflow.bill+json", bill, status, want)
	}
	sends("BIL-01/S14 locked", token, "1", bill, 200, `{"result":"recorded","billId":1,"checks":5}`)
	if got := dbtest.Rows(t, d.Owner, "select concat_ws(' ', shop_id, device_id) from sale.sale"); got != "1 1" {
		t.Errorf("BIL-01/S14 the bill is of %s", got)
	}
	sends("BIL-01/S14 nobody", "", "2", bill, 401, `"code":"signed_out"`)
	sends("BIL-01/S16", token, "3", `{"`+madeUp[0], 200, `"kept"`)
	sends("BIL-01/S17", token, "4", strings.Repeat(" ", 300<<10), 409, `"code":"bill_not_kept"`)
	asks("BIL-01/S14 a type that another web site could send", token, bills+"1", "text/plain", bill, 415, "")

	change = func(r *http.Request) { r.Header.Set("Content-Length", "20000") }
	sends("BIL-01/S16 the line is cut", token, "6", bill+strings.Repeat(" ", 12000), 503, `"code":"upload_slow"`)
	if n := dbtest.Rows(t, d.Owner, "select count(*)::text from sale.sale_sent where event_id::text like '%6'"); n != "0" {
		t.Errorf("BIL-01/S16 a part of a bill is kept: %s", n)
	}
	change = func(r *http.Request) { r.ContentLength, r.TransferEncoding = -1, []string{"chunked"} }
	sends("BIL-01/S16 without a length", token, "1", bill, 200, `{"result":"same"`)

	if err := dbtest.Exec(t, d.Owner, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception '%', new.printed_name; end $$;
		create trigger fail before insert on sale.sale_line for each row execute function public.fail()`); err != nil {
		t.Fatal(err)
	}
	line := `,"lines":[{"product":1,"name":"` + madeUp[0] + `","unit":1,"unitName":"","factor":1,"qty":1,"from":""}]}`
	sends("BIL-01/S19", token, "5", strings.TrimSuffix(bill, "}")+line, 200, `"kept"`)

	held := "select concat_ws(' ', (select count(*) from sale.sale), (select count(*) from sale.sale_sent))"
	before := dbtest.Rows(t, d.Owner, held)
	if err := dbtest.Exec(t, d.Owner, `update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'x' where id = 1; update org.device_session set ended_at = now(), ended_by = 1 where device_id = 1`); err != nil {
		t.Fatal(err)
	}
	sends("BIL-01/S21", token, "6", bill, 401, `"code":"device_revoked"`)
	asks("BIL-01/S21 as everywhere else", token, "/api/device", "", "", 401, `"code":"signed_out"`)
	if err := dbtest.Exec(t, d.Owner, "update org.device_session set ended_at = now(), ended_by = 1 where device_id = 2"); err != nil {
		t.Fatal(err)
	}
	sends("BIL-01/S21 signed out, and not revoked", strings.Repeat("b", 43), "7", bill, 401, `"code":"signed_out"`)
	if after := dbtest.Rows(t, d.Owner, held); after != before {
		t.Errorf("BIL-01/S21 %s, before it was %s", after, before)
	}
	log := text()
	has(t, log, "a bill could not be recorded")
	private(t, log)
}
