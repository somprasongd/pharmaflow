package server_test

import (
	"io"
	"io/fs"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

var built = fstest.MapFS{
	"index.html":       {Data: []byte("<title>PharmaFlow</title>")},
	"assets/app-1.js":  {Data: []byte("run()")},
	"assets/style.css": {Data: []byte("body{}")},
	"sw.js":            {Data: []byte("keep()")},
}

func get(t *testing.T, pool *pgxpool.Pool, web fs.FS, path string) (int, string, string) {
	t.Helper()
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
	res, err := server.New("1.2.3", pool, web, nil).Test(req, patient)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	return res.StatusCode, res.Header.Get("Content-Type"), string(body)
}

func TestServer(t *testing.T) {
	dbtest.Alone(t, "each request has a second")
	pool := dbtest.New(t).App
	for _, c := range []struct {
		name, path string
		web        fs.FS
		status     int
		kind, body string
	}{
		{"health", "/api/health", built, 200, "application/json", `"version":"1.2.3"`},
		{"unknown api is not a page", "/api/nothing", built, 404, "application/json", `"code":"not_found"`},
		{"home", "/", built, 200, "text/html", "PharmaFlow"},
		{"file", "/assets/app-1.js", built, 200, "javascript", "run()"},
		{"file from an older version", "/assets/app-0.js", built, 404, "", ""},
		{"page routed in the browser", "/sale", built, 200, "text/html", "PharmaFlow"},
		{"web app not built", "/", fstest.MapFS{}, 404, "text/plain", "make build"},
	} {
		t.Run(c.name, func(t *testing.T) {
			status, kind, body := get(t, pool, c.web, c.path)
			if status != c.status || !strings.Contains(kind, c.kind) || !strings.Contains(body, c.body) {
				t.Errorf("%s: %d %q %s", c.path, status, kind, body)
			}
		})
	}
}

func TestWhatBrowsersAreTold(t *testing.T) {
	dbtest.Alone(t, "each request has a second")
	app := server.New("1.2.3", dbtest.New(t).App, built, nil)
	for path, status := range map[string]int{"/unknown-method": 501, "/": 200, "/sale": 200, "/assets/app-1.js": 200, "/assets/style.css": 200, "/assets/app-0.js": 404, "/api/health": 200, "/api/nothing": 404, "/api/me": 401} {
		method := http.MethodGet
		if status == 501 { // the library answers, before anything of ours
			method = "MADEUP"
		}
		req, _ := http.NewRequestWithContext(t.Context(), method, path, nil)
		res, err := app.Test(req, patient)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if res.StatusCode != status {
			t.Errorf("SYS-03/S69 %s: %d", path, res.StatusCode)
		}
		for name, want := range map[string]string{
			"Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
			"X-Content-Type-Options":  "nosniff",
			"Referrer-Policy":         "same-origin",
		} {
			if got := res.Header.Values(name); len(got) != 1 || got[0] != want {
				t.Errorf("SYS-03/S69 %s of %s: %q", name, path, got)
			}
		}
	}
}

func TestTheWorkerOfThePage(t *testing.T) {
	dbtest.Alone(t, "each request has a second")
	pool := dbtest.New(t).App
	for _, c := range []struct {
		path   string
		web    fs.FS
		status int
		kind   string
	}{
		{"/sw.js", built, 200, "javascript"},
		{"/", built, 200, "text/html"},
		{"/sale", built, 200, "text/html"},
		{"/sw.js", fstest.MapFS{"index.html": built["index.html"]}, 404, "text/plain"}, // a browser that has one keeps it
	} {
		req, _ := http.NewRequestWithContext(t.Context(), http.MethodGet, c.path, nil)
		res, err := server.New("1.2.3", pool, c.web, nil).Test(req, patient)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if kind := res.Header.Get("Content-Type"); res.StatusCode != c.status || !strings.Contains(kind, c.kind) || res.Header.Get("Cache-Control") != "no-cache" {
			t.Errorf("OFF-01/S12 %s: %d %q %q", c.path, res.StatusCode, kind, res.Header.Get("Cache-Control"))
		}
	}
}

func TestHealthWithoutDatabase(t *testing.T) {
	dbtest.Alone(t, "each request has a second")
	pool := dbtest.New(t).App
	pool.Close()
	status, _, body := get(t, pool, built, "/api/health")
	if status != 503 || !strings.Contains(body, `"code":"database_unavailable"`) {
		t.Errorf("%d %s", status, body)
	}
	if strings.Contains(body, "closed pool") {
		t.Error("the cause must stay in the log")
	}
}
