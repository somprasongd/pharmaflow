package server_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

func TestTheWorkerHasTheHeadersOfThePage(t *testing.T) {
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
