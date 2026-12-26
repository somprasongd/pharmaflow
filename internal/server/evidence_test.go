package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/platform/files"
)

func TestLetterThroughTheServer(t *testing.T) {
	f := withLogos(t)
	const key = "drug_item_discount"
	if status, text := f.send(t, f.as(boss), http.MethodPost, "/api/unconfirmed/answer", `{"key":"`+key+`","version":0,"answer":"can","condition":null,"letterNo":"1/2569","answeredBy":"สมมติ","answeredOn":"2026-01-31","message":"สมมติ"}`); status != http.StatusNoContent {
		t.Fatal(status, text)
	}
	attach := func(from *client, about, kind, content string) (int, string) {
		t.Helper()
		return f.sendAs(t, from, http.MethodPost, "/api/unconfirmed/answer/attach?"+about, kind, content)
	}
	picture, small := string(madeUpPicture(t)), noise(t, 20, 20) // a JPEG and a PNG
	webp := "RIFF\x00\x00\x00\x00WEBPVP8 " + strings.Repeat("\x00", 40)
	const wrong, code = `"field":"file"`, `"code":"`
	for name, c := range map[string]struct {
		about, kind, content string
		status               int
		says                 string
	}{
		"a WebP":                {"answer=1&after=0", "image/png", webp, 422, wrong},
		"said to be a WebP":     {"answer=1&after=0", "image/webp", small, 415, code + "not_this_type"},
		"a text":                {"answer=1&after=0", "application/pdf", "made up", 422, wrong},
		"nothing":               {"answer=1&after=0", "application/pdf", "", 422, wrong},
		"half a PDF":            {"answer=1&after=0", "application/pdf", string(madeUpPDF[:40]), 422, wrong},
		"too large":             {"answer=1&after=0", "image/png", small + strings.Repeat("x", files.MaxSize), 422, wrong},
		"no answer":             {"after=0", "application/pdf", string(madeUpPDF), 400, code + "bad_request"},
		"not which file before": {"answer=1", "application/pdf", string(madeUpPDF), 400, code + "bad_request"},
		"an unknown answer":     {"answer=9&after=0", "application/pdf", string(madeUpPDF), 404, code + "not_found"},
	} {
		if status, text := attach(f.as(boss), c.about, c.kind, c.content); status != c.status || !strings.Contains(text, c.says) {
			t.Errorf("SYS-09/S40 %s: %d %s", name, status, text)
		}
	}
	if status, text := attach(f.as(helper), "answer=1&after=0", "application/pdf", string(madeUpPDF)); status != http.StatusForbidden {
		t.Errorf("SYS-09/S42 the assistant attaches: %d %s", status, text)
	}
	if n := count(t, f.db.Owner, "select count(*) from platform.file_object"); n != 0 {
		t.Errorf("SYS-09/S40 %d files were kept", n)
	}
	after, reason := int64(0), ""
	for _, one := range []struct{ kind, content string }{{"application/pdf", string(madeUpPDF)}, {"image/jpeg", picture}, {"image/png", small}} {
		if status, text := attach(f.as(boss), fmt.Sprintf("answer=1&after=%d%s", after, reason), one.kind, one.content); status != http.StatusNoContent {
			t.Fatalf("SYS-09/S40 %s: %d %s", one.kind, status, text)
		}
		_, text := f.send(t, f.as(boss), http.MethodGet, "/api/unconfirmed", "")
		var all []struct {
			Key         string
			IsConfirmed bool
			Answers     []struct{ Files []struct{ ID int64 } }
		}
		if err := json.Unmarshal([]byte(text), &all); err != nil || all[0].Key != key || !all[0].IsConfirmed {
			t.Fatalf("SYS-09/S41 %v %s", err, text)
		}
		after, reason = all[0].Answers[0].Files[0].ID, "&reason=more"
		if status, header, body := f.ask(t, f.as(boss), http.MethodGet, files.Answer, after); status != http.StatusOK || header.Get("Content-Type") != one.kind || string(body) != one.content {
			t.Errorf("SYS-09/S40 opened: %d %v, %d bytes", status, header, len(body))
		}
	}
	if n := count(t, f.db.Owner, "select count(*) from org.shop_option_file"); n != 3 {
		t.Errorf("SYS-09/S43 %d files", n)
	}
}
