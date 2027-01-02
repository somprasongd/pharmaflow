package sale

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

const papersSeen = "select concat_ws(' ', shop_id, staff_id, device_id, entity, entity_id, change, before::text, after::text) from platform.audit_log where action = 'bill.paper_seen' order by id"

// sees is what the owner gets of the prescription of the bill with this event, which has to fit what the details of the bill say of it: the state, and what is missing.
func (s shop) sees(t *testing.T, scenario string, n int) (out saleapi.BillPrescription, short string) {
	t.Helper()
	bill := s.idOf(t, n)
	out, err := s.seePaper(t.Context(), till, bill)
	short = string(out.State)
	for _, one := range out.Missing {
		short += " " + string(one)
	}
	glance := s.details(t, manager, bill).Prescription
	if errors.Is(err, errNoPaper) {
		if short = "none"; glance != nil {
			t.Errorf("%s the details say %s", scenario, body(glance))
		}
		return out, short
	}
	if err != nil || glance == nil || glance.State != out.State || glance.Missing != int64(len(out.Missing)) {
		t.Errorf("%s the details say %s, and the prescription %s, %v", scenario, body(glance), body(out), err)
	}
	if out.State != saleapi.PrescriptionCame && (body(out.Sold) != body(paperFields{}) || len(out.Fills) == 0 && body(out.Fields) != body(paperFields{})) {
		t.Errorf("POS-07/S145 %s it tells what may be of somebody else: %s", scenario, body(out))
	}
	return out, short
}

const allMissing = " patientName patientAge patientAddress prescriberName prescriberProfession prescriberPlace prescriptionNo"

func TestWhatThePrescriptionOfABillLacks(t *testing.T) {
	s := setup(t)
	n := 0
	for _, one := range []struct {
		what, want string
		change     func(*prescription)
	}{
		{"POS-07/S140 all of it", "came", func(*prescription) {}},
		{"POS-07/S143 no name", "came patientName", func(p *prescription) { p.PatientName = nil }},
		{"POS-07/S143 no age", "came patientAge", func(p *prescription) { p.PatientYears = nil }},
		{"POS-07/S143 only months", "came", func(p *prescription) { p.PatientYears, p.PatientMonths = nil, new(int32(0)) }},
		{"POS-07/S143 no address", "came patientAddress", func(p *prescription) { p.PatientAddress = nil }},
		{"POS-07/S143 nobody who prescribed", "came prescriberName", func(p *prescription) { p.PrescriberName = nil }},
		{"POS-07/S143 no profession, so it is none and not whole", "came prescriberProfession", func(p *prescription) { p.Profession = nil }},
		{"POS-07/S143 no place", "came prescriberPlace", func(p *prescription) { p.Place = nil }},
		{"POS-07/S143 no number", "came prescriptionNo", func(p *prescription) { p.No = nil }},
		{"POS-07/S143 nothing", "came" + allMissing, func(p *prescription) { *p = prescription{Lines: p.Lines, Salt: p.Salt} }},
	} {
		n++
		p := madeUp(2, 1)
		one.change(p)
		s.finds(t, SoldWith{}, n, p.in(special(n, 4), n), body(p))
		out, short := s.sees(t, one.what, n)
		equal(t, one.what, short, one.want)
		want := saleapi.PrescriptionFields{PatientName: p.PatientName, PatientYears: p.PatientYears, PatientMonths: p.PatientMonths, PatientAddress: p.PatientAddress, PrescriberName: p.PrescriberName, PrescriberProfession: p.Profession, PrescriberPlace: p.Place, PrescriptionNo: p.No}
		equal(t, one.what+": the fields", body(out.Fields), body(want))
		slices.Sort(out.Lines)
		equal(t, one.what+": the lines", fmt.Sprint(out.Lines, out.IsVoid), "[1 2] false")
	}
	s.tellsNobody(t, "POS-07/S149")
}

func TestWhichPrescriptionIsOfTheBill(t *testing.T) {
	s := setup(t)
	right, other, fewer := madeUp(1, 2), madeUp(1, 2), madeUp(1)
	other.PatientName = new("คนอื่นสมมติ")
	unreadable := `{"patientName":"` + ofPatient + `"}`
	alone := func(device int64, n int, paper string) {
		t.Helper()
		equal(t, "a prescription without a bill", s.send(t, device, event(n), fmt.Sprint(n), `{"prescription":`+paper+`}`), keptAnswer)
	}
	for i, one := range []struct {
		what, want string
		said       *prescription // what the bill says that it has
		came       string
	}{
		{"POS-07/S142 none", "none", nil, ""},
		{"POS-07/S146 it did not come", "not_arrived" + allMissing, right, ""},
		{"POS-07/S145 another one", "other" + allMissing, right, body(other)},
		{"POS-07/S145 for other lines", "other" + allMissing, right, body(fewer)},
		{"POS-07/S145 nobody can read it", "other" + allMissing, right, unreadable},
		{"POS-07/S145 the bill does not say so", "other" + allMissing, nil, body(right)},
	} {
		n := i + 1
		b := special(n, 4)
		if one.said != nil {
			b = one.said.in(b, n)
		}
		s.finds(t, SoldWith{}, n, b, one.came)
		_, short := s.sees(t, one.what, n)
		equal(t, one.what, short, one.want)
		seen := map[bool]string{true: "0", false: "1"}[short == "none"]
		equal(t, one.what+": in the trace", s.rows(t, fmt.Sprintf("select count(*)::text from platform.audit_log where action = 'bill.paper_seen' and entity_id = '%d'", s.idOf(t, n))), seen)
	}
	s.finds(t, SoldWith{}, 11, right.in(special(11, 4), 12), body(right))
	_, short := s.sees(t, "POS-07/S145", 11)
	equal(t, "POS-07/S145 the seal of another bill", short, "other"+allMissing)
	s.send(t, 1, event(12), "12", beside(body(special(12, 4)), `"prescribed":{"lines":[1]}`))
	_, short = s.sees(t, "POS-07/S145", 12)
	equal(t, "POS-07/S145 nobody can read what the bill says", short, "other"+allMissing)

	reasons := s.rows(t, fmt.Sprintf(ofPaperOnly, event(2)))
	s.send(t, 1, event(2), "2", beside(body(right.in(special(2, 4), 2)), `"prescription":`+body(right)))
	out, short := s.sees(t, "POS-07/S146", 2)
	equal(t, "POS-07/S146 it came later", short+*out.Fields.PatientName, "came"+ofPatient)
	equal(t, "POS-07/S146 the reasons stay", s.rows(t, fmt.Sprintf(ofPaperOnly, event(2))), reasons)

	for i, order := range [][]int{{0, 1, 2}, {2, 1, 0}, {1, 2, 0}} { // the right one last, first and between, each from another device than the bill
		n := 21 + i
		for _, which := range order {
			alone(2, n, []string{unreadable, body(other), body(right)}[which])
		}
		s.finds(t, SoldWith{}, n, right.in(special(n, 4), n), "")
		out, short := s.sees(t, "POS-07/S144", n)
		if short != "came" || *out.Fields.PatientName != ofPatient {
			t.Errorf("POS-07/S144 in the order %v: %s", order, body(out))
		}
	}
}

func TestWhoSawAPrescription(t *testing.T) {
	s := setup(t)
	p := madeUp(1, 2)
	s.finds(t, SoldWith{}, 1, p.in(special(1, 4), 1), body(p))
	s.finds(t, SoldWith{}, 2, special(2, 4), "")
	for _, one := range []struct {
		what, now string // what somebody changed after the request was let in
		bill      int64
		want      error
	}{
		{"POS-07/S142 none", "", 2, errNoPaper},
		{"POS-07/S148 no such bill", "", 99, errNoBill},
		{"POS-07/S141 POS-07/S148 who sees only their own by now", "update org.staff set sales_scope = 'own' where id = 1", 1, errNoBill},
		{"POS-07/S141 who may open no bill by now", "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'sell', false), (1, 1, 'view-sales-report', false)", 1, org.ErrForbidden},
	} {
		s.run(t, one.now)
		if out, err := s.seePaper(t.Context(), till, one.bill); !errors.Is(err, one.want) || body(out) != body(saleapi.BillPrescription{}) {
			t.Errorf("%s: %s, %v", one.what, body(out), err)
		}
	}
	s.run(t, "update org.staff set sales_scope = 'all' where id = 1; delete from org.staff_permission where staff_id = 1")
	equal(t, "POS-07/S142 POS-07/S148 nobody saw one", s.rows(t, papersSeen), "")
	for range 2 {
		s.sees(t, "POS-07/S140", 1)
	}
	equal(t, "POS-07/S140 each time", s.rows(t, papersSeen), "1 1 1 sale.sale 1 event, 1 1 1 sale.sale 1 event")
	if Sentences[paperSeen] == "" {
		t.Error("POS-07/S140 no words for the trace")
	}

	returned := func(n int, isVoid bool) {
		s.run(t, fmt.Sprintf(`insert into sale.sale_return (shop_id, legal_entity_id, device_id, created_by, sale_id, n, return_no, event_id, content_hash, reason, amount, is_void)
			select shop_id, legal_entity_id, 1, 1, id, %[1]d, 'made-up-%[1]d', gen_random_uuid(), sha256('x'), 'made up', 0, %[2]t from sale.sale where id = 1`, n, isVoid))
	}
	for n, isVoid := range []bool{false, true} {
		returned(n+1, isVoid)
		if out, short := s.sees(t, "POS-07/S147", 1); short != "came" || out.IsVoid != isVoid {
			t.Errorf("POS-07/S147 void %t: %s", isVoid, body(out))
		}
	}

	s.run(t, "create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on platform.audit_log for each row execute function public.fail()")
	if out, err := s.seePaper(t.Context(), till, 1); err == nil || strings.Contains(body(out)+err.Error(), ofPatient) || db.NoRow(err) {
		t.Errorf("POS-07/S140 a prescription without a trace: %s, %v", body(out), err)
	}
}
