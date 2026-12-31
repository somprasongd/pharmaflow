package server_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

func TestTheWorkerHasTheHeadersOfThePage(t *testing.T) {
	dbtest.Alone(t, "each request has a second")
	app := server.New("1.2.3", dbtest.New(t).App, built, nil)
	ask := func(path string) (http.Header, string) {
		req, _ := http.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
		_, header, body := send(t, app, req)
		return header, body
	}
	page, _ := ask("/")
	_, worker := ask("/sw.js")
	line, code, _ := strings.Cut(worker, "\n")
	var told map[string]string
	text := strings.TrimSuffix(strings.TrimPrefix(line, "const PAGE_HEADERS = "), ";")
	if err := json.Unmarshal([]byte(text), &told); err != nil || code != "keep()" {
		t.Fatalf("OFF-01/S17 %v: %s", err, worker)
	}
	// Whatever else the server says about the page has to be decided here.
	for _, name := range []string{"Cache-Control", "Content-Type", "Content-Length", "Date", "X-Request-Id"} {
		page.Del(name)
	}
	if len(told) < 3 || len(told) != len(page) {
		t.Errorf("OFF-01/S17 the worker has %v, the page %v", told, page)
	}
	for name := range page {
		if told[name] != page.Get(name) {
			t.Errorf("OFF-01/S17 %s: %q, and the page has %q", name, told[name], page.Get(name))
		}
	}
	if _, again := ask("/sw.js"); again != worker {
		t.Error("OFF-01/S17 the worker is another one without a change")
	}
}

func TestVersionOfThePage(t *testing.T) {
	dbtest.Alone(t, "it reads the log of the program")
	d := dbtest.New(t)
	token := strings.Repeat("a", 43)
	if _, err := d.Owner.Exec(t.Context(), `insert into org.organization (name) values ('group');
		insert into org.legal_entity (organization_id, name) values (1, 'a');
		insert into org.shop (legal_entity_id, name) values (1, 'one');
		insert into org.staff (organization_id, name) values (1, 'สมหญิง');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner');
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'ลูกค้าสมมติ', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('`+token+`'))`); err != nil {
		t.Fatal(err)
	}
	const now, before = "Now_456789-12345", "Old_456789-12345"
	all := logged(t)
	app := server.New("1.2.3", d.App, fstest.MapFS{"index.html": {Data: []byte(`<meta name="version" content="` + now + `" /><title>PharmaFlow</title>`)}}, nil)
	ask := func(version, cookie string) {
		req, _ := http.NewRequestWithContext(t.Context(), http.MethodGet, "/api/device", nil)
		req.Header.Set("X-Page-Version", version)
		req.Header.Set("Cookie", "__Host-pharmaflow="+cookie)
		status, header, _ := send(t, app, req)
		if want := map[bool]int{true: 200, false: 401}[cookie == token]; status != want || header.Get("X-Page-Version") != now {
			t.Errorf("OFF-01/S19 %q: %d, the server has %q", version, status, header.Get("X-Page-Version"))
		}
	}
	for range 3 {
		ask(before, token)
		ask(now, token)
	}
	ask("", token)
	ask("Nobody_789-12345", "nobody")
	ask("Madeup-Customer", token)
	text := all()
	private(t, text)
	has(t, text, `"device":1`, `"page":"`+before+`"`, `"page":"unknown"`)
	if n := strings.Count(text, "another version"); n != 2 || strings.Contains(text, "Nobody") {
		t.Errorf("OFF-01/S19 %d lines:\n%s", n, text)
	}
}
