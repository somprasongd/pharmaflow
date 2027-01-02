package server

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"math/rand/v2"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
)

// withLogos is the server with the modules that a logo goes through, and a folder for the files.
func withLogos(t *testing.T) *fileServer {
	t.Helper()
	f := withFiles(t)
	f.logosIn(t.TempDir(), sending)
	return f
}

func (f *fileServer) logosIn(folder string, limit time.Duration) {
	at := db.New(f.db.App)
	staff, goods := org.New(at), catalog.New(at, drugref.New(), stock.HasMoved)
	sales := sale.New(at, stock.New(at), goods)
	f.shelf = files.NewShelf(at, files.Folder(folder))
	f.app = build(api.Spec, fstest.MapFS{}, func(fiber.Ctx) (org.Session, bool, error) { return f.who, f.who.Shop > 0, nil }, staff,
		staff, goods, sales, fileAPI{f.shelf, goods, sales, limit}, uploadAPI{staff, goods, sales, f.shelf, limit})
}

// noise is a made-up picture that cannot be made smaller, of some 3 bytes for each point.
func noise(t *testing.T, width, height int) string {
	t.Helper()
	one := image.NewNRGBA(image.Rect(0, 0, width, height))
	_, _ = rand.NewChaCha8([32]byte{}).Read(one.Pix) // the same each time
	for i := 3; i < len(one.Pix); i += 4 {
		one.Pix[i] = 255 // no point can be seen through
	}
	var b bytes.Buffer
	if err := png.Encode(&b, one); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

// logoSeen is the number of the logo in the details of the shop, 0 for none.
func (f *fileServer) logoSeen(t *testing.T, from *client) int64 {
	t.Helper()
	status, text := f.send(t, from, http.MethodGet, "/api/shop", "")
	var got struct{ Printed struct{ LogoID int64 } }
	if err := json.Unmarshal([]byte(text), &got); err != nil || status != http.StatusOK {
		t.Fatal(status, text, err)
	}
	return got.Printed.LogoID
}

func (f *fileServer) change(t *testing.T, from *client, seen any, kind, content string) (int, string) {
	t.Helper()
	return f.sendAs(t, from, http.MethodPost, fmt.Sprintf("/api/shop/logo/change?replaces=%v", seen), kind, content)
}

func TestLogoThroughTheServer(t *testing.T) {
	f := withLogos(t)
	small, large := noise(t, 20, 20), noise(t, 1000, 800)
	if len(large) < 2*mostBytes || len(large) > files.MaxSize {
		t.Fatal("this picture proves nothing:", len(large))
	}
	var seen int64
	for _, content := range []string{small, large, large} { // the last one takes its own place
		if status, text := f.change(t, f.as(boss), seen, "image/png", content); status != http.StatusNoContent {
			t.Fatalf("SYS-01/S23 %d bytes: %d %s", len(content), status, text)
		}
		before := seen
		seen = f.logoSeen(t, f.as(boss))
		for _, who := range []int64{boss, chemist, helper, bookkeeper} {
			if n := f.logoSeen(t, f.as(who)); n != seen || n == before {
				t.Errorf("SYS-01/S23 %d hears of the logo %d, and the owner of %d after %d", who, n, seen, before)
			}
			if status, _, body := f.ask(t, f.as(who), http.MethodGet, files.Logo, seen); status != http.StatusOK || string(body) != content {
				t.Errorf("SYS-01/S23 %d opens the logo: %d, %d bytes", who, status, len(body))
			}
			if status, _, _ := f.ask(t, f.as(who), http.MethodGet, files.Logo, before); status != http.StatusNotFound {
				t.Errorf("SYS-01/S23 %d opens the old logo: %d", who, status)
			}
		}
	}
	if n := f.logoSeen(t, in(2, 4)); n != 0 {
		t.Error("SYS-01/S24 another shop hears of the logo", n)
	}
	if status, _, _ := f.ask(t, in(2, 4), http.MethodGet, files.Logo, seen); status != http.StatusNotFound {
		t.Error("SYS-01/S24 another shop opens the logo:", status)
	}

	// The weekly job sees two files, and only that of the first logo has no row.
	if err := f.shelf.Compare(t.Context()); err != nil {
		t.Fatal(err)
	}
	if n := count(t, f.db.Owner, "select files * 100 + loose * 10 + missing from platform.file_check"); n != 210 {
		t.Errorf("SYS-01/S30 files, without a row, missing: %03d, want 210", n)
	}
	if n := count(t, f.db.Owner, fmt.Sprintf("select count(*) from platform.file_loose l join platform.file_object o using (storage_key) where o.id = %d", seen)); n != 0 {
		t.Error("SYS-01/S30 the logo in use is taken for a file without a row")
	}

	remove := func(from *client) (int, string) {
		return f.send(t, from, http.MethodPost, "/api/shop/logo/remove", fmt.Sprintf(`{"logoId":%d}`, seen))
	}
	if status, text := remove(f.as(helper)); status != http.StatusForbidden || f.logoSeen(t, f.as(boss)) != seen {
		t.Errorf("SYS-01/S24 an assistant takes the logo away: %d %s", status, text)
	}
	if status, text := remove(f.as(boss)); status != http.StatusNoContent || f.logoSeen(t, f.as(helper)) != 0 {
		t.Errorf("SYS-01/S23 taken away: %d %s", status, text)
	}
}

func TestWhatIsNoLogo(t *testing.T) {
	f := withLogos(t)
	picture := noise(t, 20, 20)
	const wrong, code = `"field":"picture"`, `"code":"`
	for name, c := range map[string]struct {
		seen          any
		kind, content string
		status        int
		says          string
	}{
		"a PDF":             {0, "image/png", string(madeUpPDF), 422, wrong},
		"a text":            {0, "image/png", "made up", 422, wrong},
		"nothing":           {0, "image/png", "", 422, wrong},
		"half a picture":    {0, "image/png", picture[:len(picture)/2], 422, wrong},
		"too large":         {0, "image/png", picture + strings.Repeat("x", files.MaxSize), 422, wrong},
		"said to be a PDF":  {0, "application/pdf", picture, 415, code + "not_this_type"},
		"a form":            {0, "multipart/form-data; boundary=x", picture, 415, code + "not_this_type"},
		"JSON":              {0, "application/json", "{}", 415, code + "not_this_type"},
		"no type":           {0, "", picture, 415, code + "not_this_type"},
		"no number":         {"", "image/png", picture, 400, code + "bad_request"},
		"no number at all":  {"x", "image/png", picture, 400, code + "bad_request"},
		"another logo seen": {7, "image/png", picture, 409, code + "logo_changed"},
	} {
		if status, text := f.change(t, f.as(boss), c.seen, c.kind, c.content); status != c.status || !strings.Contains(text, c.says) {
			t.Errorf("SYS-01/S26 %s: %d %s", name, status, text)
		}
	}
	if n := count(t, f.db.Owner, "select (select count(*) from platform.file_object) + (select count(*) from platform.file_claim)"); n != 0 {
		t.Errorf("SYS-01/S26 %d files were kept", n)
	}

	if status, text := f.change(t, f.as(boss), 0, "image/png", picture); status != http.StatusNoContent {
		t.Fatal(status, text)
	}
	seen := f.logoSeen(t, f.as(boss))
	f.logosIn(filepath.Join(t.TempDir(), "gone"), sending)
	if status, text := f.change(t, f.as(boss), seen, "image/png", picture); status != http.StatusServiceUnavailable || !strings.Contains(text, code+"files_unavailable") || f.logoSeen(t, f.as(boss)) != seen {
		t.Errorf("SYS-01/S28 there is no folder: %d %s", status, text)
	}
}

// A line that carries only the beginning of a picture. The library calls nobody before the first 8 KB are there.
func TestLogoThatDoesNotArrive(t *testing.T) {
	dbtest.Alone(t, "the server gives up after 300 ms")
	f := withLogos(t)
	begin := func(from *client, address string) (int, string) {
		t.Helper()
		f.who = from.who
		conn, err := (&net.Dialer{}).DialContext(t.Context(), "tcp4", address)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(30 * time.Second)) // a server that waits for the rest
		if _, err := fmt.Fprintf(conn, "POST /api/shop/logo/change?replaces=0 HTTP/1.1\r\nHost: shop.test\r\nContent-Type: image/png\r\nContent-Length: 5000000\r\n\r\n%s", noise(t, 100, 100)); err != nil {
			t.Fatal(err)
		}
		res, err := http.ReadResponse(bufio.NewReader(conn), nil)
		if err != nil {
			t.Fatal("SYS-01/S28 no answer:", err)
		}
		defer res.Body.Close()
		var a answer
		if err := json.NewDecoder(res.Body).Decode(&a); err != nil {
			t.Fatal(err)
		}
		return res.StatusCode, a.Code
	}
	address := f.listen(t, 300*time.Millisecond)
	for range files.MostStored + 1 { // the last one needs the place of the first
		if status, code := begin(f.as(boss), address); status != http.StatusServiceUnavailable || code != "upload_slow" {
			t.Errorf("SYS-01/S28 the rest does not come: %d %s", status, code)
		}
	}
	if status, code := begin(&client{}, f.listen(t, time.Hour)); status != http.StatusUnauthorized { // nobody waits for this one
		t.Errorf("SYS-01/S26 somebody who is not signed in sends a picture: %d %s", status, code)
	}
}

func (f *fileServer) listen(t *testing.T, limit time.Duration) (address string) {
	t.Helper()
	f.logosIn(t.TempDir(), limit)
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	app := f.app
	go func() { _ = app.Listener(listener, fiber.ListenConfig{DisableStartupMessage: true}) }()
	t.Cleanup(func() { _ = app.Shutdown() })
	return listener.Addr().String()
}

// A browser that still sends the picture when the line closes does not show the answer.
func TestWhyALogoIsRefusedArrives(t *testing.T) {
	f := withLogos(t)
	address := f.listen(t, sending)
	picture := noise(t, 1000, 800)
	picture += strings.Repeat("x", 9<<20-len(picture))
	for _, r := range []struct {
		who     *client
		seen    int
		kind    string
		content string
		status  int
	}{
		{f.as(helper), 0, "image/png", picture, http.StatusForbidden},
		{f.as(boss), 7, "image/png", picture, http.StatusConflict},
		{f.as(boss), 0, "application/pdf", picture, http.StatusUnsupportedMediaType},
		{f.as(boss), 0, "image/png", picture + strings.Repeat("x", 6<<20), http.StatusUnprocessableEntity},
	} {
		f.who = r.who.who
		for range 3 {
			req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, fmt.Sprintf("http://%s/api/shop/logo/change?replaces=%d", address, r.seen), strings.NewReader(r.content))
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set(fiber.HeaderContentType, r.kind)
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Errorf("SYS-01/S26 the answer %d does not arrive: %v", r.status, err)
				continue
			}
			if _ = res.Body.Close(); res.StatusCode != r.status {
				t.Errorf("SYS-01/S26 got %d, want %d", res.StatusCode, r.status)
			}
		}
	}
}

// What is printed on a bill was the same before and after another logo, so a bill that was sold before that says nothing.
func TestLogoDoesNotTouchBills(t *testing.T) {
	f := withLogos(t)
	if _, err := f.db.Owner.Exec(t.Context(), "insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1)"); err != nil {
		t.Fatal(err)
	}
	locked := &client{who: org.Session{Actor: db.Actor{Shop: 1, Device: 1}}}
	bill := func(n int) (changed int) {
		t.Helper()
		text := fmt.Sprintf(`{"no":"RX-%d","soldAt":%q,"rulesVersion":1,"shop":{"name":"one","legalName":"a"},"lines":[]}`, n, time.Now().Add(-time.Hour).Format(time.RFC3339))
		if status, answer := f.sendAs(t, locked, http.MethodPost, fmt.Sprintf("/api/bills?seq=%d&event=00000000-0000-4000-8000-00000000000%d", n, n), "application/vnd.pharmaflow.bill+json", text); status != http.StatusOK || !strings.Contains(answer, `"recorded"`) {
			t.Fatalf("SYS-01/S38 bill %d: %d %s", n, status, answer)
		}
		return count(t, f.db.Owner, fmt.Sprintf("select count(*) from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.bill_no = 'RX-%d' and c.why = 'shop_changed'", n))
	}
	if status, text := f.change(t, f.as(boss), 0, "image/png", noise(t, 20, 20)); status != http.StatusNoContent {
		t.Fatal(status, text)
	}
	if bill(1) != 0 {
		t.Error("SYS-01/S38 a new logo is taken for a change of the shop")
	}
	if status, text := f.send(t, f.as(boss), http.MethodPost, "/api/shop/logo/remove", fmt.Sprintf(`{"logoId":%d}`, f.logoSeen(t, f.as(boss)))); status != http.StatusNoContent {
		t.Fatal(status, text)
	}
	if bill(2) != 0 {
		t.Error("SYS-01/S38 without a logo it is taken for a change of the shop")
	}
	if n := count(t, f.db.Owner, "select count(*) from platform.audit_log where entity = 'org.shop' and staff_id = 1 and after ? 'logo_file_id'"); n != 2 {
		t.Errorf("SYS-01/S38 the trace has %d changes of the logo", n)
	}
	if status, text := f.send(t, f.as(boss), http.MethodPost, "/api/shop/change", `{"version":1,"details":{"name":"one","addressShort":null,"taxAddress":null,"province":null,"phone":"02","licenseNo":null,"licenseHours":null,"taxBranch":null}}`); status != http.StatusNoContent {
		t.Fatal(status, text)
	}
	if bill(3) != 1 {
		t.Error("SYS-01/S38 nobody hears that the shop has another telephone since")
	}
}
