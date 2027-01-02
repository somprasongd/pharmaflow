package sale

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	// pharmacists lets person 1 on device 1 and person 3 on device 2 fill in what a prescription lacks.
	pharmacists = `update org.staff set license_no = 'สมมติ 1' where id = 1; insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เภสัชสอง', 'สมมติ 3');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 3, 'pharmacist'); update org.staff_unlock set staff_id = 3 where device_id = 2;
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'view-health', true), (1, 1, 'edit-drug-register', true)`
	filledRows = "select concat_ws(' ', sale_id, n, patient_name, patient_years, patient_address, prescriber_name, prescriber_profession, prescriber_place, prescription_no, case when has_no_number then 'no-number' end, 'by', created_by, device_id, shop_id) from sale.sale_prescription_fill order by sale_id, n"
	cameRows   = "select md5(string_agg(p::text, '|' order by p.id)) from sale.sale_prescription p"
)

var fellow = db.Actor{Shop: 1, Staff: 3, Device: 2}

// filling says what becomes of it: kept, or the code of the answer and the fields that are wrong.
func (s shop) filling(t *testing.T, who db.Actor, n int, saw int32, f paperFields) string {
	t.Helper()
	err := s.fillPaper(t.Context(), who, s.idOf(t, n), saw, f)
	p, ok := errors.AsType[*problem.Problem](err)
	if !ok {
		return fmt.Sprint("kept ", err)
	}
	out := p.Code
	for _, one := range p.Fields {
		out += " " + one.Name
	}
	if strings.Contains(body(p), "ผิดแน่") {
		t.Errorf("POS-07/S153 the answer repeats what was typed: %s", body(p))
	}
	return out
}

func TestFillingInAPrescription(t *testing.T) {
	s := setup(t)
	s.run(t, pharmacists)
	p := madeUp(1, 2)
	p.PatientName, p.PatientYears, p.PatientMonths, p.PrescriberName, p.Profession, p.No = nil, nil, new(int32(3)), nil, nil, nil
	s.finds(t, SoldWith{}, 1, p.in(special(1, 4), 1), body(p))
	s.finds(t, SoldWith{}, 2, special(2, 4), "")
	came, reasons := s.rows(t, cameRows), s.rows(t, "select string_agg(c::text, '|' order by c.id) from sale.sale_check c")
	wrong := strings.Repeat("ผิดแน่", 84) // 504 characters
	good := paperFields{PatientName: new("ชื่อเติมสมมติ"), PrescriberName: new("ผู้สั่งเติมสมมติ"), PrescriberProfession: new("dentist"), HasNoNumber: true}
	for _, one := range []struct {
		what string
		who  db.Actor
		n    int
		saw  int32
		f    paperFields
		want string
	}{
		{"POS-07/S152 the address came", till, 1, 0, paperFields{PatientAddress: new("อื่น")}, "prescription_has_it"},
		{"POS-07/S152 the age came in months", till, 1, 0, paperFields{PatientName: new("อื่น"), PatientYears: new(int32(4))}, "prescription_has_it"},
		{"POS-07/S153 too long, and impossible", till, 1, 0, paperFields{PatientName: &wrong, PatientAddress: &wrong, PatientYears: new(int32(151)), PatientMonths: new(int32(12)), PrescriberName: &wrong, PrescriberProfession: &wrong, PrescriberPlace: &wrong, PrescriptionNo: &wrong}, "invalid fields.patientName fields.patientAddress fields.prescriberName fields.prescriberPlace fields.prescriptionNo fields.patientYears fields.patientMonths fields.prescriberProfession"},
		{"POS-07/S154 no number, and a number", till, 1, 0, paperFields{PrescriptionNo: new("1"), HasNoNumber: true}, "invalid fields.hasNoNumber"},
		{"POS-07/S156 nothing", till, 1, 0, paperFields{PatientName: new(" - ")}, "kept <nil>"},
		{"POS-07/S150 no prescription", till, 2, 0, good, "not_found"},
		{"POS-07/S155 fewer fills than none", till, 1, -1, paperFields{}, "prescription_filled"},
		{"POS-07/S155 a fill that is not there", till, 1, 1, good, "prescription_filled"},
		{"POS-07/S150", till, 1, 0, good, "kept <nil>"},
		{"POS-07/S155 the same request again", till, 1, 0, good, "kept <nil>"},
		{"POS-07/S155 the same of somebody else", fellow, 1, 0, good, "prescription_filled"},
		{"POS-07/S156 as it was", fellow, 1, 1, good, "kept <nil>"},
		{"POS-07/S156 put right", fellow, 1, 1, paperFields{PatientName: new("ชื่อแก้สมมติ")}, "kept <nil>"},
		{"POS-07/S155 from a page that was open before", till, 1, 1, paperFields{PatientName: new("อื่น")}, "prescription_filled"},
	} {
		if got := s.filling(t, one.who, one.n, one.saw, one.f); got != one.want {
			t.Errorf("%s: %s, want %s", one.what, got, one.want)
		}
		if one.what == "POS-07/S150" {
			_, short := s.sees(t, "POS-07/S154", 1)
			equal(t, "POS-07/S154 no number is an answer", short, "came")
		}
	}
	equal(t, "POS-07/S150 POS-07/S156 who and where", s.rows(t, filledRows), "1 1 ชื่อเติมสมมติ ผู้สั่งเติมสมมติ dentist no-number by 1 1 1, 1 2 ชื่อแก้สมมติ by 3 2 1")
	equal(t, "POS-07/S150 what came", s.rows(t, cameRows), came)
	equal(t, "POS-07/S151 the reasons", s.rows(t, "select string_agg(c::text, '|' order by c.id) from sale.sale_check c"), reasons)
	equal(t, "POS-07/S150 the trace", s.rows(t, strings.Replace(papersSeen, "paper_seen", "paper_filled", 1)), "1 1 1 sale.sale 1 event, 1 3 2 sale.sale 1 event")
	out, short := s.sees(t, "POS-07/S156", 1)
	equal(t, "POS-07/S154 POS-07/S156 cleared, so not known again", short, "came prescriberName prescriberProfession prescriptionNo")
	if *out.Fields.PatientName != "ชื่อแก้สมมติ" || *out.Fields.PatientMonths != 3 || out.Sold.PatientName != nil || len(out.Fills) != 2 ||
		*out.Fills[0].Fields.PatientName != "ชื่อเติมสมมติ" || !out.Fills[0].Fields.HasNoNumber || *out.Fills[1].StaffName != "สมมติ เภสัชสอง" || out.Fills[1].DeviceName != "หลังร้าน" || out.Fills[1].At.IsZero() {
		t.Errorf("POS-07/S156 %s", body(out))
	}
	for _, change := range []string{"update sale.sale_prescription_fill set patient_name = null", "delete from sale.sale_prescription_fill"} {
		if err := dbtest.Exec(t, s.pool, change); err == nil {
			t.Errorf("POS-07/S156 the database allows %s", change)
		}
	}
	if Sentences[paperFilled] == "" {
		t.Error("POS-07/S150 no words for the trace")
	}
}

func TestFillingInOneThatIsNotOfTheBill(t *testing.T) {
	s := setup(t)
	s.run(t, pharmacists)
	right, other := madeUp(1, 2), madeUp(1, 2)
	s.finds(t, SoldWith{}, 1, right.in(special(1, 4), 1), body(right))
	equal(t, "POS-07/S152 it has no number, and one came", s.filling(t, till, 1, 0, paperFields{HasNoNumber: true}), "prescription_has_it")

	other.PatientName, other.PatientAddress, other.No = new("คนอื่นสมมติ"), new("ที่อยู่คนอื่นสมมติ"), new("เลขคนอื่นสมมติ")
	s.finds(t, SoldWith{}, 2, right.in(special(2, 4), 2), body(other))
	typed := paperFields{PatientName: new("ชื่อเติมสมมติ")}
	equal(t, "POS-07/S150 another one came", s.filling(t, till, 2, 0, typed), "kept <nil>")
	out, short := s.sees(t, "POS-07/S150", 2)
	equal(t, "POS-07/S150 only what was filled in", short+body(out.Fields), "other"+strings.Replace(allMissing, " patientName", "", 1)+body(typed))
	if all := body(out) + body(s.details(t, manager, s.idOf(t, 2))); strings.Contains(all, "คนอื่นสมมติ") {
		t.Errorf("POS-07/S145 it tells what is of somebody else: %s", all)
	}

	// What the server asks before it reads the request is not asked here, so this is a right that was taken away after that.
	s.run(t, "update org.staff_permission set allowed = false where staff_id = 1 and permission = 'edit-drug-register'")
	equal(t, "POS-07/S150 the right was taken away", s.filling(t, till, 2, 1, paperFields{PatientName: new("อื่น")}), "forbidden")
	equal(t, "POS-07/S150 what is kept", s.rows(t, filledRows), fmt.Sprintf("%d 1 ชื่อเติมสมมติ by 1 1 1", s.idOf(t, 2)))
}

func TestAPrescriptionComesAfterItWasFilledIn(t *testing.T) {
	s := setup(t)
	s.run(t, pharmacists)
	p := madeUp(1, 2)
	p.PatientAddress = nil
	s.finds(t, SoldWith{}, 1, p.in(special(1, 4), 1), "")
	typed := paperFields{PatientName: new("พิมพ์ผิดสมมติ"), PatientAddress: new("ที่อยู่เติมสมมติ"), PatientYears: new(int32(5)), HasNoNumber: true}
	equal(t, "POS-07/S157", s.filling(t, till, 1, 0, typed), "kept <nil>")
	_, short := s.sees(t, "POS-07/S157", 1)
	equal(t, "POS-07/S157 from the paper", short, "not_arrived prescriberName prescriberProfession prescriberPlace")
	s.send(t, 1, event(1), "1", beside(body(p.in(special(1, 4), 1)), `"prescription":`+body(p)))
	out, short := s.sees(t, "POS-07/S157", 1)
	want := p.fields()
	want.PatientAddress = typed.PatientAddress
	equal(t, "POS-07/S157 it came", short+body(out.Fields)+body(out.Fills[0].Fields), "came"+body(want)+body(typed))
}

// Each of them may be the first: one is kept, and the other hears of it.
func TestTwoFillInAPrescriptionAtOnce(t *testing.T) {
	s := setup(t)
	s.run(t, pharmacists)
	p := madeUp(1, 2)
	p.PatientName = nil
	for n := 1; n <= 15; n++ {
		s.finds(t, SoldWith{}, n, p.in(special(n, 4), n), body(p))
		bill, answers := s.idOf(t, n), make(chan error, 2)
		for _, who := range []db.Actor{till, fellow} {
			go func() {
				answers <- s.fillPaper(t.Context(), who, bill, 0, paperFields{PatientName: new(fmt.Sprint("คนที่ ", who.Staff))})
			}()
		}
		one, other := <-answers, <-answers
		if one != nil {
			one, other = other, one
		}
		if one != nil || !errors.Is(other, errFilled) {
			t.Errorf("POS-07/S155 round %d: %v, %v", n, one, other)
		}
		equal(t, "POS-07/S155 one is kept", s.rows(t, fmt.Sprintf("select concat(count(*), ' ', bool_and(patient_name = 'คนที่ ' || created_by), ' ', (select count(*) from platform.audit_log where action = 'bill.paper_filled' and entity_id = '%[1]d')) from sale.sale_prescription_fill where sale_id = %[1]d", bill)), "1 t 1")
	}
}
