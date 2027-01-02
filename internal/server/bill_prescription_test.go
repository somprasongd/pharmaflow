package server

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestWhoReadsAPrescription(t *testing.T) {
	c, owner := start(t, api.Spec)
	var file struct {
		Cases []struct {
			Event, Seal  string
			Prescription json.RawMessage
		}
	}
	cases, err := os.ReadFile("../../test/cases/prescription-seal.json")
	if err := errors.Join(err, json.Unmarshal(cases, &file)); err != nil {
		t.Fatal(err)
	}
	its := file.Cases[0]                                              // everybody in it is made up. It lacks the number
	const pharmacist, own, noBills, accountant, asked = 5, 6, 7, 8, 9 // bill 1 is of the owner, 2 of a shop of another legal entity
	if _, err := owner.Exec(t.Context(), `insert into org.staff (organization_id, name, sales_scope, license_no) values (1, 'สมมติ เภสัชกร', 'all', 'สมมติ 11'), (1, 'สมมติ เห็นบิลตัวเอง', 'own', 'สมมติ 12'), (1, 'สมมติ ไม่เห็นบิล', 'all', 'สมมติ 13'), (1, 'สมมติ บัญชี', 'all', null), (1, 'สมมติ ได้สิทธิ์เพิ่ม', 'all', null);
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'pharmacist'), (1, 6, 'pharmacist'), (1, 7, 'pharmacist'), (1, 8, 'accountant'), (1, 9, 'accountant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 7, 'sell', false), (1, 7, 'view-sales-report', false), (1, 9, 'open-health-when-needed', true);
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (2, 'A', 'หน้าร้าน', 4);
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id) select n, n, '`+its.Event+`', n, '{"lines":[{}],"prescribed":{"lines":[1],"seal":"`+its.Seal+`"}}', 'a', 1 from generate_series(1, 2) n`); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(t.Context(), `insert into sale.sale_prescription (shop_id, bill_event_id, device_id, is_readable, content_hash, lines, patient_name, patient_years, patient_address, prescriber_name, prescriber_profession, prescriber_place, seal_salt, is_late)
		select s.shop_id, s.event_id, s.device_id, true, 'x', '{1}', p ->> 'patientName', (p ->> 'patientYears')::integer, p ->> 'patientAddress', p ->> 'prescriberName', p ->> 'prescriberProfession', p ->> 'prescriberPlace', p ->> 'salt', false from sale.sale s, (select $1::json) j (p)`, string(its.Prescription)); err != nil {
		t.Fatal(err)
	}
	names := []string{"ผู้ป่วยสมมติ", "ที่อยู่ผู้ป่วยสมมติ", "ผู้สั่งสมมติ", "ที่ทำงานสมมติ"}
	gone := map[string]bool{}
	for _, one := range []struct {
		who, bill string
		staff     int64
		status    int
	}{
		{"a pharmacist", "1", pharmacist, 200}, {"an owner", "1", boss, 200}, {"who got the right", "1", asked, 200},
		{"an assistant", "1", 2, 403}, {"an accountant", "1", accountant, 403}, {"who may not open bills", "1", noBills, 403}, {"nobody", "1", 0, 401},
		{"of somebody else", "1", own, 404}, {"of another shop", "2", pharmacist, 404}, {"none", "99", pharmacist, 404},
	} {
		status, body := c.send(t, c.as(one.staff), "GET", "/api/bills/"+one.bill+"/prescription", "")
		if status != one.status || strings.Contains(body, `"state":"came"`) != (status == 200) {
			t.Errorf("POS-07/S140 POS-07/S141 POS-07/S148 %s, bill %s: %d %s", one.who, one.bill, status, body)
		}
		if status == 404 {
			same, _, _ := strings.Cut(body, `,"requestId"`) // the last field, and another for each request
			gone[same] = true
		}
		for _, name := range names {
			if strings.Contains(body, name) != (status == 200) {
				t.Errorf("POS-07/S140 POS-07/S141 %s, %s: %s", one.who, name, body)
			}
		}
	}
	if len(gone) != 1 {
		t.Errorf("POS-07/S148 the answers tell them apart: %v", gone)
	}
	const seen = "select string_agg(concat_ws(' ', shop_id, staff_id, entity_id), ', ' order by id) from platform.audit_log where action = 'bill.paper_seen'"
	var who string
	if err := owner.QueryRow(t.Context(), seen).Scan(&who); err != nil || who != "1 5 1, 1 1 1, 1 9 1" {
		t.Errorf("POS-07/S140 POS-07/S141 who looked: %q %v", who, err)
	}

	told := ""
	for _, staff := range []int64{boss, pharmacist, accountant, 2} {
		for _, path := range []string{"/api/bills/1", "/api/bills", "/api/bill-queue", "/api/bills/1/returns", "/api/bills/1/labels", "/api/pending", "/api/trace"} {
			_, body := c.send(t, c.as(staff), "GET", path, "")
			if told += body; path == "/api/bills/1" && (!strings.Contains(body, `"prescription":{"missing":1,"state":"came"}`) || strings.Contains(body, "prescriptionNo")) {
				t.Errorf("POS-07/S141 %d reads %s", staff, body)
			}
		}
	}
	for _, name := range append(names, its.Seal) {
		if strings.Contains(told, name) {
			t.Errorf("POS-07/S149 %s is in another answer", name)
		}
	}
}
