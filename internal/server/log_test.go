package server_test

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gofiber/fiber/v3"
	fiberlog "github.com/gofiber/fiber/v3/log"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
	"github.com/somprasongd/pharmaflow/internal/server"
)

// A customer who does not exist, and what a shop may never write down in a log.
var madeUp = []string{"สมหญิง", "ลูกค้าสมมติ", "Madeup-Customer", "แพ้ยาสมมติเอ", "HbA1c-99.9", "080-000-0000"}

var everything = strings.Join(madeUp, " ")

// brokenDisk stands for the built web app and breaks with customer data in hand.
type brokenDisk struct{ how func() error }

func (b brokenDisk) Open(name string) (fs.File, error) {
	if name == "index.html" {
		return nil, b.how()
	}
	return nil, fs.ErrNotExist
}

// logged opens the log in a new folder. The function it returns closes it and gives all that was
// written there and to stderr.
func logged(t *testing.T) func() string {
	t.Helper()
	dir := t.TempDir()
	screen, err := os.Create(filepath.Join(t.TempDir(), "stderr"))
	if err != nil {
		t.Fatal(err)
	}
	old := os.Stderr
	os.Stderr = screen
	done := log.Open(filepath.Join(dir, "logs"))
	restore := func() { done(); os.Stderr = old; _ = screen.Close() }
	t.Cleanup(restore)
	return func() string {
		restore()
		var all strings.Builder
		for _, place := range []fs.FS{os.DirFS(filepath.Join(dir, "logs")), os.DirFS(filepath.Dir(screen.Name()))} {
			names, err := fs.Glob(place, "*")
			if err != nil || len(names) == 0 {
				t.Fatal("nothing was written:", err)
			}
			for _, name := range names {
				text, err := fs.ReadFile(place, name)
				if err != nil {
					t.Fatal(err)
				}
				all.Write(text)
			}
		}
		return all.String()
	}
}

// private fails when anything of the customer is in text, also in the way that a URL or JSON writes it.
func private(t *testing.T, text string) {
	t.Helper()
	for _, word := range madeUp {
		for _, form := range []string{word, url.QueryEscape(word), url.PathEscape(word), strings.Trim(fmt.Sprintf("%+q", word), `"`)} {
			if strings.Contains(strings.ToLower(text), strings.ToLower(form)) {
				t.Errorf("%q is in the log:\n%s", form, text)
				return
			}
		}
	}
}

func has(t *testing.T, text string, want ...string) {
	t.Helper()
	for _, w := range want {
		if !strings.Contains(text, w) {
			t.Errorf("%s is not in the log:\n%s", w, text)
		}
	}
}

func request(t *testing.T, method, body string) *http.Request {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, "/customers/"+url.PathEscape(everything)+"?allergy="+url.QueryEscape(everything), strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Cookie", "name="+url.QueryEscape(everything))
	req.Header.Set("X-Request-Id", "Madeup-Customer")
	req.Header.Set("User-Agent", "Madeup-Customer")
	return req
}

func send(t *testing.T, app *fiber.App, req *http.Request) (int, http.Header, string) {
	t.Helper()
	res, err := app.Test(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	return res.StatusCode, res.Header, string(body)
}

func TestLogKeepsCustomersOut(t *testing.T) {
	data := dbtest.New(t)

	t.Run("log/S7 a page breaks while the address holds customer data", func(t *testing.T) {
		all := logged(t)
		app := server.New("1.2.3", data.App, brokenDisk{func() error { panic(everything) }})
		status, _, body := send(t, app, request(t, http.MethodGet, ""))
		text := all()
		if status != 500 {
			t.Error(status)
		}
		private(t, text)
		private(t, body)
		has(t, text, "request failed", `"GET /*"`)
	})

	t.Run("log/S7 the database does not answer", func(t *testing.T) {
		all := logged(t)
		other := dbtest.As(t, "no_such_database", "pharmaflow_app")
		req := request(t, http.MethodGet, "")
		req.URL.Path = "/api/health"
		status, header, _ := send(t, server.New("1.2.3", other, built), req)
		text := all()
		if status != 503 {
			t.Error(status)
		}
		private(t, text)
		has(t, text, "database does not answer", `"code":"3D000"`, header.Get("X-Request-Id"))
	})

	t.Run("log/S7 requests that are wrong or not even HTTP", func(t *testing.T) {
		all := logged(t)
		app := server.New("1.2.3", data.App, built)
		send(t, app, request(t, http.MethodPost, `{"name":"`+everything+`"`))
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		go func() { _ = app.Listener(listener, fiber.ListenConfig{DisableStartupMessage: true}) }()
		defer func() { _ = app.Shutdown() }()
		path := "/" + url.PathEscape(everything)
		for _, c := range []struct {
			text   string
			status int
		}{
			{everything + "\r\n\r\n", 400},
			{"GET " + path + " HTTP/1.1\r\nHost: shop\r\n" + everything + "\r\n\r\n", 400},
			{"POST " + path + " HTTP/1.1\r\nHost: shop\r\nContent-Length: " + everything + "\r\n\r\n", 400},
			{"POST " + path + " HTTP/1.1\r\nHost: shop\r\nTransfer-Encoding: Madeup-Customer\r\n\r\n", 501}, // this one is logged
		} {
			conn, err := net.Dial("tcp", listener.Addr().String())
			if err != nil {
				t.Fatal(err)
			}
			_, _ = io.WriteString(conn, c.text)
			res, err := http.ReadResponse(bufio.NewReader(conn), nil)
			if err != nil {
				t.Fatal(err)
			}
			body, _ := io.ReadAll(res.Body)
			_ = res.Body.Close()
			_ = conn.Close()
			private(t, string(body))
			if want := c.status; res.StatusCode != want && (want != 501 || res.StatusCode != 500) {
				t.Errorf("%d for %q", res.StatusCode, c.text)
			}
		}
		text := all()
		private(t, text)
		has(t, text, "request failed")
	})

	// These two add an address to the real server, because no module keeps customers yet.
	t.Run("log/S8 the database refuses a row", func(t *testing.T) {
		all := logged(t)
		app := server.New("1.2.3", data.App, built)
		for i, sql := range []string{
			`insert into customer_madeup values ($1), ($1)`, // "Key (name)=(...) already exists" is in the detail
			`select $1::text::bigint`,                       // the value is in the message
		} {
			app.Post(fmt.Sprintf("/test/%d/*", i), func(c fiber.Ctx) error {
				tx, err := data.Owner.Begin(c.Context())
				if err != nil {
					return err
				}
				defer func() { _ = tx.Rollback(c.Context()) }()
				if _, err := tx.Exec(c.Context(), `create temporary table customer_madeup (name text constraint customer_name_once unique)`); err != nil {
					return err
				}
				_, err = tx.Exec(c.Context(), sql, everything)
				return fmt.Errorf("save %s: %w", everything, err)
			})
			req := request(t, http.MethodPost, `{"name":"`+everything+`"}`)
			req.URL.Path = fmt.Sprintf("/test/%d/%s", i, everything)
			status, _, body := send(t, app, req)
			if status != 500 {
				t.Error(status)
			}
			private(t, body)
		}
		text := all()
		private(t, text)
		has(t, text, `"code":"23505"`, `"constraint":"customer_name_once"`, `"code":"22P02"`)
	})

	t.Run("log/S9 the code breaks with a customer in hand", func(t *testing.T) {
		type customer struct{ Name, Allergy string }
		all := logged(t)
		app := server.New("1.2.3", data.App, built)
		values := []any{everything, customer{everything, everything}, errors.New(everything), map[string]string{everything: everything}}
		for i, value := range values {
			app.Post(fmt.Sprintf("/test/%d/*", i), func(fiber.Ctx) error { panic(value) })
			req := request(t, http.MethodPost, everything)
			req.URL.Path = fmt.Sprintf("/test/%d/%s", i, everything)
			status, _, body := send(t, app, req)
			if status != 500 || !strings.Contains(body, `"code":"internal"`) {
				t.Error(status, body)
			}
			private(t, body)
		}
		text := all()
		private(t, text)
		has(t, text, `"string"`, `"server_test.customer"`, `"*errors.errorString"`, `"map[string]string"`, "log_test.go:")
	})

	t.Run("log/S10 Fiber writes a line of its own", func(t *testing.T) {
		all := logged(t)
		server.New("1.2.3", data.App, built)
		fiberlog.Errorf("bad value %s", everything)
		text := all()
		private(t, text)
		has(t, text, "log_test.go:")
	})
}

func TestRequestID(t *testing.T) {
	t.Run("log/S12 the answer and the log line have the same number", func(t *testing.T) {
		all := logged(t)
		app := server.New("1.2.3", nil, brokenDisk{func() error { panic(everything) }})
		_, first, _ := send(t, app, request(t, http.MethodGet, ""))
		_, second, _ := send(t, app, request(t, http.MethodGet, ""))
		a, b := first.Get("X-Request-Id"), second.Get("X-Request-Id")
		if len(a) < 20 || a == b {
			t.Errorf("%q %q", a, b)
		}
		var ids []string
		for l := range strings.Lines(all()) {
			var line struct{ RequestID string }
			if json.Unmarshal([]byte(l), &line) == nil {
				ids = append(ids, line.RequestID)
			}
		}
		if len(ids) != 2 || ids[0] != a || ids[1] != b {
			t.Errorf("%q in the log, %q and %q in the answers", ids, a, b)
		}
	})
}
