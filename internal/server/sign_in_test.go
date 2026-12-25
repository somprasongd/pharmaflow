package server

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

const (
	login, password = "made-up.owner", "ประโยคสมมติสำหรับทดสอบ"
	firstPIN        = "271604"
	secondPIN       = "830592"
)

// browser keeps the cookie that the program gave, as a real one does.
type browser struct {
	app    *fiber.App
	cookie *http.Cookie
}

func (b *browser) send(t *testing.T, method, path, body string, headers ...string) (int, string) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, "http://shop.test"+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if method != http.MethodGet { // also without a body (SYS-02/S26)
		req.Header.Set("Content-Type", "application/json")
	}
	if b.cookie != nil {
		req.AddCookie(&http.Cookie{Name: b.cookie.Name, Value: b.cookie.Value})
	}
	for i := 0; i < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	res, err := b.app.Test(req, fiber.TestConfig{Timeout: 0})
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	for _, c := range res.Cookies() {
		b.cookie = c
	}
	text, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(text)
}

// must is send for what has to work. It gives the answer.
func (b *browser) must(t *testing.T, status int, method, path, body string) string {
	t.Helper()
	got, text := b.send(t, method, path, body)
	if got != status {
		t.Fatalf("%s %s: %d %s, want %d", method, path, got, text, status)
	}
	return text
}

func signInBody(password, shop, device, name string, takeOver bool) string {
	return fmt.Sprintf(`{"login":%q,"password":%q,"shopId":%s,"deviceId":%s,"newDevice":%s,"takeOver":%t}`, login, password, shop, device, name, takeOver)
}

// The way of a new shop, from an empty database to somebody who works, through the program as it runs.
func TestFromFirstShopToWork(t *testing.T) {
	dir := t.TempDir()
	closeLog := log.Open(dir)
	d := dbtest.New(t)
	if _, err := org.New(db.New(d.App)).CreateFirstShop(t.Context(), org.FirstShop{Organization: "กลุ่มสมมติ", LegalEntity: "บริษัทสมมติ", Shop: "ร้านสมมติ", Owner: "สมมติ เจ้าของ", Login: login, Password: password}); err != nil {
		t.Fatal(err)
	}
	app := func() *fiber.App { return New("1.2.3", d.App, fstest.MapFS{}) }
	b := &browser{app: app()}

	if text := b.must(t, 200, "POST", "/api/device/sign-in", signInBody(password, "null", "null", "null", false)); text != `[{"devices":[],"id":1,"name":"ร้านสมมติ"}]` || b.cookie != nil {
		t.Errorf("SYS-03/S2 nothing is chosen: %s, cookie %v", text, b.cookie)
	}
	b.must(t, 204, "POST", "/api/device/sign-in", signInBody(password, "1", "null", `"เครื่องหน้าร้าน"`, false))
	c := b.cookie
	if c == nil || c.Name != "__Host-pharmaflow" || !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteStrictMode || c.Path != "/" || c.Domain != "" || len(c.Value) != 43 || c.MaxAge < 86400 {
		t.Fatalf("SYS-03/S1 the cookie: %+v", c)
	}
	if n := count(t, d.Owner, `select count(*) from org.device_session where token_hash = sha256(convert_to('`+c.Value+`', 'UTF8')) and ended_at is null`); n != 1 {
		t.Errorf("SYS-03/S1 %d sessions have the hash of the cookie", n)
	}

	b.app = app() // the program starts again
	if text := b.must(t, 200, "GET", "/api/device", ""); text != `{"device":"เครื่องหน้าร้าน","people":[{"id":1,"name":"สมมติ เจ้าของ"}],"shop":"ร้านสมมติ"}` {
		t.Errorf("SYS-03/S10 a locked screen: %s", text)
	}
	if status, text := b.send(t, "GET", "/api/me", ""); status != 401 || !strings.Contains(text, `"code":"locked"`) {
		t.Errorf("SYS-03/S10 who am I, locked: %d %s", status, text)
	}
	unlock := func(pin string) string { return fmt.Sprintf(`{"staffId":1,"pin":%q}`, pin) }
	if status, text := b.send(t, "POST", "/api/device/unlock", unlock(firstPIN)); status != 409 || !strings.Contains(text, `"code":"no_pin"`) {
		t.Errorf("SYS-03/S31 no PIN yet: %d %s", status, text)
	}
	account := fmt.Sprintf(`{"login":%q,"password":%q}`, login, password)
	var made struct {
		Code    string
		Minutes int
	}
	if err := json.Unmarshal([]byte(b.must(t, 200, "POST", "/api/staff/1/pin-code", account)), &made); err != nil || len(made.Code) != 8 || made.Minutes != 15 {
		t.Fatalf("SYS-03/S21 %v: %d digits for %d minutes", err, len(made.Code), made.Minutes)
	}
	b.must(t, 204, "POST", "/api/staff/1/pin", fmt.Sprintf(`{"code":%q,"newPin":%q}`, made.Code, firstPIN))
	if status, text := b.send(t, "POST", "/api/device/unlock", unlock("999999")); status != 403 || !strings.Contains(text, `"code":"wrong_pin"`) {
		t.Errorf("SYS-03/S16 a wrong PIN: %d %s", status, text)
	}
	b.must(t, 204, "POST", "/api/device/unlock", unlock(firstPIN))
	me := b.must(t, 200, "GET", "/api/me", "")
	for _, want := range []string{`"id":1`, `"name":"สมมติ เจ้าของ"`, `"roles":["owner"]`, `"manage-shop"`, `"shop":"ร้านสมมติ"`, `"device":"เครื่องหน้าร้าน"`, `"deviceCode":"A"`, `"idleSeconds":600`} {
		if !strings.Contains(me, want) {
			t.Errorf("SYS-03/S15 %s is not in %s", want, me)
		}
	}
	if strings.Contains(me, `"dispense-controlled"`) {
		t.Errorf("SYS-03/S15 a right that this person does not have: %s", me)
	}
	b.must(t, 200, "GET", "/api/staff", "") // a real right, through a real session
	b.must(t, 204, "POST", "/api/me/pin", fmt.Sprintf(`{"pin":%q,"newPin":%q}`, firstPIN, secondPIN))
	b.must(t, 204, "POST", "/api/device/active", "")
	b.must(t, 204, "POST", "/api/device/lock", "")
	if status, text := b.send(t, "GET", "/api/staff", ""); status != 401 || !strings.Contains(text, `"code":"locked"`) {
		t.Errorf("SYS-03/S12 after locking: %d %s", status, text)
	}
	if text := b.must(t, 204, "POST", "/api/staff/1/lift-pause", account); text != "" {
		t.Errorf("SYS-03/S20 %s", text)
	}

	second := &browser{app: b.app}
	if status, text := second.send(t, "POST", "/api/device/sign-in", signInBody(password, "null", "1", "null", false)); status != 409 || !strings.Contains(text, `"code":"device_in_use"`) || second.cookie != nil {
		t.Errorf("SYS-03/S3 somebody is this device: %d %s", status, text)
	}
	second.must(t, 204, "POST", "/api/device/sign-in", signInBody(password, "null", "1", "null", true))
	if status, text := b.send(t, "GET", "/api/device", ""); status != 401 || !strings.Contains(text, `"code":"signed_out"`) {
		t.Errorf("SYS-03/S3 the older browser: %d %s", status, text)
	}

	// Something that is wrong with the request, or with the database, names no secret either.
	b.send(t, "POST", "/api/device/sign-in", `{"login":1,"password":"`+password+`"}`)
	if _, err := d.Owner.Exec(t.Context(), "alter table org.pin_attempt rename to gone"); err != nil {
		t.Fatal(err)
	}
	if status, text := second.send(t, "POST", "/api/device/unlock", unlock("999999")); status != 500 || strings.Contains(text, "wrong_pin") {
		t.Errorf("SYS-03/S16 a wrong PIN that cannot be saved: %d %s", status, text)
	}
	closeLog()
	secrets := []string{password, made.Code, firstPIN, secondPIN, "999999", c.Value, second.cookie.Value, "สมมติ เจ้าของ", login}
	files, _ := fs.Glob(os.DirFS(dir), "*")
	written := ""
	for _, name := range files {
		text, err := fs.ReadFile(os.DirFS(dir), name)
		if err != nil {
			t.Fatal(err)
		}
		written += string(text)
	}
	if !strings.Contains(written, "/api/device/unlock") {
		t.Errorf("SYS-03/S27 the log says nothing about the failure: %s", written)
	}
	// Every table, but for the names of people where they belong.
	var tables []string
	if err := d.Owner.QueryRow(t.Context(), `select array_agg(c.oid::regclass::text) from pg_class c join pg_namespace n on n.oid = c.relnamespace
		where c.relkind = 'r' and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'`).Scan(&tables); err != nil {
		t.Fatal(err)
	}
	filled := 0
	for _, name := range tables {
		var text string
		if err := d.Owner.QueryRow(t.Context(), "select coalesce(string_agg(r::text, ' '), '') from "+name+" r").Scan(&text); err != nil {
			t.Fatal(err)
		}
		if text != "" {
			filled++
		}
		known := map[string][]string{"org.staff": {"สมมติ เจ้าของ"}, "org.account": {login}}[name]
		for i, secret := range secrets {
			if (strings.Contains(text, secret) || strings.Contains(text, hex.EncodeToString([]byte(secret)))) && !slices.Contains(known, secret) {
				t.Errorf("SYS-03/S27 secret %d is in %s", i, name)
			}
		}
	}
	if filled < 10 {
		t.Errorf("SYS-03/S27 looked in only %d tables with rows", filled)
	}
	for i, secret := range secrets {
		if strings.Contains(written, secret) {
			t.Errorf("SYS-03/S27 secret %d is in the log", i)
		}
	}
}

func TestOtherSitesAreRefused(t *testing.T) {
	c, _ := start(t, []byte(goodsSpec), &goods{})
	b := &browser{app: c.app}
	c.who = in(1, boss).who
	for name, r := range map[string]struct {
		headers []string
		refused bool
	}{
		"another site":                  {[]string{"Sec-Fetch-Site", "cross-site"}, true},
		"another program of the server": {[]string{"Sec-Fetch-Site", "same-site"}, true},
		"an old browser, another site":  {[]string{"Origin", "http://evil.test"}, true},
		"an old browser, another port":  {[]string{"Origin", "http://shop.test:81"}, true},
		"a page without an address":     {[]string{"Origin", "null"}, true},
		"our page":                      {[]string{"Sec-Fetch-Site", "same-origin", "Origin", "http://shop.test"}, false},
		"an old browser, our page":      {[]string{"Origin", "http://shop.test"}, false},
		"no browser":                    {nil, false},
	} {
		// Every way to write an address is refused before the module, also one that has no operation.
		for _, path := range []string{"/api/test-open", "/API/Test-Open", "/api/nowhere"} {
			status, text := b.send(t, "POST", path, "{}", r.headers...)
			if strings.Contains(text, `"code":"other_site"`) != r.refused || r.refused && status != http.StatusForbidden {
				t.Errorf("SYS-03/S29 %s to %s: %d %s", name, path, status, text)
			}
		}
	}
}
