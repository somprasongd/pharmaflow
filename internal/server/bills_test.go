package server_test

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

func TestBillsOfADevice(t *testing.T) {
	text := logged(t)
	d := dbtest.New(t)
	token := strings.Repeat("a", 43)
	if err := dbtest.Exec(t, d.Owner, `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a');
		insert into org.shop (legal_entity_id, name) values (1, 'one'), (1, 'two'); insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'); insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (1, 'B', 'หลังร้าน', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('`+token+`')), (1, 2, 1, sha256('`+strings.Repeat("b", 43)+`'))`); err != nil {
		t.Fatal(err)
	}
	app := server.New("1.2.3", d.App, fstest.MapFS{}, nil)
	const bills = "/api/bills?seq=1&shop=2&device=2&event=00000000-0000-4000-8000-00000000000"
	soldAt := time.Now().AddDate(0, 0, -7).Format(time.RFC3339) // more than 30 days ago is another reason to look at it
	bill := `{"no":"RX-1","soldAt":"` + soldAt + `","rulesVersion":1,"shop":{"name":"` + madeUp[0] + `"},"shopId":2,"deviceId":2}`
	change := func(*http.Request) {} // of the next one
	asks := func(scenario, token, path, kind, body string, status int, want string) {
		t.Helper()
		method := http.MethodPost
		if kind == "" {
			method = http.MethodGet
		}
		req, err := http.NewRequestWithContext(t.Context(), method, "http://shop.test"+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", kind)
		req.Header.Set("Cookie", "__Host-pharmaflow="+token)
		change(req)
		change = func(*http.Request) {}
		if got, _, answer := send(t, app, req); got != status || !strings.Contains(answer, want) {
			t.Errorf("%s %s: %d %s, want %d %s", scenario, path, got, answer, status, want)
		}
	}
	sends := func(scenario, token, event, bill string, status int, want string) {
		t.Helper()
		asks(scenario, token, bills+event, "application/vnd.pharmaflow.bill+json", bill, status, want)
	}
	sends("BIL-01/S14 locked", token, "1", bill, 200, `{"result":"recorded","billId":1,"checks":8}`)
	if got := dbtest.Rows(t, d.Owner, "select concat_ws(' ', shop_id, device_id) from sale.sale"); got != "1 1" {
		t.Errorf("BIL-01/S14 the bill is of %s", got)
	}
	sends("BIL-01/S14 nobody", "", "2", bill, 401, `"code":"signed_out"`)
	sends("BIL-01/S16", token, "3", `{"`+madeUp[0], 200, `"kept"`)
	sends("BIL-01/S17", token, "4", strings.Repeat(" ", 300<<10), 409, `"code":"bill_not_kept"`)
	asks("BIL-01/S14 a type that another web site could send", token, bills+"1", "text/plain", bill, 415, "")

	change = func(r *http.Request) { r.Header.Set("Content-Length", "20000") }
	sends("BIL-01/S16 the line is cut", token, "6", bill+strings.Repeat(" ", 12000), 503, `"code":"upload_slow"`)
	if n := dbtest.Rows(t, d.Owner, "select count(*)::text from sale.sale_sent where event_id::text like '%6'"); n != "0" {
		t.Errorf("BIL-01/S16 a part of a bill is kept: %s", n)
	}
	change = func(r *http.Request) { r.ContentLength, r.TransferEncoding = -1, []string{"chunked"} }
	sends("BIL-01/S16 without a length", token, "1", bill, 200, `{"result":"same"`)

	if err := dbtest.Exec(t, d.Owner, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception '%', new.printed_name; end $$;
		create trigger fail before insert on sale.sale_line for each row execute function public.fail()`); err != nil {
		t.Fatal(err)
	}
	line := `,"lines":[{"product":1,"name":"` + madeUp[0] + `","unit":1,"unitName":"","factor":1,"qty":1,"from":""}]}`
	sends("BIL-01/S19", token, "5", strings.TrimSuffix(bill, "}")+line, 200, `"kept"`)

	if err := dbtest.Exec(t, d.Owner, `create function public.fail_reason() returns trigger language plpgsql as $$ begin raise exception '%', new.words; end $$; create trigger fail before insert on sale.sale_reason for each row execute function public.fail_reason()`); err != nil {
		t.Fatal(err)
	}
	why := `{"reasons":[{"event":"00000000-0000-4000-8000-000000000021","gates":[6],"code":null,"text":"` + madeUp[0] + `"}],`
	sends("BIL-01/S270 a reason that cannot be kept is in no log, and the device keeps the bill", token, "7", strings.Replace(bill, "{", why, 1), 500, `"requestId"`)

	paper := func(more string) string {
		return strings.TrimSuffix(bill, "}") + `,"prescription":{"lines":[1],"patientName":"` + madeUp[1] + `","patientYears":null,"patientMonths":null,"patientAddress":"` + madeUp[2] + more + `","prescriberName":null,"prescriberProfession":null,"prescriberPlace":null,"prescriptionNo":null}}`
	}
	sends("POS-07/S57 larger than a bill", token, "a", paper(strings.Repeat("x", 300<<10)), 200, `"recorded"`)
	sends("POS-07/S149 one that can be read", token, "c", strings.Replace(paper(""), `"prescriptionNo":null`, `"prescriptionNo":"`+madeUp[5]+`"`, 1), 200, `"recorded"`)
	if err := dbtest.Exec(t, d.Owner, `create function public.fail_paper() returns trigger language plpgsql as $$ begin raise exception '% %', new.patient_name, new.patient_address; end $$; create trigger fail before insert on sale.sale_prescription for each row execute function public.fail_paper()`); err != nil {
		t.Fatal(err)
	}
	sends("POS-07/S59 one that cannot be kept is in no log, and the device keeps the bill", token, "7", paper(""), 500, `"requestId"`)
	if n := dbtest.Rows(t, d.Owner, "select count(*)::text from sale.sale_sent where event_id::text like '%7'"); n != "0" {
		t.Errorf("POS-07/S59 a part of it is kept: %s", n)
	}

	const events, locked = "/api/device/events", `{"events":["{\"eventId\":\"00000000-0000-4000-8000-000000000001\",\"series\":null,\"seq\":1,\"kind\":\"lock\",\"at\":\"2026-12-28T10:00:00Z\"}"]}`
	asks("OFF-01/S191 on a locked screen", token, events, "application/json", locked, 200, `{"results":["ok"]}`)
	asks("OFF-01/S191 too many", token, events, "application/json", `{"events":[`+strings.Repeat(`"",`, 50)+`""]}`, 422, `ไม่เกิน 50 รายการ`)
	asks("OFF-01/S192 nobody", "", events, "application/json", locked, 401, `"code":"signed_out"`)

	const shifts = "/api/shift-events"
	out := func(seq string) string {
		return `{"events":["{\"eventId\":\"00000000-0000-4000-8000-00000000000` + seq + `\",\"shiftId\":\"00000000-0000-4000-8000-000000000009\",\"series\":null,\"seq\":` + seq + `,\"kind\":\"cash_out\",\"at\":\"2026-12-28T10:00:00Z\",\"staffId\":1,\"amountSatang\":987654321,\"reason\":\"` + madeUp[0] + `\"}"]}`
	}
	asks("PAY-03/S12 on a locked screen", token, shifts, "application/json", out("1"), 200, `{"results":["ok"]}`)
	asks("PAY-03/S12 too many", token, shifts, "application/json", `{"events":[`+strings.Repeat(`"",`, 50)+`""]}`, 422, `ไม่เกิน 50 รายการ`)
	asks("PAY-03/S12 nobody", "", shifts, "application/json", out("1"), 401, `"code":"signed_out"`)
	if err := dbtest.Exec(t, d.Owner, "create function public.fail_shift() returns trigger language plpgsql as $$ begin raise exception '% %', new.reason, new.amount; end $$; create trigger fail before insert on sale.shift_event for each row execute function public.fail_shift()"); err != nil {
		t.Fatal(err)
	}
	asks("PAY-03/S12 one that fails", token, shifts, "application/json", out("2"), 200, `{"results":["not_kept"]}`)

	const prints = "/api/label-prints"
	printed := func(id, bill, name, more string) string {
		text, _ := json.Marshal(`{"printId":"00000000-0000-4000-8000-00000000050` + id + `","billEventId":"00000000-0000-4000-8000-00000000000` + bill + `","at":"2026-12-28T10:00:00Z","isBeforeSale":true,"staffId":1,"epoch":null,"setAt":null,` + more +
			`"shopName":null,"shopAddress":null,"shopPhone":null,"day":null,"pharmacist":null,"person":{"name":"` + name + `","years":null,"months":null},"labels":[{"line":null,"copies":1,"isReprint":false,"drug":"` + madeUp[2] + `","generic":null,"strength":null,` +
			`"quantity":null,"usedFor":null,"dose":"` + madeUp[3] + `","frequency":null,"meal":null,"warning":null,"edited":["dose"],"code":null,"release":null,"isChecked":null}]}`) // of a text, which cannot fail
		return `{"clock":null,"prints":[` + string(text) + `]}`
	}
	known := func(id, bill, name string) string { return printed(id, bill, name, "") }
	asks("LBL-04/S13 on a locked screen", token, prints, "application/json", known("1", "1", madeUp[1]), 200, `{"results":["ok"]}`)
	asks("LBL-04/S13 the shop is not in what came", token, prints, "application/json", printed("2", "1", madeUp[1], `"shopId":2,`), 200, `{"results":["refused"]}`)
	asks("LBL-04/S4", token, prints, "application/json", known("2", "9", madeUp[1]), 200, `{"results":["no_bill"]}`)
	asks("LBL-04/S3", token, prints, "application/json", known("1", "1", madeUp[4]), 200, `{"results":["other"]}`)
	asks("LBL-04/S6 too many", token, prints, "application/json", `{"prints":[`+strings.Repeat(`"",`, 8)+`""]}`, 422, `ไม่เกิน 8 รายการ`)
	asks("LBL-04/S13 nobody", "", prints, "application/json", known("2", "1", madeUp[1]), 401, `"code":"signed_out"`)
	if err := dbtest.Exec(t, d.Owner, "create function public.fail_label() returns trigger language plpgsql as $$ begin raise exception '% %', new.drug, new.dose; end $$; create trigger fail before insert on sale.label_printed for each row execute function public.fail_label()"); err != nil {
		t.Fatal(err)
	}
	asks("LBL-04/S12 one that fails", token, prints, "application/json", known("3", "1", madeUp[1]), 200, `{"results":["failed"]}`)
	if got := dbtest.Rows(t, d.Owner, "select concat_ws(' ', shop_id, device_id) from sale.label_print"); got != "1 1" {
		t.Errorf("LBL-04/S13 the print is of %q", got)
	}

	const returns = "/api/offline-returns"
	given := func(id string) string {
		text, _ := json.Marshal(`{"eventId":"00000000-0000-4000-8000-00000000060` + id + `","billEventId":"00000000-0000-4000-8000-000000000001","at":null,"staffId":1,"reason":"` + madeUp[1] + `","amountSatang":987654321,"isVoid":false,"lines":[{"line":1,"lotId":null,"qty":1,"condition":"unchecked"}],"payments":[]}`) // of a text, which cannot fail
		return `{"returns":[` + string(text) + `]}`
	}
	asks("BIL-03/S68 on a locked screen", token, returns, "application/json", given("1"), 200, `{"results":["ok"]}`)
	asks("BIL-03/S82 too many", token, returns, "application/json", `{"returns":[`+strings.Repeat(`"",`, 8)+`""]}`, 422, `ไม่เกิน 8 รายการ`)
	asks("BIL-03/S84 nobody", "", returns, "application/json", given("2"), 401, `"code":"signed_out"`)
	if err := dbtest.Exec(t, d.Owner, "create function public.fail_return() returns trigger language plpgsql as $$ begin raise exception '% %', new.reason, new.amount; end $$; create trigger fail before insert on sale.sale_return for each row execute function public.fail_return()"); err != nil {
		t.Fatal(err)
	}
	asks("BIL-03/S82 one that fails", token, returns, "application/json", given("2"), 200, `{"results":["kept"]}`)
	if got := dbtest.Rows(t, d.Owner, "select concat_ws(' ', shop_id, device_id) from sale.sale_return"); got != "1 1" {
		t.Errorf("BIL-03/S68 the return is of %q", got)
	}

	const series, ask = "/api/bill-series", `{"store":"00000000-0000-4000-8000-000000000001","held":null}`
	asks("OFF-01/S101 locked", token, series, "application/json", ask, 401, `"code":"locked"`)
	if err := dbtest.Exec(t, d.Owner, "insert into org.staff_unlock (shop_id, device_id, session_id, staff_id) values (1, 1, 1, 1); insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'sell', false)"); err != nil {
		t.Fatal(err)
	}
	asks("OFF-01/S101 who may not sell", token, series, "application/json", ask, 403, `"code":"forbidden"`)
	if err := dbtest.Exec(t, d.Owner, "delete from org.staff_permission"); err != nil {
		t.Fatal(err)
	}
	asks("OFF-01/S100", token, series, "application/json", ask, 200, `{"deviceId":1,"isLast":true,"series":"A","shopId":1}`)
	asks("OFF-01/S105", token, strings.Replace(bills, "?", "?series=A&", 1)+"8", "application/vnd.pharmaflow.bill+json", bill, 200, `"recorded"`)
	if got := dbtest.Rows(t, d.Owner, "select series from sale.sale_sent where event_id::text like '%8'"); got != "A" {
		t.Errorf("OFF-01/S105 it is kept with series %q", got)
	}
	for _, one := range []struct {
		sql, want string
		status    int
	}{{"select 1", `"bills":[]`, 200}, {"alter table sale.sale_payment rename to gone", "", 500}, {"alter table sale.gone rename to sale_payment", `"bills":[]`, 200}} {
		if err := dbtest.Exec(t, d.Owner, one.sql); err != nil {
			t.Fatal(err)
		}
		asks("BIL-01/S135 what is searched is in no log", token, "/api/bills?no="+url.QueryEscape(madeUp[0]), "", "", one.status, one.want)
		asks("BIL-01/S149 what is searched is in no log", token, "/api/bills?product="+url.QueryEscape(madeUp[0]), "", "", one.status, one.want)
		asks("BIL-01/S149 what is searched is in no log", token, "/api/bills?barcode="+url.QueryEscape(madeUp[0]), "", "", 200, `"bills":[]`)
		if one.status == 200 {
			asks("LBL-04/S18 for whom a label was is in no log", token, "/api/bills/1/labels", "", "", 200, `"name":"`+madeUp[1]+`"`)
		}
	}
	if err := dbtest.Exec(t, d.Owner, "create function public.fail_trace() returns trigger language plpgsql as $$ begin raise exception '%', (select string_agg(name, '') from sale.label_print_person); end $$; create trigger fail before insert on platform.audit_log for each row when (new.action = 'label.person_seen') execute function public.fail_trace()"); err != nil {
		t.Fatal(err)
	}
	asks("LBL-04/S18 also when nobody can write down who looked", token, "/api/bills/1/labels", "", "", 500, `"requestId"`)
	if err := dbtest.Exec(t, d.Owner, "create function public.fail_seen() returns trigger language plpgsql as $$ begin raise exception '%', (select string_agg(concat(patient_name, patient_address, prescription_no), '') from sale.sale_prescription); end $$; create trigger fail_seen before insert on platform.audit_log for each row when (new.action = 'bill.paper_seen') execute function public.fail_seen()"); err != nil {
		t.Fatal(err)
	}
	if said := dbtest.Rows(t, d.Owner, "select string_agg(concat(patient_name, patient_address, prescription_no), '') from sale.sale_prescription"); said != madeUp[1]+madeUp[2]+madeUp[5] {
		t.Fatalf("POS-07/S149 the database would say %q", said)
	}
	paperOf := "/api/bills/" + dbtest.Rows(t, d.Owner, "select id::text from sale.sale where event_id::text like '%c'") + "/prescription"
	asks("POS-07/S149 whose prescription it is is in no log", token, paperOf, "", "", 500, `"requestId"`)
	if err := dbtest.Exec(t, d.Owner, "update org.staff set license_no = 'สมมติ 1' where id = 1; insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'view-health', true), (1, 1, 'edit-drug-register', true); create trigger fail before insert on sale.sale_prescription_fill for each row execute function public.fail_paper()"); err != nil {
		t.Fatal(err)
	}
	asks("POS-07/S159 nor what somebody filled in", token, paperOf, "application/json", `{"fillsSeen":0,"fields":{"patientName":"`+madeUp[1]+`","patientYears":null,"patientMonths":null,"patientAddress":"`+madeUp[2]+`","prescriberName":null,"prescriberProfession":null,"prescriberPlace":null,"prescriptionNo":null,"hasNoNumber":false}}`, 500, `"requestId"`)
	for event, at := range map[string]string{"0": "2020-01-01T00:00:00Z", "9": "2099-01-01T00:00:00Z"} { // before and after person 1 was added
		asks("BIL-01/S70", token, strings.Replace(bills, "?", "?epoch=another&setAt="+at+"&", 1)+event, "application/vnd.pharmaflow.bill+json", strings.Replace(bill, "{", `{"seller":1,`, 1), 200, `"recorded"`)
	}
	if got := dbtest.Rows(t, d.Owner, "select string_agg(right(event_id::text, 1) || coalesce(seller_id::text, '-'), ' ' order by event_id) from sale.sale where event_id::text ~ '[09]$'"); got != "0- 91" {
		t.Errorf("BIL-01/S70 who sold is %q", got)
	}

	held := "select concat_ws(' ', (select count(*) from sale.sale), (select count(*) from sale.sale_sent), (select count(*) from sale.bill_series), (select count(*) from sale.shift_event), (select count(*) from sale.label_print), (select count(*) from sale.sale_return))"
	before := dbtest.Rows(t, d.Owner, held)
	if err := dbtest.Exec(t, d.Owner, `update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'x' where id = 1; update org.device_session set ended_at = now(), ended_by = 1 where device_id = 1`); err != nil {
		t.Fatal(err)
	}
	sends("BIL-01/S21", token, "6", bill, 401, `"code":"device_revoked"`)
	asks("OFF-01/S101 revoked", token, series, "application/json", ask, 401, `"code":"device_revoked"`)
	asks("OFF-01/S192 revoked", token, events, "application/json", locked, 401, `"code":"device_revoked"`)
	asks("PAY-03/S12 revoked", token, shifts, "application/json", out("3"), 401, `"code":"device_revoked"`)
	asks("LBL-04/S13 revoked", token, prints, "application/json", known("2", "1", madeUp[1]), 401, `"code":"device_revoked"`)
	asks("BIL-03/S84 revoked", token, returns, "application/json", given("3"), 401, `"code":"device_revoked"`)
	asks("BIL-01/S21 as everywhere else", token, "/api/device", "", "", 401, `"code":"signed_out"`)
	if err := dbtest.Exec(t, d.Owner, "update org.device_session set ended_at = now(), ended_by = 1 where device_id = 2"); err != nil {
		t.Fatal(err)
	}
	sends("BIL-01/S21 signed out, and not revoked", strings.Repeat("b", 43), "7", bill, 401, `"code":"signed_out"`)
	asks("OFF-01/S101 signed out", strings.Repeat("b", 43), series, "application/json", ask, 401, `"code":"signed_out"`)
	if after := dbtest.Rows(t, d.Owner, held); after != before {
		t.Errorf("BIL-01/S21 %s, before it was %s", after, before)
	}
	log := text()
	has(t, log, "a bill could not be recorded")
	has(t, log, "an event of a shift could not be kept")
	has(t, log, "a print of labels could not be kept")
	has(t, log, "a return of a device could not be recorded")
	if strings.Contains(log, "987654321") {
		t.Error("PAY-03/S12 BIL-03/S85 the log has an amount")
	}
	private(t, log)
}
