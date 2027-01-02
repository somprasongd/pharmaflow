package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func TestWhoFillsInAPrescription(t *testing.T) {
	c, owner := start(t, api.Spec)
	exec := func(sql string) {
		t.Helper()
		if _, err := owner.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	// No prescription of a bill came. 1: of the owner. 2: of person 6, and voided. 3: more than a year ago. 4: of another legal entity. 5: has nothing to do with one.
	const pharmacist, own, noBills, reader, filler = 5, 6, 7, 8, 9
	exec(`insert into org.staff (organization_id, name, sales_scope, license_no) values (1, 'สมมติ เภสัชกร', 'all', 'สมมติ 11'), (1, 'สมมติ เห็นบิลตัวเอง', 'own', 'สมมติ 12'), (1, 'สมมติ ไม่เห็นบิล', 'all', 'สมมติ 13'), (1, 'สมมติ ดูอย่างเดียว', 'all', 'สมมติ 14'), (1, 'สมมติ ดูไม่ได้', 'all', 'สมมติ 15');
		insert into org.staff_shop (shop_id, staff_id, role) select 1, n, 'pharmacist' from generate_series(5, 9) n;
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 7, 'sell', false), (1, 7, 'view-sales-report', false), (1, 8, 'edit-drug-register', false), (1, 9, 'view-health', false);
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (2, 'A', 'หน้าร้าน', 4);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('made up'));
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id, sold_at) select shop, shop, gen_random_uuid(), shop, (case when no = 'e' then '{}' else '{"lines":[{}],"prescribed":{"lines":[1],"seal":"x"}}' end)::json, no, seller, now() - old
			from (values (1, 'a', 1, interval '2 days'), (1, 'b', 6, interval '3 days'), (1, 'c', 1, interval '400 days'), (2, 'd', 4, interval '1 day'), (1, 'e', 1, interval '1 day')) v (shop, no, seller, old);
		insert into sale.sale_check (shop_id, sale_id, why) select shop_id, id, 'prescription_missing' from sale.sale where bill_no <> 'e'`)
	exec(`insert into sale.sale_return (shop_id, legal_entity_id, device_id, created_by, sale_id, n, return_no, event_id, content_hash, reason, amount, is_void) values (1, 1, 1, 1, 2, 1, 'made-up', gen_random_uuid(), sha256('x'), 'made up', 0, true)`)
	names := []string{"ผู้ป่วยสมมติ", "ที่อยู่ผู้ป่วยสมมติ", "ผู้สั่งสมมติ", "ที่ทำงานสมมติ"}
	at := func(staff int64) *client {
		return &client{who: org.Session{Actor: db.Actor{Shop: 1, Staff: staff, Device: 1}}}
	}
	all := ""
	fills := func(scenario string, staff int64, bill, saw int, name string, status int) {
		t.Helper()
		got, body := c.send(t, at(staff), "POST", fmt.Sprintf("/api/bills/%d/prescription", bill), fmt.Sprintf(`{"fillsSeen":%d,"fields":{"patientName":%s,"patientYears":40,"patientMonths":null,"patientAddress":"%s","prescriberName":"%s","prescriberProfession":"physician","prescriberPlace":"%s","prescriptionNo":null,"hasNoNumber":true}}`, saw, name, names[1], names[2], names[3]))
		if all += body; got != status {
			t.Errorf("%s %d fills in bill %d: %d %s, want %d", scenario, staff, bill, got, body, status)
		}
	}
	waits := func(scenario string, staff int64, want string) {
		t.Helper()
		_, body := c.send(t, at(staff), "GET", "/api/pending", "")
		var kinds []struct {
			Kind  string
			Count int64
			Items []struct{ Title, Detail, OpenAt string }
		}
		_ = json.Unmarshal([]byte(body), &kinds) // nobody signed in gets no list
		short := ""
		for _, kind := range kinds {
			if kind.Kind == "bill.prescription_incomplete" {
				short = fmt.Sprint(kind.Count, kind.Items)
			}
		}
		if all += body; short != want {
			t.Errorf("%s %d: %s, want %s", scenario, staff, short, want)
		}
	}
	name := `"` + names[0] + `"`
	for staff, status := range map[int64]int{boss: 403, 2: 403, noBills: 403, reader: 403, filler: 403, 0: 401} {
		fills("POS-07/S150", staff, 1, 0, name, status)
		waits("POS-07/S158 who cannot fill it in", staff, "")
	}
	fills("POS-07/S159 of somebody else", own, 1, 0, name, 404)
	fills("POS-07/S159 of another shop", pharmacist, 4, 0, name, 404)
	fills("POS-07/S159 none", pharmacist, 99, 0, name, 404)
	const first, second = "{บิล a ใบสั่งยาไม่มาถึง เติมจากใบกระดาษ ขาด 7 ช่อง /sale/bills?bill=1}", "{บิล b ใบสั่งยาไม่มาถึง เติมจากใบกระดาษ ขาด 7 ช่อง · ยกเลิกทั้งบิลแล้ว /sale/bills?bill=2}"
	waits("POS-07/S158 the oldest first", pharmacist, "2 ["+second+" "+first+"]")
	waits("POS-07/S158 only their own", own, "1 ["+second+"]")
	fills("POS-07/S158 older than a year", pharmacist, 3, 0, name, 204)
	fills("POS-07/S150", pharmacist, 1, 0, name, 204)
	waits("POS-07/S158 filled in", pharmacist, "1 ["+second+"]")
	fills("POS-07/S158", pharmacist, 1, 1, "null", 204)
	waits("POS-07/S158 cleared", pharmacist, "2 ["+second+" "+strings.Replace(first, "7", "1", 1)+"]")

	// These came, and no reason of the bill is about them. f: lacks the number. g: is not the one of the bill. h: has all of it.
	var file struct {
		Cases []struct {
			Seal         string
			Prescription json.RawMessage
		}
	}
	cases, err := os.ReadFile("../../test/cases/prescription-seal.json")
	if err := errors.Join(err, json.Unmarshal(cases, &file)); err != nil {
		t.Fatal(err)
	}
	for _, came := range []struct {
		no, event, seal string
		hours, its      int
	}{{"f", "000000000001", file.Cases[0].Seal, 12, 0}, {"g", "000000000002", file.Cases[0].Seal, 11, 0}, {"h", "00000000000b", file.Cases[2].Seal, 10, 2}} {
		exec(fmt.Sprintf(`insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id, sold_at) values (1, 1, '00000000-0000-4000-8000-%s', 1, '{"lines":[{}],"prescribed":{"lines":[1],"seal":"%s"}}', '%s', 1, now() - interval '%d hours')`, came.event, came.seal, came.no, came.hours))
		exec(fmt.Sprintf(`insert into sale.sale_prescription (shop_id, bill_event_id, device_id, is_readable, content_hash, lines, patient_name, patient_years, patient_months, patient_address, prescriber_name, prescriber_profession, prescriber_place, prescription_no, seal_salt, is_late)
			select 1, s.event_id, 1, true, 'x', '{1}', p ->> 'patientName', (p ->> 'patientYears')::integer, (p ->> 'patientMonths')::integer, p ->> 'patientAddress', p ->> 'prescriberName', p ->> 'prescriberProfession', p ->> 'prescriberPlace', p ->> 'prescriptionNo', p ->> 'salt', false from sale.sale s, (select '%s'::json) j (p) where s.bill_no = '%s'`, file.Cases[came.its].Prescription, came.no))
	}
	waits("POS-07/S158 those that came", pharmacist, "4 ["+second+" "+strings.Replace(first, "7", "1", 1)+
		" {บิล f ใบสั่งยา ขาด 1 ช่อง /sale/bills?bill=6} {บิล g ใบสั่งยาที่มาไม่ตรงกับบิล เติมจากใบกระดาษ ขาด 7 ช่อง /sale/bills?bill=7}]")

	exec(`create function public.fail_fill() returns trigger language plpgsql as $$ begin raise exception '% % %', new.patient_name, new.patient_address, new.prescriber_name; end $$; create trigger fail before insert on sale.sale_prescription_fill for each row execute function public.fail_fill()`)
	fills("POS-07/S159 the database refuses", pharmacist, 2, 0, name, 500)
	for _, path := range []string{"/api/bills/1", "/api/bills", "/api/bill-queue", "/api/trace"} {
		_, body := c.send(t, at(boss), "GET", path, "")
		all += body
	}
	for _, one := range names {
		if strings.Contains(all, one) {
			t.Errorf("POS-07/S159 %s is in an answer", one)
		}
	}
}
