package server

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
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
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// More made-up people of shop 1.
const (
	chemist, bookkeeper = 5, 6
	morePeople          = `; insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เภสัชกร', '00000'), (1, 'สมมติ บัญชี', null);
	insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'pharmacist'), (1, 6, 'accountant')`
)

type fileServer struct {
	*client
	shelf *files.Shelf
	db    dbtest.DB
}

// withFiles is the server with its real API of files, in a folder of its own.
func withFiles(t *testing.T) *fileServer {
	t.Helper()
	f := &fileServer{client: &client{}, db: dbtest.New(t)}
	if _, err := f.db.Owner.Exec(t.Context(), people+morePeople); err != nil {
		t.Fatal(err)
	}
	f.keepIn(t.TempDir(), sending)
	return f
}

func (f *fileServer) keepIn(folder string, limit time.Duration) {
	at := db.New(f.db.App)
	staff, goods := org.New(at), catalog.New(at, drugref.New(), stock.HasMoved)
	f.shelf = files.NewShelf(at, files.Folder(folder))
	f.app = build(api.Spec, fstest.MapFS{}, func(fiber.Ctx) (org.Session, bool, error) { return f.who, f.who.Shop > 0, nil }, staff, fileAPI{f.shelf, goods, sale.New(at, stock.New(at), goods), limit})
}

func (f *fileServer) add(t *testing.T, kind files.Kind, content []byte) int64 {
	t.Helper()
	id, err := f.shelf.Add(t.Context(), db.Actor{Shop: 1, Staff: boss}, kind, bytes.NewReader(content), "file.added", "", func(context.Context, *db.Tx, int64) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// ofBill makes a file the picture of the prescription of a bill of shop 1, which says nothing else, and adds nine devices, of which the last is signed in.
func (f *fileServer) ofBill(t *testing.T, file int64) {
	t.Helper()
	const event = "00000000-0000-4000-8000-000000000001"
	salt := strings.Repeat("0a", 32)
	if _, err := f.db.Owner.Exec(t.Context(), fmt.Sprintf(`insert into org.device (shop_id, code, name, created_by) select 1, chr(64 + n), 'เครื่อง ' || n, 1 from generate_series(1, 9) n; insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 9, 5, sha256('made up'));
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no) values (1, 1, '%[1]s', 1, '{"lines":[{}],"prescribed":{"lines":[1],"seal":"%[2]s"}}', 'a');
		insert into sale.sale_prescription (shop_id, bill_event_id, device_id, is_readable, content_hash, lines, seal_salt, pictures, is_late) values (1, '%[1]s', 1, true, 'x', '{1}', '%[3]s', array['%[3]s'], false);
		insert into sale.sale_prescription_picture (shop_id, prescription_id, n, file_id, device_id) values (1, 1, 1, %[4]d, 1)`, event, bound(salt, event, "prescription", "", "", "", "", "", "", "", "", salt), salt, file)); err != nil {
		t.Fatal(err)
	}
}

func (f *fileServer) ask(t *testing.T, target *client, method string, kind files.Kind, id any) (int, http.Header, []byte) {
	t.Helper()
	f.who = target.who
	req, err := http.NewRequestWithContext(t.Context(), method, fmt.Sprintf("http://shop.test/api/files/%s/%v", kind, id), nil)
	if err != nil {
		t.Fatal(err)
	}
	res, err := f.app.Test(req, fiber.TestConfig{Timeout: 0})
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, res.Header, body
}

var madeUpPDF = []byte("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n")

func madeUpPicture(t *testing.T) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, image.NewGray(image.Rect(0, 0, 40, 30)), nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestWhoOpensAFile(t *testing.T) {
	f := withFiles(t)
	number := regexp.MustCompile(`"requestId":"[^"]*"`)
	// nothing is the whole answer when there is no such file.
	answer := func(target *client, kind files.Kind, id any) string {
		status, header, body := f.ask(t, target, http.MethodGet, kind, id)
		header.Del("X-Request-Id")
		header.Del("Date")
		return fmt.Sprint(status, header, number.ReplaceAllString(string(body), ""))
	}
	nothing := answer(f.as(boss), files.Prescription, 999)
	if !strings.HasPrefix(nothing, "404 ") || !strings.Contains(nothing, `"code":"not_found"`) {
		t.Fatal("files/S22", nothing)
	}
	picture := madeUpPicture(t)
	logo, secret, letter := f.add(t, files.Logo, madeUpPDF), f.add(t, files.Prescription, picture), f.add(t, files.Answer, madeUpPDF)
	if got := answer(f.as(boss), files.Prescription, secret); got != nothing {
		t.Error("POS-07/S179 a file that no prescription has:", got)
	}
	f.ofBill(t, secret)
	for _, c := range []struct {
		who                 string
		from                *client
		logo, paper, letter bool
	}{
		{"the owner", f.as(boss), true, true, true},
		{"the pharmacist", f.as(chemist), true, true, false},
		{"the assistant", f.as(helper), true, false, false},
		{"the accountant", f.as(bookkeeper), true, false, false},
		{"the owner of another legal entity", in(2, 4), false, false, false},
	} {
		for kind, may := range map[files.Kind]bool{files.Logo: c.logo, files.Prescription: c.paper, files.Answer: c.letter} {
			id, want := logo, madeUpPDF
			switch kind {
			case files.Prescription:
				id, want = secret, picture
			case files.Answer:
				id = letter
			}
			if status, _, body := f.ask(t, c.from, http.MethodGet, kind, id); may && (status != http.StatusOK || !bytes.Equal(body, want)) {
				t.Errorf("files/S22 %s opens a %s: %d, %d bytes", c.who, kind, status, len(body))
			}
			if got := answer(c.from, kind, id); !may && got != nothing {
				t.Errorf("files/S22 %s may not open a %s, and sees that it is there: %s", c.who, kind, got)
			}
		}
	}
	if status, _, body := f.ask(t, f.as(0), http.MethodGet, files.Logo, logo); status != http.StatusUnauthorized || !strings.Contains(string(body), `"code":"locked"`) {
		t.Errorf("files/S22 a locked device: %d %s", status, body)
	}

	// Kinds whose owner is not there yet, with a row that the shop could see.
	if _, err := f.db.Owner.Exec(t.Context(), `insert into platform.file_object (organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size, encryption_key)
		select 1, 1, 1, k, f.storage_key, f.mime, f.size, f.encryption_key from platform.file_object f,
			unnest(array['licence', 'receipt', 'employment_document', 'medical_certificate']) k where f.kind = 'prescription'`); err != nil {
		t.Fatal(err)
	}
	for i, kind := range []files.Kind{"licence", "receipt", "employment_document", "medical_certificate"} {
		if got := answer(f.as(boss), kind, letter+1+int64(i)); got != nothing {
			t.Errorf("files/S22 a %s has no rule yet: %s", kind, got)
		}
	}
	for _, id := range []any{"x", "-1", "0", "99999999999999999999", "1.5"} {
		if got := answer(f.as(boss), files.Logo, id); got != nothing {
			t.Errorf("files/S22 number %v: %s", id, got)
		}
	}
	if got := answer(f.as(boss), "selfie", logo); got != nothing {
		t.Errorf("files/S22 a kind that nobody knows: %s", got)
	}
	for kind, rights := range mayOpen {
		for _, one := range rights {
			if !org.Known(one) {
				t.Errorf("files/S22 %s: there is no right %q", kind, one)
			}
		}
	}
}

func TestHowAFileIsSent(t *testing.T) {
	f := withFiles(t)
	logo, secret := f.add(t, files.Logo, madeUpPDF), f.add(t, files.Prescription, madeUpPicture(t))
	f.ofBill(t, secret)
	for _, c := range []struct {
		kind       files.Kind
		id         int64
		mime, name string
	}{{files.Logo, logo, "application/pdf", "pdf"}, {files.Prescription, secret, "image/jpeg", "jpeg"}} {
		_, header, _ := f.ask(t, f.as(boss), http.MethodGet, c.kind, c.id)
		for name, want := range map[string]string{
			"Content-Type":                 c.mime,
			"X-Content-Type-Options":       "nosniff",
			"Cache-Control":                "no-store",
			"Content-Security-Policy":      "default-src 'none'; sandbox; frame-ancestors 'none'",
			"Cross-Origin-Resource-Policy": "same-origin",
			"Referrer-Policy":              "same-origin", // SYS-03/S69
			"Content-Disposition":          fmt.Sprintf(`inline; filename="file-%d.%s"`, c.id, c.name),
		} {
			if got := header.Values(name); len(got) != 1 || got[0] != want {
				t.Errorf("files/S23 %s of a %s: %q, want %q", name, c.kind, got, want)
			}
		}
	}

	at := f.as(chemist)
	at.who.Device = 9
	f.ask(t, at, http.MethodGet, files.Prescription, secret)
	if n := count(t, f.db.Owner, fmt.Sprintf("select count(*) from platform.audit_log where action = 'file.opened' and entity_id = %d and shop_id = 1 and staff_id = %d and device_id = 9", secret, chemist)); n != 1 {
		t.Errorf("files/S25 %d entries name the person and the device", n)
	}

	// What was sent, and what only the head was asked of, gives its place back.
	for range files.MostOpen + 1 {
		for _, method := range []string{http.MethodGet, http.MethodHead} {
			if status, _, _ := f.ask(t, f.as(boss), method, files.Logo, logo); status != http.StatusOK {
				t.Fatalf("files/S24 %s again: %d", method, status)
			}
		}
	}
	for range files.MostOpen {
		if _, err := f.shelf.Open(t.Context(), db.Actor{Shop: 1, Staff: boss}, files.Logo, logo); err != nil {
			t.Fatal(err)
		}
	}
	if status, _, body := f.ask(t, f.as(boss), http.MethodGet, files.Logo, logo); status != http.StatusServiceUnavailable || !strings.Contains(string(body), `"code":"files_busy"`) {
		t.Errorf("files/S24 too many are open: %d %s", status, body)
	}
}

func TestBrowserThatStopsReading(t *testing.T) {
	dbtest.Alone(t, "the server gives up after 200 ms")
	f := withFiles(t)
	f.keepIn(t.TempDir(), 200*time.Millisecond)
	large := f.add(t, files.Logo, append(bytes.Repeat(append(madeUpPDF[:9:9], '\n'), 900_000), "%%EOF"...)) // more than the system keeps on its way
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f.who = f.as(boss).who
	go func() { _ = f.app.Listener(listener, fiber.ListenConfig{DisableStartupMessage: true}) }()
	defer func() { _ = f.app.Shutdown() }()
	conn, err := (&net.Dialer{}).DialContext(t.Context(), "tcp4", listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()                                     // first, or the server waits for it
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second)) // a server that sends nothing
	if _, err := fmt.Fprintf(conn, "GET /api/files/logo/%d HTTP/1.1\r\nHost: shop.test\r\n\r\n", large); err != nil {
		t.Fatal(err)
	}
	begun := make([]byte, 12)
	if _, err := io.ReadFull(conn, begun); err != nil || string(begun) != "HTTP/1.1 200" {
		t.Fatalf("files/S24 %s, %v", begun, err)
	}
	for range files.MostOpen { // the last one gets the place of the one that is stuck
		if _, err := f.shelf.Open(t.Context(), db.Actor{Shop: 1, Staff: boss}, files.Logo, large); err != nil {
			t.Fatal("files/S24 a browser that stopped reading keeps its place:", err)
		}
	}
}

func TestFileThatCannotBeSent(t *testing.T) {
	dbtest.Alone(t, "it reads the log of the program")
	f := withFiles(t)
	secret := f.add(t, files.Prescription, madeUpPicture(t))
	f.ofBill(t, secret)
	files.KnownToLog()
	var name string
	if err := f.db.Owner.QueryRow(t.Context(), "select storage_key from platform.file_object").Scan(&name); err != nil {
		t.Fatal(err)
	}
	damaged := t.TempDir()
	if err := os.WriteFile(filepath.Join(damaged, name), []byte("made up"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		what, folder string
		status       int
		code, line   string
	}{
		{"there is no folder", filepath.Join(t.TempDir(), "gone"), http.StatusServiceUnavailable, "files_unavailable", "files: there is no such folder"},
		{"the file is gone", t.TempDir(), http.StatusInternalServerError, "internal", "files: the file is not in the storage"},
		{"the file is damaged", damaged, http.StatusInternalServerError, "internal", "files: the file is not what was stored"},
	} {
		f.keepIn(c.folder, sending)
		dir := t.TempDir()
		done := log.Open(dir)
		status, header, body := f.ask(t, f.as(boss), http.MethodGet, files.Prescription, secret)
		other, _, _ := f.ask(t, f.as(helper), http.MethodGet, files.Prescription, secret)
		done()
		if status != c.status || !strings.Contains(string(body), `"code":"`+c.code+`"`) || other != http.StatusNotFound {
			t.Errorf("files/S27 %s: %d %s, and %d for an assistant", c.what, status, body, other)
		}
		if text, err := fs.ReadFile(os.DirFS(dir), "pharmaflow-000001.log"); err != nil || !strings.Contains(string(text), c.line) || !strings.Contains(string(text), header.Get("X-Request-Id")) {
			t.Errorf("files/S27 %s, in the log: %s, %v", c.what, text, err)
		}
	}
}

// A module that adds a file only passes the error on, also one that went through a transaction.
func TestStorageIsNotTheDatabase(t *testing.T) {
	dbtest.Alone(t, "each request has a second")
	at := db.New(withFiles(t).db.App)
	s3, err := files.S3("http://127.0.0.1:1/made-up", "us-east-1", "made-up", "made-up") // nothing listens there
	if err != nil {
		t.Fatal(err)
	}
	var what error
	f := &failures{}
	app := fiber.New(fiber.Config{ErrorHandler: f.onError})
	app.Get("/", func(fiber.Ctx) error { return what })
	who := db.Actor{Shop: 1, Staff: boss}
	_, unstored := files.NewShelf(at, s3).Add(t.Context(), who, files.Logo, bytes.NewReader(madeUpPDF), "file.added", "", nil)
	inside := at.Write(t.Context(), who, func(ctx context.Context, _ *db.Tx) error {
		_, err := s3.Put(ctx, bytes.NewReader(madeUpPDF))
		return err
	})
	if _, ok := errors.AsType[*db.Unavailable](inside); !ok {
		t.Error("files/S34 this no longer looks like a database that is down, so it proves nothing:", inside)
	}
	for _, c := range []struct {
		err  error
		code string
	}{{unstored, "files_unavailable"}, {inside, "files_unavailable"}, {fmt.Errorf("a logo: %w", files.ErrBusy), "files_busy"}} {
		what = c.err
		res, err := app.Test(httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/", nil), fiber.TestConfig{Timeout: time.Minute, FailOnTimeout: true})
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(res.Body)
		_ = res.Body.Close()
		if err != nil || res.StatusCode != http.StatusServiceUnavailable || !strings.Contains(string(body), `"code":"`+c.code+`"`) {
			t.Errorf("files/S34 %v: %d %s, want %s", c.err, res.StatusCode, body, c.code)
		}
	}
}
