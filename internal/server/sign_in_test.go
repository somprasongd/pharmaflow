package server

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

const (
	login, phrase = "made-up.owner", "ประโยคสมมติสำหรับทดสอบ"
	firstPIN      = "271604"
	secondPIN     = "830592"
	secondPhrase  = "ประโยคใหม่ที่สมมติขึ้นมา"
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
	if method != http.MethodGet {
		req.Header.Set("Content-Type", "application/json")
	}
	if b.cookie != nil {
		req.Header.Set("Cookie", b.cookie.Name+"="+b.cookie.Value)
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

func TestIsThereNoShopYet(t *testing.T) {
	d := dbtest.New(t)
	b := &browser{app: New("1.2.3", d.App, fstest.MapFS{}, nil)}
	const path, with = "/api/first-shop", `{"isNeeded":false}`
	if got := b.must(t, 200, "GET", path, ""); got != `{"isNeeded":true}` {
		t.Errorf("SYS-03/S109 an empty database: %s", got)
	}
	if _, err := org.New(db.New(d.App)).CreateFirstShop(t.Context(), org.FirstShop{Organization: "กลุ่มสมมติ", LegalEntity: "บริษัทสมมติ", Shop: "ร้านสมมติ", Owner: "สมมติ เจ้าของ", Login: login, Password: phrase}); err != nil {
		t.Fatal(err)
	}
	if got := b.must(t, 200, "GET", path, ""); got != with {
		t.Errorf("SYS-03/S109 with a shop: %s", got)
	}
	if _, err := d.Owner.Exec(t.Context(), "insert into org.shop (legal_entity_id, name) values (1, 'สมมติ สอง'); insert into org.staff (organization_id, name) values (1, 'สมมติ คนที่สอง')"); err != nil {
		t.Fatal(err)
	}
	if got := b.must(t, 200, "GET", path, ""); got != with {
		t.Errorf("SYS-03/S109 with more shops and people: %s", got)
	}
	d.App.Close()
	if status, got := b.send(t, "GET", path, ""); status < 500 || strings.Contains(got, "isNeeded") {
		t.Errorf("SYS-03/S109 a database that does not answer: %d %s", status, got)
	}
}

// The way of a new shop, from an empty database to somebody who works, through the program as it runs.
func TestFromFirstShopToWork(t *testing.T) {
	dbtest.Alone(t, "it reads the log of the program")
	dir := t.TempDir()
	closeLog := log.Open(dir)
	d := dbtest.New(t)
	if _, err := org.New(db.New(d.App)).CreateFirstShop(t.Context(), org.FirstShop{Organization: "กลุ่มสมมติ", LegalEntity: "บริษัทสมมติ", Shop: "ร้านสมมติ", Owner: "สมมติ เจ้าของ", Login: login, Password: phrase}); err != nil {
		t.Fatal(err)
	}
	app := func() *fiber.App { return New("1.2.3", d.App, fstest.MapFS{}, nil) }
	b := &browser{app: app()}

	if text := b.must(t, 200, "POST", "/api/device/sign-in", signInBody(phrase, "null", "null", "null", false)); text != `[{"devices":[],"id":1,"name":"ร้านสมมติ"}]` || b.cookie != nil {
		t.Errorf("SYS-03/S2 nothing is chosen: %s, cookie %v", text, b.cookie)
	}
	b.must(t, 204, "POST", "/api/device/sign-in", signInBody(phrase, "1", "null", `"เครื่องหน้าร้าน"`, false))
	c := b.cookie
	if c == nil || c.Name != "__Host-pharmaflow" || !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteStrictMode || c.Path != "/" || c.Domain != "" || len(c.Value) != 43 || c.MaxAge < 86400 {
		t.Fatalf("SYS-03/S1 the cookie: %+v", c)
	}
	if n := count(t, d.Owner, `select count(*) from org.device_session where token_hash = sha256(convert_to('`+c.Value+`', 'UTF8')) and ended_at is null`); n != 1 {
		t.Errorf("SYS-03/S1 %d sessions have the hash of the cookie", n)
	}

	b.app = app() // the program starts again
	if text := b.must(t, 200, "GET", "/api/device", ""); text != `{"colorMode":"light","device":"เครื่องหน้าร้าน","people":[{"id":1,"name":"สมมติ เจ้าของ"}],"shop":"ร้านสมมติ","theme":"mangosteen"}` {
		t.Errorf("SYS-03/S10 a locked screen: %s", text)
	}
	if status, text := b.send(t, "GET", "/api/me", ""); status != 401 || !strings.Contains(text, `"code":"locked"`) {
		t.Errorf("SYS-03/S10 who am I, locked: %d %s", status, text)
	}
	if status, text := b.send(t, "GET", "/api/shop", ""); status != 401 || !strings.Contains(text, `"code":"locked"`) {
		t.Errorf("SYS-01/S4 the shop, locked: %d %s", status, text)
	}
	for path, body := range map[string]string{"/api/settings/change": `{"key":"theme","version":0,"value":"sea"}`, "/api/device/color-mode": `{"version":1,"value":"dark"}`} {
		if status, text := b.send(t, "POST", path, body); status != 401 || !strings.Contains(text, `"code":"locked"`) {
			t.Errorf("SYS-09/S9 %s, locked: %d %s", path, status, text)
		}
	}
	if status, text := b.send(t, "GET", "/api/device/offline", ""); status != 401 || !strings.Contains(text, `"code":"locked"`) {
		t.Errorf("OFF-01/S170 locked: %d %s", status, text)
	}
	unlock := func(pin string) string { return fmt.Sprintf(`{"staffId":1,"pin":%q}`, pin) }
	if status, text := b.send(t, "POST", "/api/device/unlock", unlock(firstPIN)); status != 409 || !strings.Contains(text, `"code":"no_pin"`) {
		t.Errorf("SYS-03/S31 no PIN yet: %d %s", status, text)
	}
	account := fmt.Sprintf(`{"login":%q,"password":%q}`, login, phrase)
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
	for _, want := range []string{`"id":1`, `"name":"สมมติ เจ้าของ"`, `"roles":["owner"]`, `"manage-shop"`, `"shopId":1`, `"shop":"ร้านสมมติ"`, `"device":"เครื่องหน้าร้าน"`, `"deviceCode":"A"`, `"idleSeconds":600`, `"salesScope":"all"`} {
		if !strings.Contains(me, want) {
			t.Errorf("SYS-03/S15 %s is not in %s", want, me)
		}
	}
	if strings.Contains(me, `"dispense-controlled"`) {
		t.Errorf("SYS-03/S15 a right that this person does not have: %s", me)
	}
	if got := b.must(t, 200, "GET", "/api/device/offline", ""); !regexp.MustCompile(`^\{"deviceId":1,"expiresAt":"[^"]+","issuedAt":"[^"]+","key":\{"id":"[0-9a-f-]{36}","publicKey":"[A-Za-z0-9+/]{87}="\},"people":\[\{"id":1,"idleSeconds":600,"name":"สมมติ เจ้าของ","pinCheck":\{"salt":"[A-Za-z0-9+/]{22}==","value":\d+\},"rights":\[[^\]]+\],"roles":\[\{"role":"owner","validUntil":null\}\],"salesScope":"all"\}\],"posts":\[\]\}$`).MatchString(got) {
		t.Errorf("OFF-01/S168 OFF-01/S174 SYS-04/S9 %s", got)
	}
	b.must(t, 200, "GET", "/api/staff", "") // a real right, through a real session
	b.must(t, 204, "POST", "/api/shop/change", `{"version":1,"details":{"name":"ร้านสมมติ","addressShort":null,"taxAddress":null,"province":null,"phone":"0","licenseNo":null,"licenseHours":null,"taxBranch":null}}`)
	b.must(t, 204, "POST", "/api/legal-entity/change", `{"version":1,"details":{"kind":"company","name":"บริษัทสมมติ","taxId":null,"vatRegistered":false,"vatRate":null}}`)
	if text := b.must(t, 200, "GET", "/api/shop", ""); !strings.Contains(text, `"phone":"0"`) || !strings.Contains(text, `"kind":"company"`) || !strings.Contains(text, `"version":2`) {
		t.Errorf("SYS-01/S1 %s", text)
	}
	if status, text := b.send(t, "POST", "/api/legal-entity/change", `{"version":2,"details":{"kind":null,"name":"x","taxId":"1","vatRegistered":null,"vatRate":null}}`); status != 422 || !strings.Contains(text, `"details.taxId"`) {
		t.Errorf("SYS-01/S3 %d %s", status, text)
	}
	b.must(t, 204, "POST", "/api/settings/change", `{"key":"other_lock_minutes","version":0,"value":"15"}`)
	b.must(t, 204, "POST", "/api/device/color-mode", `{"version":1,"value":"dark"}`)
	if text := b.must(t, 200, "GET", "/api/settings", "") + b.must(t, 200, "GET", "/api/me", ""); !strings.Contains(text, `{"isSet":true,"key":"other_lock_minutes","value":"15","version":1}`) || !strings.Contains(text, `"value":"dark"`) || !strings.Contains(text, `"idleSeconds":900`) {
		t.Errorf("SYS-09/S5 %s", text)
	}
	if text := b.must(t, 200, "GET", "/api/me", ""); !strings.Contains(text, `"theme":"mangosteen"`) || !strings.Contains(text, `"colorMode":"dark"`) {
		t.Errorf("SYS-09/S16 %s", text)
	}
	if status, text := b.send(t, "POST", "/api/settings/change", `{"key":"other_lock_minutes","version":1,"value":"0"}`); status != 422 || !strings.Contains(text, "ปิดการล็อกจอไม่ได้") {
		t.Errorf("SYS-09/S2 %d %s", status, text)
	}
	b.must(t, 204, "POST", "/api/me/pin", fmt.Sprintf(`{"pin":%q,"newPin":%q}`, firstPIN, secondPIN))
	// To another password and back, with what the log and the tables may not have.
	password := func(old, next string) string {
		return fmt.Sprintf(`{"login":%q,"password":%q,"newPassword":%q}`, login, old, next)
	}
	if status, text := b.send(t, "POST", "/api/account/password", password(phrase, "สั้น")); status != 422 || !strings.Contains(text, `"field":"newPassword"`) {
		t.Errorf("SYS-03/S74 a short one: %d %s", status, text)
	}
	b.must(t, 204, "POST", "/api/account/password", password(phrase, secondPhrase))
	if status, text := b.send(t, "POST", "/api/account/password", password(phrase, secondPhrase+"x")); status != 403 || !strings.Contains(text, `"code":"wrong_login"`) {
		t.Errorf("SYS-03/S73 the old one: %d %s", status, text)
	}
	b.must(t, 204, "POST", "/api/account/password", password(secondPhrase, phrase))
	b.must(t, 204, "POST", "/api/device/active", "{}")
	b.must(t, 204, "POST", "/api/device/lock", "{}")
	if status, text := b.send(t, "GET", "/api/staff", ""); status != 401 || !strings.Contains(text, `"code":"locked"`) {
		t.Errorf("SYS-03/S12 after locking: %d %s", status, text)
	}
	if text := b.must(t, 204, "POST", "/api/staff/1/lift-pause", account); text != "" {
		t.Errorf("SYS-03/S20 %s", text)
	}

	second := &browser{app: b.app}
	if status, text := second.send(t, "POST", "/api/device/sign-in", signInBody(phrase, "null", "1", "null", false)); status != 409 || !strings.Contains(text, `"code":"device_in_use"`) || second.cookie != nil {
		t.Errorf("SYS-03/S3 somebody is this device: %d %s", status, text)
	}
	second.must(t, 204, "POST", "/api/device/sign-in", signInBody(phrase, "null", "1", "null", true))
	if status, text := b.send(t, "GET", "/api/device", ""); status != 401 || !strings.Contains(text, `"code":"signed_out"`) {
		t.Errorf("SYS-03/S3 the older browser: %d %s", status, text)
	}

	for range 3 {
		second.send(t, "POST", "/api/device/unlock", unlock("999999"))
	}
	if status, text := second.send(t, "POST", "/api/device/unlock", unlock("999999")); status != 429 || !strings.Contains(text, `"code":"pin_paused"`) || !regexp.MustCompile(`"retryAfterSeconds":(300|29\d)\b`).MatchString(text) {
		t.Errorf("SYS-03/S36 the fifth wrong PIN: %d %s", status, text)
	}

	// Something that is wrong with the request, or with the database, names no secret either.
	b.send(t, "POST", "/api/device/sign-in", `{"login":1,"password":"`+phrase+`"}`)
	if _, err := d.Owner.Exec(t.Context(), "alter table org.pin_attempt rename to gone"); err != nil {
		t.Fatal(err)
	}
	if status, text := second.send(t, "POST", "/api/device/unlock", unlock("999999")); status != 500 || strings.Contains(text, "wrong_pin") {
		t.Errorf("SYS-03/S16 a wrong PIN that cannot be saved: %d %s", status, text)
	}
	closeLog()
	secrets := []string{phrase, secondPhrase, made.Code, firstPIN, secondPIN, "999999", c.Value, second.cookie.Value, "สมมติ เจ้าของ", login}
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

func TestDevicesOfTheShop(t *testing.T) {
	d := dbtest.New(t)
	if _, err := org.New(db.New(d.App)).CreateFirstShop(t.Context(), org.FirstShop{Organization: "กลุ่มสมมติ", LegalEntity: "บริษัทสมมติ", Shop: "ร้านสมมติ", Owner: "สมมติ เจ้าของ", Login: login, Password: phrase}); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(t.Context(), "insert into org.staff (organization_id, name) values (1, 'สมมติ ผู้ช่วย'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 2, 'assistant')"); err != nil {
		t.Fatal(err)
	}
	app := New("1.2.3", d.App, fstest.MapFS{}, nil)
	account := fmt.Sprintf(`"login":%q,"password":%q`, login, phrase)
	sit := func(name string, staff int) *browser {
		b := &browser{app: app}
		b.must(t, 204, "POST", "/api/device/sign-in", signInBody(phrase, "1", "null", name, false))
		var made struct{ Code string }
		if err := json.Unmarshal([]byte(b.must(t, 200, "POST", fmt.Sprintf("/api/staff/%d/pin-code", staff), "{"+account+"}")), &made); err != nil {
			t.Fatal(err)
		}
		b.must(t, 204, "POST", fmt.Sprintf("/api/staff/%d/pin", staff), fmt.Sprintf(`{"code":%q,"newPin":%q}`, made.Code, firstPIN))
		b.must(t, 204, "POST", "/api/device/unlock", fmt.Sprintf(`{"staffId":%d,"pin":%q}`, staff, firstPIN))
		return b
	}
	boss, helper := sit(`"หน้าร้าน"`, 1), sit(`"หลังร้าน"`, 2)
	rename, revoke := `{"version":1,"name":"ชั้นสอง"}`, `{"reason":"หาย",`+account+`}`
	refused := func(status int, code string) {
		t.Helper()
		for _, one := range [][3]string{{"GET", "/api/devices", ""}, {"POST", "/api/devices/1/rename", rename}, {"POST", "/api/devices/1/revoke", revoke}, {"POST", "/api/account/password", `{"newPassword":"` + secondPhrase + `",` + account + `}`}} {
			if got, text := helper.send(t, one[0], one[1], one[2]); got != status || !strings.Contains(text, `"code":"`+code+`"`) {
				t.Errorf("SYS-05/S2 SYS-03/S73 %s %s: %d %s", one[0], one[1], got, text)
			}
		}
	}
	refused(403, "forbidden")
	helper.must(t, 204, "POST", "/api/device/lock", "{}")
	refused(401, "locked")

	boss.must(t, 204, "POST", "/api/devices/2/rename", rename)
	if text := boss.must(t, 200, "POST", "/api/devices/2/revoke", revoke); text != `{"changePin":[{"id":2,"name":"สมมติ ผู้ช่วย"}]}` {
		t.Errorf("SYS-05/S11 %s", text)
	}
	refused(401, "signed_out")
	at := regexp.MustCompile(`"20[^"]*Z"|"20[^"]*\+07:00"`)
	want := `[{"code":"A","id":1,"isThis":true,"lastSeenAt":T,"name":"หน้าร้าน","revoked":null,"signedIn":true,"version":1},` +
		`{"code":"B","id":2,"isThis":false,"lastSeenAt":T,"name":"ชั้นสอง","revoked":{"at":T,"by":"สมมติ เจ้าของ","reason":"หาย"},"signedIn":false,"version":3}]`
	if text := at.ReplaceAllString(boss.must(t, 200, "GET", "/api/devices", ""), "T"); text != want {
		t.Errorf("SYS-05/S1 got\n%s\nwant\n%s", text, want)
	}
	boss.must(t, 200, "POST", "/api/devices/1/revoke", revoke)
	if status, text := boss.send(t, "GET", "/api/device", ""); status != 401 || !strings.Contains(text, `"code":"signed_out"`) {
		t.Errorf("SYS-05/S9 %d %s", status, text)
	}
	boss.must(t, 204, "POST", "/api/device/sign-in", signInBody(phrase, "1", "null", `"หน้าร้าน"`, false))
}

func TestCookieComesAndGoes(t *testing.T) {
	d := dbtest.New(t)
	if _, err := org.New(db.New(d.App)).CreateFirstShop(t.Context(), org.FirstShop{Organization: "กลุ่มสมมติ", LegalEntity: "บริษัทสมมติ", Shop: "ร้านสมมติ", Owner: "สมมติ เจ้าของ", Login: login, Password: phrase}); err != nil {
		t.Fatal(err)
	}
	b := &browser{app: New("1.2.3", d.App, fstest.MapFS{}, nil)}
	b.must(t, 204, "POST", "/api/device/sign-in", signInBody(phrase, "1", "null", `"เครื่องหน้าร้าน"`, false))
	first := b.cookie
	account := func(password string) string { return fmt.Sprintf(`{"login":%q,"password":%q}`, login, password) }
	var made struct{ Code string }
	if err := json.Unmarshal([]byte(b.must(t, 200, "POST", "/api/staff/1/pin-code", account(phrase))), &made); err != nil {
		t.Fatal(err)
	}
	b.must(t, 204, "POST", "/api/staff/1/pin", fmt.Sprintf(`{"code":%q,"newPin":%q}`, made.Code, firstPIN))
	b.must(t, 403, "POST", "/api/device/unlock", fmt.Sprintf(`{"staffId":1,"pin":%q}`, secondPIN))
	b.must(t, 200, "GET", "/api/device", "")
	if b.cookie != first {
		t.Error("SYS-03/S44 a cookie came without an unlock")
	}
	b.must(t, 204, "POST", "/api/device/unlock", fmt.Sprintf(`{"staffId":1,"pin":%q}`, firstPIN))
	if b.cookie == first || b.cookie.Raw != first.Raw {
		t.Errorf("SYS-03/S44 after unlocking: MaxAge %d, the same as before: %t", b.cookie.MaxAge, b.cookie.Raw == first.Raw)
	}

	for id := range 2 {
		if status, text := b.send(t, "POST", "/api/device/unlock", fmt.Sprintf(`{"staffId":%d,"pin":%q}`, -id, firstPIN)); status != 404 {
			t.Errorf("SYS-03/S46 number %d: %d %s", -id, status, text)
		}
	}

	again := b.cookie
	if text := b.must(t, 403, "POST", "/api/device/sign-out", account("ผิด")); !strings.Contains(text, `"code":"wrong_login"`) || b.cookie != again {
		t.Errorf("SYS-03/S41 a wrong password: %s", text)
	}
	b.must(t, 204, "POST", "/api/device/lock", "{}")
	b.must(t, 204, "POST", "/api/device/sign-out", account(phrase))
	for _, path := range []string{"/api/device", "/api/me", "/api/staff"} {
		if text := b.must(t, 401, "GET", path, ""); !strings.Contains(text, `"code":"signed_out"`) {
			t.Errorf("SYS-03/S41 the old cookie opens %s: %s", path, text)
		}
	}
	outside := &browser{app: b.app}
	for range 5 {
		outside.must(t, 403, "POST", "/api/device/sign-in", signInBody("ผิด", "1", "1", "null", false))
	}
	outside.must(t, 429, "POST", "/api/device/sign-in", signInBody(phrase, "1", "1", "null", false))
	if b.cookie != again {
		t.Error("SYS-03/S68 the browser is not known any more")
	}
	b.must(t, 204, "POST", "/api/device/sign-in", signInBody(phrase, "1", "1", "null", false))
}

// What the page sends to lock and to say that somebody is there: web/src/app/page-sends.test.ts holds the generated code
// to the same file.
func TestWhatThePageSends(t *testing.T) {
	text, err := os.ReadFile("testdata/page-sends.json")
	if err != nil {
		t.Fatal(err)
	}
	var calls []struct {
		Method, URL, Body string
		Headers           map[string]string
	}
	if err := json.Unmarshal(text, &calls); err != nil || len(calls) != 2 {
		t.Fatalf("%d calls: %v", len(calls), err)
	}
	d := dbtest.New(t)
	if _, err := d.Owner.Exec(t.Context(), people); err != nil {
		t.Fatal(err)
	}
	real := New("1.2.3", d.App, fstest.MapFS{}, nil)
	token := strings.Repeat("a", 43)
	if _, err := d.Owner.Exec(t.Context(), `insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('`+token+`'));
		insert into org.staff_unlock (shop_id, device_id, session_id, staff_id) values (1, 1, 1, 1)`); err != nil {
		t.Fatal(err)
	}
	for _, site := range []string{"cross-site", "same-origin"} { // the last one of ours locks
		for _, call := range calls {
			req, err := http.NewRequestWithContext(t.Context(), call.Method, "http://shop.test"+call.URL, strings.NewReader(call.Body))
			if err != nil {
				t.Fatal(err)
			}
			for name, value := range call.Headers {
				req.Header.Set(name, value)
			}
			req.Header.Set("Sec-Fetch-Site", site) // the browser adds these two
			req.Header.Set("Cookie", "__Host-pharmaflow="+token)
			res, err := real.Test(req, fiber.TestConfig{Timeout: 0})
			if err != nil {
				t.Fatal(err)
			}
			_ = res.Body.Close()
			if want := map[string]int{"cross-site": 403, "same-origin": 204}[site]; res.StatusCode != want {
				t.Errorf("SYS-03/S37 %s from %s: %d, want %d", call.URL, site, res.StatusCode, want)
			}
		}
	}
	if n := count(t, d.Owner, "select count(*) from org.staff_unlock where locked_why = 'locked'"); n != 1 {
		t.Errorf("SYS-03/S37 the device is not locked")
	}
}

// Every request that changes something has a body, or the generated code sends no Content-Type and gets 415.
func TestEveryChangeHasABody(t *testing.T) {
	all, err := operations(api.Spec)
	if err != nil {
		t.Fatal(err)
	}
	for _, o := range all {
		if o.method != http.MethodGet && o.body == nil && o.file == nil {
			t.Errorf("SYS-03/S37 %s %s has no body in openapi.yaml: give it the schema Nothing", o.method, o.path)
		}
	}
}

func TestNoAnswerIsKept(t *testing.T) {
	c, _ := start(t, []byte(goodsSpec), &goods{})
	failing := &client{app: build([]byte(goodsSpec), fstest.MapFS{}, func(fiber.Ctx) (org.Session, bool, error) { panic("made up") }, nil, &goods{})}
	out := &client{app: build([]byte(goodsSpec), fstest.MapFS{}, nobody, nil, &goods{})}
	for _, one := range []struct {
		from               *client
		method, path, site string
		status             int
	}{
		{c, "GET", "/api/test-cost", "", 200},
		{c, "GET", "/API/Test-Cost/", "", 200},
		{c, "GET", "/api/nowhere", "", 404},
		{c, "POST", "/api/test-open", "cross-site", 403},
		{c, "POST", "/api/test-open", "", 415},
		{out, "GET", "/api/test-cost", "", 401},
		{failing, "GET", "/api/test-cost", "", 500},
	} {
		c.who = in(1, boss).who
		req, err := http.NewRequestWithContext(t.Context(), one.method, "http://shop.test"+one.path, nil)
		if err != nil {
			t.Fatal(err)
		}
		if one.site != "" {
			req.Header.Set("Sec-Fetch-Site", one.site)
		}
		res, err := one.from.app.Test(req, fiber.TestConfig{Timeout: 0})
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if kept := res.Header.Get("Cache-Control"); res.StatusCode != one.status || kept != "no-store" {
			t.Errorf("SYS-03/S38 %s %s: %d with %q, want %d with no-store", one.method, one.path, res.StatusCode, kept, one.status)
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
