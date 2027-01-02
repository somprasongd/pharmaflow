package server

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
)

// bound is the SHA-256 that test/cases/prescription-seal.json explains. An empty part is one that nobody knows.
func bound(parts ...string) string {
	h := sha256.New()
	for _, part := range parts {
		if part == "" {
			h.Write([]byte{0xff, 0xff, 0xff, 0xff})
			continue
		}
		h.Write(binary.BigEndian.AppendUint32(nil, uint32(len(part)))) // #nosec G115 -- a made-up picture
		h.Write([]byte(part))
	}
	return hex.EncodeToString(h.Sum(nil))
}

func TestPicturesOfAPrescription(t *testing.T) {
	f := withLogos(t)
	const ownOnly, sister = 7, 8 // a pharmacist who sees only their own bills, and the owner of another shop of the same legal entity
	if _, err := f.db.Owner.Exec(t.Context(), `insert into org.shop (legal_entity_id, name) values (1, 'three');
		insert into org.staff (organization_id, name, sales_scope, license_no) values (1, 'สมมติ เห็นบิลตัวเอง', 'own', 'สมมติ 12'), (1, 'สมมติ สาขาสาม', 'all', null);
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 7, 'pharmacist'), (3, 8, 'owner');
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (1, 'B', 'หลังร้าน', 1), (2, 'A', 'หน้าร้าน', 4), (3, 'A', 'หน้าร้าน', 8)`); err != nil {
		t.Fatal(err)
	}
	device := func(shop, id int64) *client { // nobody has unlocked it
		return &client{who: org.Session{Actor: db.Actor{Shop: shop, Device: id}}}
	}
	till, salt := device(1, 1), strings.Repeat("0a", 32)
	first, second := string(madeUpPicture(t)), noise(t, 20, 20)
	names := []string{bound(salt, "picture", first), bound(salt, "picture", second), bound(salt, "picture", string(madeUpPDF))}
	event := func(n int) string { return fmt.Sprintf("00000000-0000-4000-8000-%012d", n) }
	sell := func(n int, pictures ...string) (int, string) {
		t.Helper()
		parts := append([]string{salt, event(n), "prescription", "", "", "", "", "", "", "", ""}, pictures...)
		text := fmt.Sprintf(`{"no":"RX-%d","soldAt":%q,"rulesVersion":1,"shop":{"name":"one"},"lines":[{"product":1,"name":"สมมติ","unit":1,"unitName":"","factor":1,"qty":1,"from":""}],"prescribed":{"lines":[1],"seal":%q},"prescription":{"lines":[1],"patientName":null,"patientYears":null,"patientMonths":null,"patientAddress":null,"prescriberName":null,"prescriberProfession":null,"prescriberPlace":null,"prescriptionNo":null,"salt":%q,"pictures":["%s"]}}`,
			n, time.Now().Add(-time.Hour).Format(time.RFC3339), bound(parts...), salt, strings.Join(pictures, `","`))
		return f.sendAs(t, till, http.MethodPost, fmt.Sprintf("/api/bills?seq=%d&event=%s", n, event(n)), "application/vnd.pharmaflow.bill+json", text)
	}
	gives := func(scenario string, from *client, event, name, picture string, status int, code string) {
		t.Helper()
		if got, text := f.sendAs(t, from, http.MethodPost, "/api/prescription-pictures?event="+event+"&picture="+name, "image/png", picture); got != status || !strings.Contains(text, code) {
			t.Errorf("POS-07/%s: %d %s, want %d %s", scenario, got, text, status, code)
		}
	}
	gives("S173 before its bill", till, event(1), names[0], first, 409, `"bill_not_here"`)
	if status, text := sell(1, names...); status != 200 || !strings.Contains(text, `"recorded"`) {
		t.Fatal(status, text)
	}
	gives("S180 another device", device(1, 2), event(1), names[0], first, 409, `"bill_not_here"`)
	gives("S180 another shop", device(3, 4), event(1), names[0], first, 409, `"bill_not_here"`)
	gives("S180 another legal entity", device(2, 3), event(1), names[0], first, 409, `"bill_not_here"`)
	gives("S180 nobody", &client{}, event(1), names[0], first, 401, `"signed_out"`)
	gives("S173 other bytes", till, event(1), names[0], second, 409, `"picture_not_taken"`)
	gives("S173 no number of a bill", till, "x", names[0], first, 400, `"bad_request"`)
	gives("S174 a letter", till, event(1), names[2], string(madeUpPDF), 422, `"invalid"`)
	gives("S172 while it is locked", till, event(1), names[0], first, 204, "")
	gives("S172 again", till, event(1), names[0], first, 204, "")
	if n := count(t, f.db.Owner, "select count(*) from platform.file_object"); n != 1 {
		t.Fatalf("POS-07/S172 %d files", n)
	}

	opens := func(scenario string, from *client, status int) {
		t.Helper()
		if got, _, body := f.ask(t, from, http.MethodGet, files.Prescription, 1); got != status || bytes.Equal(body, []byte(first)) != (status == 200) {
			t.Errorf("POS-07/%s: %d, %d bytes", scenario, got, len(body))
		}
	}
	_, text := f.send(t, f.as(chemist), http.MethodGet, "/api/bills/1/prescription", "")
	if !strings.Contains(text, `"pictures":[{"fileId":1},{"fileId":null},{"fileId":null}]`) || strings.Contains(text, names[0]) || strings.Contains(text, names[1]) {
		t.Errorf("POS-07/S176 %s", text)
	}
	opens("S178 the owner", f.as(boss), 200)
	opens("S178 a pharmacist", f.as(chemist), 200)
	opens("S179 an assistant", f.as(helper), 404)
	opens("S179 an accountant", f.as(bookkeeper), 404)
	opens("S179 who sees only their own bills", f.as(ownOnly), 404)
	opens("S179 another shop", in(3, sister), 404)
	opens("S179 another legal entity", in(2, 4), 404)
	opens("S179 a locked device", till, 401)
	if _, err := f.db.Owner.Exec(t.Context(), `insert into org.staff_permission (shop_id, staff_id, permission, allowed) select 1, 5, p, false from unnest(array['view-health', 'open-health-when-needed']) p`); err != nil {
		t.Fatal(err)
	}
	opens("S178 a pharmacist without the right since", f.as(chemist), 404)
	if n, all := count(t, f.db.Owner, "select count(*) from platform.audit_log where action = 'bill.picture_seen' and shop_id = 1 and staff_id in (1, 5) and entity = 'sale.sale' and entity_id = 1 and before is null and after is null"),
		count(t, f.db.Owner, "select count(*) from platform.audit_log where action in ('bill.picture_seen', 'file.opened')"); n != 2 || all != 4 {
		t.Errorf("POS-07/S178 POS-07/S179 %d entries name the bill, of %d", n, all)
	}
	// All places are taken.
	product := f.add(t, files.ProductPicture, []byte(first))
	var held sync.WaitGroup
	defer held.Wait() // after the ends below
	for range files.MostStored {
		from, to := io.Pipe()
		held.Go(func() {
			_, _ = f.shelf.Add(t.Context(), db.Actor{Shop: 1, Staff: boss}, files.Logo, from, "file.added", "", nil)
		})
		_, _ = to.Write(madeUpPDF[:9]) // now it has its place
		defer func() { _ = to.CloseWithError(io.ErrUnexpectedEOF) }()
	}
	for range files.MostOpen {
		if _, err := f.shelf.Open(t.Context(), db.Actor{Shop: 1, Staff: boss}, files.Prescription, 1); err != nil {
			t.Fatal(err)
		}
	}
	opens("S181 too many are open", f.as(boss), 503)
	gives("S181 too many come in", till, event(1), names[1], second, 503, `"files_busy"`)
	if status, text := sell(2, names[0]); status != 200 || !strings.Contains(text, `"recorded"`) {
		t.Errorf("POS-07/S181 a bill waits for pictures: %d %s", status, text)
	}
	if _, err := f.shelf.Open(t.Context(), db.Actor{Shop: 1, Staff: boss}, files.ProductPicture, product); err != nil {
		t.Error("POS-07/S181 the picture of a product waits for prescriptions:", err)
	}
	if _, err := f.db.Owner.Exec(t.Context(), `create function public.fail_seen() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$;
		create trigger fail before insert on platform.audit_log for each row when (new.action = 'bill.picture_seen') execute function public.fail_seen()`); err != nil {
		t.Fatal(err)
	}
	opens("S178 nobody could say who looked", f.as(boss), 500)
}
