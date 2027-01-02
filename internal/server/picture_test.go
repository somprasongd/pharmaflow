package server

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"image"
	"image/png"
	"net/http"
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

// flat is a made-up picture that is small in the storage, however large it is on the screen.
func flat(t *testing.T, width, height int) string {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewGray(image.Rect(0, 0, width, height))); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

func TestPictureThroughTheServer(t *testing.T) {
	f := withLogos(t)
	if status, text := f.send(t, f.as(boss), http.MethodPost, "/api/products", madeUpDrug); status != http.StatusCreated {
		t.Fatal(status, text)
	}
	if status, text := f.send(t, f.as(boss), http.MethodPost, "/api/products/1/shop", `{"version": 0, "baseUnit": "เม็ด", "storagePlace": null, "reorderPoint": null}`); status != http.StatusNoContent {
		t.Fatal(status, text)
	}
	change := func(from *client, seen any, kind, content string) (int, string) {
		t.Helper()
		return f.sendAs(t, from, http.MethodPost, fmt.Sprintf("/api/products/1/picture/change?version=1&replaces=%v", seen), kind, content)
	}
	// seen is what the list says to an assistant, 0 for no picture.
	seen := func() int64 {
		t.Helper()
		_, text := f.send(t, f.as(helper), http.MethodGet, "/api/products", "")
		var got struct{ Products []struct{ PictureID *int64 } }
		if err := json.Unmarshal([]byte(text), &got); err != nil || len(got.Products) != 1 || !strings.Contains(text, `"pictureId":`) {
			t.Fatal(text, err)
		}
		if got.Products[0].PictureID == nil {
			return 0
		}
		return *got.Products[0].PictureID
	}

	small, large := flat(t, 20, 20), noise(t, 700, 600)
	if len(large) <= 1<<20 || seen() != 0 {
		t.Fatal("this proves nothing:", len(large), seen())
	}
	const wrong, code = `"field":"picture"`, `"code":"`
	for name, c := range map[string]struct {
		from          *client
		seen          any
		kind, content string
		status        int
		says          string
	}{
		"a PDF":              {f.as(boss), 0, "image/png", string(madeUpPDF), 422, wrong},
		"a text":             {f.as(boss), 0, "image/png", "made up", 422, wrong},
		"nothing":            {f.as(boss), 0, "image/png", "", 422, wrong},
		"half a picture":     {f.as(boss), 0, "image/png", small[:len(small)/2], 422, wrong},
		"more than 1 MB":     {f.as(boss), 0, "image/png", large, 422, "1 MB"},
		"too wide":           {f.as(boss), 0, "image/png", flat(t, 1601, 10), 422, "1,600"},
		"too high":           {f.as(boss), 0, "image/png", flat(t, 10, 1601), 422, "1,600"},
		"said to be a PDF":   {f.as(boss), 0, "application/pdf", small, 415, code + "not_this_type"},
		"no number":          {f.as(boss), "", "image/png", small, 400, code + "bad_request"},
		"another one seen":   {f.as(boss), 7, "image/png", small, 409, code + "picture_changed"},
		"from an assistant":  {f.as(helper), 0, "image/png", small, 403, code + "forbidden"},
		"from a locked till": {f.as(0), 0, "image/png", small, 401, code + "locked"},
	} {
		if status, text := change(c.from, c.seen, c.kind, c.content); status != c.status || !strings.Contains(text, c.says) {
			t.Errorf("PRD-01/S52 PRD-01/S50 %s: %d %s", name, status, text)
		}
	}
	for _, version := range []string{"", "&version=", "&version=x", "&version=4294967297"} {
		if status, text := f.sendAs(t, f.as(boss), http.MethodPost, "/api/products/1/picture/change?replaces=0"+version, "image/png", small); status != http.StatusBadRequest {
			t.Errorf("PRD-01/S62 with %q: %d %s", version, status, text)
		}
	}
	if n := count(t, f.db.Owner, "select (select count(*) from platform.file_object) + (select count(*) from platform.file_claim)"); n != 0 {
		t.Errorf("PRD-01/S52 %d files were kept", n)
	}

	// A picture with a text in it, as a phone writes the place.
	const place = "made-up place 13.7,100.5"
	const text = "Comment\x00" + place
	body := append([]byte("tEXt"), text...)
	chunk := binary.BigEndian.AppendUint32(nil, uint32(len(text)))
	chunk = binary.BigEndian.AppendUint32(append(chunk, body...), crc32.ChecksumIEEE(body))
	const head = 8 + 25 // the start of a PNG and its first chunk
	exact := flat(t, 1600, 1600)
	var last int64
	for _, content := range []string{small[:head] + string(chunk) + small[head:], exact} {
		status, answer := change(f.as(boss), last, "image/png", content)
		if status != http.StatusOK {
			t.Fatalf("PRD-01/S48 %d %s", status, answer)
		}
		before := last
		if last = seen(); last == before {
			t.Error("PRD-01/S48 it is still the picture", last)
		}
		if want := fmt.Sprintf(`{"pictureId":%d,"pictureToCheck":false}`, last); strings.TrimSpace(answer) != want {
			t.Errorf("PRD-01/S62 the answer is %s, want %s", answer, want)
		}
		for _, from := range []*client{f.as(boss), f.as(helper), in(2, 4)} {
			if status, _, got := f.ask(t, from, http.MethodGet, files.ProductPicture, last); status != http.StatusOK || strings.Contains(string(got), place) || !strings.HasPrefix(string(got), small[:8]) {
				t.Errorf("PRD-01/S48 PRD-01/S52 %+v opens the picture: %d, %d bytes", from.who, status, len(got))
			}
			if status, _, _ := f.ask(t, from, http.MethodGet, files.ProductPicture, before); status != http.StatusNotFound {
				t.Errorf("PRD-01/S48 %+v opens the picture of before: %d", from.who, status)
			}
		}
	}
	// So that a till can tell a picture of another database with the same number.
	var point db.Point
	if err := db.New(f.db.App).Read(t.Context(), db.Actor{Shop: 1, Staff: boss}, func(ctx context.Context, r db.Reader) (err error) {
		point, err = db.PointOf(ctx, r)
		return err
	}); err != nil || point.Epoch == "" {
		t.Fatal(point, err)
	}
	if _, header, _ := f.ask(t, f.as(helper), http.MethodGet, files.ProductPicture, last); header.Get("PharmaFlow-Epoch") != point.Epoch {
		t.Errorf("POS-01/S48 the picture is of %q, and a sale set would be of %q", header.Get("PharmaFlow-Epoch"), point.Epoch)
	}
	if status, _, _ := f.ask(t, f.as(0), http.MethodGet, files.ProductPicture, last); status != http.StatusUnauthorized {
		t.Error("PRD-01/S50 a locked till opens the picture:", status)
	}

	if err := f.shelf.Compare(t.Context()); err != nil {
		t.Fatal(err)
	}
	if n := count(t, f.db.Owner, "select files * 1000 + loose * 100 + let_go * 10 + missing from platform.file_check"); n != 2110 {
		t.Errorf("PRD-01/S58 files, without a row, let go, missing: %04d, want 2110", n)
	}

	renamed := strings.Replace(strings.Replace(madeUpDrug, "{", `{"version": 1, `, 1), "Tab", "Cap", 1)
	if status, text := f.send(t, f.as(boss), http.MethodPost, "/api/products/1/change", renamed); status != http.StatusNoContent {
		t.Fatal(status, text)
	}
	says := func(want string) {
		t.Helper()
		if _, text := f.send(t, f.as(boss), http.MethodGet, "/api/products/1", ""); !strings.Contains(text, want) {
			t.Errorf("PRD-01/S54 PRD-01/S55 want %s: %s", want, text)
		}
	}
	says(fmt.Sprintf(`"pictureId":%d,"pictureToCheck":true`, last))
	for _, c := range []struct {
		scenario, path, body string
		from                 *client
		status               int
	}{
		{"PRD-01/S50", "keep", fmt.Sprintf(`{"pictureId":%d,"version":2}`, last), f.as(helper), http.StatusForbidden},
		{"PRD-01/S55", "keep", fmt.Sprintf(`{"pictureId":%d,"version":2}`, last), f.as(boss), http.StatusNoContent},
		{"PRD-01/S50", "remove", fmt.Sprintf(`{"pictureId":%d}`, last), f.as(helper), http.StatusForbidden},
	} {
		if status, text := f.send(t, c.from, http.MethodPost, "/api/products/1/picture/"+c.path, c.body); status != c.status {
			t.Errorf("%s %s: %d %s", c.scenario, c.path, status, text)
		}
	}
	says(fmt.Sprintf(`"pictureId":%d,"pictureToCheck":false`, last))
	if status, text := f.send(t, f.as(boss), http.MethodPost, "/api/products/1/picture/remove", fmt.Sprintf(`{"pictureId":%d}`, last)); status != http.StatusNoContent || seen() != 0 {
		t.Errorf("PRD-01/S48 taken away: %d %s", status, text)
	}
	says(`"pictureId":null,"pictureToCheck":false`)
	if status, text := change(f.as(boss), 0, "image/png", small); status != http.StatusOK || !strings.Contains(text, `"pictureToCheck":true`) {
		t.Errorf("PRD-01/S62 from a page of before the product was renamed: %d %s", status, text)
	}
}

func TestSentPictureThroughTheServer(t *testing.T) {
	f := withLogos(t)
	if status, text := f.send(t, f.as(boss), http.MethodPost, "/api/products", madeUpDrug); status != http.StatusCreated {
		t.Fatal(status, text)
	}
	small := flat(t, 20, 20)
	const event = "00000000-0000-4000-8000-00000000000"
	send := func(from *client, event, kind, content string) (int, string) {
		t.Helper()
		return f.sendAs(t, from, http.MethodPost, "/api/products/1/picture/send?version=1&event="+event, kind, content)
	}
	for name, c := range map[string]struct {
		from                 *client
		event, kind, content string
		status               int
		says                 string
	}{
		"neither right": {f.as(bookkeeper), event + "1", "image/png", small, 403, "forbidden"},
		"a locked till": {f.as(0), event + "1", "image/png", small, 401, "locked"},
		"no event":      {f.as(helper), "", "image/png", small, 400, "bad_request"},
		"no such event": {f.as(helper), "made-up", "image/png", small, 400, "bad_request"},
		"a PDF":         {f.as(helper), event + "1", "application/pdf", string(madeUpPDF), 415, "not_this_type"},
		"a large one":   {f.as(helper), event + "1", "image/png", noise(t, 700, 600), 422, "1 MB"},
	} {
		if status, text := send(c.from, c.event, c.kind, c.content); status != c.status || !strings.Contains(text, c.says) {
			t.Errorf("PRD-01/S79 PRD-01/S81 PRD-01/S87 %s: %d %s", name, status, text)
		}
	}
	for n := range 2 { // each is another picture
		for range 2 { // sent again with what nobody reads
			status, text := send(f.as(helper), event+fmt.Sprint(n), "image/png", flat(t, 20+n, 20))
			if want := fmt.Sprintf(`{"pictureId":%d,"isWaiting":true}`, n+1); status != http.StatusOK || strings.TrimSpace(text) != want {
				t.Fatalf("PRD-01/S78 PRD-01/S81 %d %s, want %s", status, text, want)
			}
		}
	}
	opens := func(want string) {
		t.Helper()
		got := ""
		for _, from := range []*client{f.as(helper), f.as(boss), f.as(bookkeeper)} {
			status, _, _ := f.ask(t, from, http.MethodGet, files.ProductPicture, 2)
			got += fmt.Sprint(status, " ")
		}
		if got != want {
			t.Errorf("PRD-01/S78 PRD-01/S82 who sent it, who may take it and somebody else get %s, want %s", got, want)
		}
	}
	opens("200 200 404 ")
	if status, text := f.sendAs(t, f.as(helper), http.MethodPost, "/api/products/1/picture/send?event="+event+"1", "image/png", small); status != http.StatusBadRequest {
		t.Errorf("PRD-01/S89 without the version that was seen: %d %s", status, text)
	}
	for _, one := range []struct {
		from   *client
		status int
		number int
	}{{f.as(helper), 200, 2}, {f.as(boss), 200, 0}, {f.as(0), 401, 0}} {
		if status, text := f.send(t, one.from, http.MethodGet, "/api/sent-pictures?productId=1", ""); status != one.status || strings.Count(text, `"pictureId":`) != one.number {
			t.Errorf("PRD-01/S93 %d %s", status, text)
		}
	}
	decide := func(from *client) (int, string) {
		t.Helper()
		return f.send(t, from, http.MethodPost, "/api/products/1/picture/decide", `{"isTaken":true,"waitingPictureId":2,"pictureId":0,"version":1}`)
	}
	if status, text := decide(f.as(helper)); status != http.StatusForbidden {
		t.Errorf("PRD-01/S85 %d %s", status, text)
	}
	if err := f.shelf.Compare(t.Context()); err != nil {
		t.Fatal(err)
	}
	if n := count(t, f.db.Owner, "select files * 1000 + loose * 100 + let_go * 10 + missing from platform.file_check"); n != 2110 {
		t.Errorf("PRD-01/S86 files, without a row, let go, missing: %04d, want 2110", n)
	}
	if status, text := decide(f.as(boss)); status != http.StatusNoContent {
		t.Errorf("PRD-01/S82 %d %s", status, text)
	}
	opens("200 200 200 ")
}

// A bill of a till that had no network comes in after somebody changed the picture of what it sold.
func TestPictureAfterASale(t *testing.T) {
	f := withLogos(t)
	at := db.New(f.db.App)
	staff, goods, products := org.New(at), stock.New(at), catalog.New(at, drugref.New(), stock.HasMoved)
	f.app = build(api.Spec, fstest.MapFS{}, func(fiber.Ctx) (org.Session, bool, error) { return f.who, f.who.Shop > 0, nil }, staff,
		staff, products, sale.New(at, goods, products), uploadAPI{staff, products, nil, f.shelf, sending})
	drug := strings.Replace(madeUpDrug, `"general"`, `"dangerous"`, 1)
	if status, text := f.send(t, f.as(boss), http.MethodPost, "/api/products", drug); status != http.StatusCreated {
		t.Fatal(status, text)
	}
	if err := dbtest.Exec(t, f.db.Owner, `insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1);
		update catalog.product set needs_pharmacist = false, updated_at = '2026-01-01Z';
		insert into catalog.shop_product (shop_id, product_id, created_at, updated_at) values (1, 1, '2026-01-01Z', '2026-01-01Z');
		insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_at, created_by) values (1, 1, 'retail', 1, 1000, '2026-01-01Z', '2026-01-01Z', 1)`); err != nil {
		t.Fatal(err)
	}
	till := f.as(boss)
	till.who.Device = 1
	soldAt, baht := time.Now().Add(-time.Hour).Format(time.RFC3339), int64(1000)
	reasons := func(n int) string {
		t.Helper()
		bill, err := json.Marshal(sale.Bill{No: fmt.Sprintf("RX-%d", n), SoldAt: soldAt, Seller: new(int64(boss)), Total: &baht, Cash: &sale.Cash{Amount: &baht, Tendered: &baht, Change: new(int64(0))},
			Lines: []sale.Line{{Product: 1, Name: "Made-up Tab", Unit: 1, UnitName: "เม็ด", Factor: 1, Qty: 1, From: catalog.FromRetail, Normal: &baht, Total: &baht}}})
		if err != nil {
			t.Fatal(err)
		}
		path := fmt.Sprintf("/api/bills?seq=%d&shop=1&device=1&event=00000000-0000-4000-8000-%012d", n, n)
		if status, text := f.sendAs(t, till, http.MethodPost, path, "application/vnd.pharmaflow.bill+json", string(bill)); status != http.StatusOK || !strings.Contains(text, `"recorded"`) {
			t.Fatal(status, text)
		}
		return dbtest.Rows(t, f.db.Owner, fmt.Sprintf("select string_agg(c.why, ' ' order by c.why) from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.bill_no = 'RX-%d'", n))
	}
	before := reasons(1)
	for _, why := range []string{sale.HistoryUnchecked, sale.LimitUnchecked, sale.DrugRulesUnchecked} {
		if !strings.Contains(before, why) || strings.Contains(before, sale.ProductChanged) {
			t.Fatal("this proves nothing:", before)
		}
	}
	const change = "/api/products/1/picture/change?version=1&replaces="
	for i, step := range []struct{ what, path, kind, body string }{ // the product was renamed before the sale, or keep does nothing
		{"put there", change + "0", "image/png", flat(t, 20, 20)},
		{"changed", change + "1", "image/png", flat(t, 30, 20)},
		{"kept", "/api/products/1/picture/keep", "application/json", `{"pictureId":2,"version":1}`},
		{"removed", "/api/products/1/picture/remove", "application/json", `{"pictureId":2}`},
	} {
		if err := dbtest.Exec(t, f.db.Owner, "update catalog.product set picture_to_check = picture_file_id is not null"); err != nil {
			t.Fatal(err)
		}
		if status, text := f.sendAs(t, f.as(boss), http.MethodPost, step.path, step.kind, step.body); status != http.StatusNoContent && status != http.StatusOK {
			t.Fatal(step.what, status, text)
		}
		if got := reasons(i + 2); got != before {
			t.Errorf("PRD-01/S61 the picture was %s after the sale: %s, want %s", step.what, got, before)
		}
	}
	if got := dbtest.Rows(t, f.db.Owner, "select concat_ws(' ', staff_id, before, after, now() - created_at < interval '1 minute') from platform.audit_log where action = 'product.picture_kept'"); got != fmt.Sprintf(`%d {"picture_to_check": true} {"picture_to_check": false} t`, boss) {
		t.Error("PRD-01/S61 PRD-01/S56 the audit log says of who kept it:", got)
	}
}
