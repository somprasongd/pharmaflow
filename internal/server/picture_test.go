package server

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"image"
	"image/png"
	"net/http"
	"strings"
	"testing"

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
		return f.sendAs(t, from, http.MethodPost, fmt.Sprintf("/api/products/1/picture/change?replaces=%v", seen), kind, content)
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
		if status, text := change(f.as(boss), last, "image/png", content); status != http.StatusNoContent {
			t.Fatalf("PRD-01/S48 %d %s", status, text)
		}
		before := last
		if last = seen(); last == before {
			t.Error("PRD-01/S48 it is still the picture", last)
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
}
