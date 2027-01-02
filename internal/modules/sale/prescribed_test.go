package sale

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
)

// Everybody here is made up, and so are the numbers and the salts.
const ofPaperOnly = `select coalesce(string_agg(concat(coalesce(l.position, 0), ':', c.why), ' ' order by coalesce(l.position, 0), c.why), '') from sale.sale_check c join sale.sale s on s.id = c.sale_id left join sale.sale_line l on l.id = c.line_id
	where s.event_id = '%s' and (c.why like '%%prescription%%' or c.why like 'approv%%' or c.why in ('drug_rules_unchecked', 'needs_pharmacist', 'check_failed'))`

var saltA, saltB = strings.Repeat("0a", 32), strings.Repeat("0b", 32)

func madeUp(lines ...int32) *prescription {
	return &prescription{lines, new(ofPatient), new(int32(40)), nil, new(atHome), new(ofPrescriber), new("physician"), new(atWork), new(paperNo), &saltA, false, nil, nil}
}

// in is b with what it says of p as its prescription.
func (p *prescription) in(b Bill, n int) Bill {
	b.Prescribed = &Prescribed{p.Lines, readPrescription([]byte(body(p))).seal(idOf(event(n)))}
	return b
}

// special is a bill of two lines of a specially controlled drug and one of soap, by a pharmacist who needed nobody, and the terminal looked at all that it can.
func special(n int, seller int64) Bill {
	return with(bill(n, box(), pieces(1, 1), soaps(1, 1000)), func(b *Bill) {
		b.SoldAt, b.Seller, b.Approvals = june, &seller, []Approval{}
		looked(claimable...)(b)
	})
}

func (s shop) finds(t *testing.T, with SoldWith, n int, b Bill, paper string) string {
	t.Helper()
	sent := body(b)
	if paper != "" {
		sent = beside(sent, `"prescription":`+paper)
	}
	if got := s.sendWith(t, with, 1, event(n), "A", fmt.Sprint(n), sent); !strings.HasPrefix(got, `{"result":"recorded"`) {
		return got
	}
	return s.rows(t, fmt.Sprintf(ofPaperOnly, event(n)))
}

const ofSpecial = lawful + "; update catalog.product set legal_class = 'special' where id = 1;"

func TestTheSealOfAPrescription(t *testing.T) {
	var file struct {
		Cases []struct {
			Name, Event, Seal string
			Prescription      json.RawMessage
		}
	}
	var example struct {
		BillEvent                string
		Prescribed, Prescription json.RawMessage
	}
	text, err := os.ReadFile("../../../test/cases/prescription-seal.json")
	sent, wrong := os.ReadFile("../../../test/cases/sent-bill.json")
	if err := errors.Join(err, wrong, json.Unmarshal(text, &file), json.Unmarshal(sent, &example)); err != nil || len(file.Cases) < 4 {
		t.Fatal(err, len(file.Cases))
	}
	for _, one := range file.Cases {
		equal(t, "POS-07/S71 "+one.Name, readPrescription(one.Prescription).seal(idOf(one.Event)), one.Seal)
	}
	equal(t, "POS-07/S71 the example", readPrescription(example.Prescription).seal(idOf(example.BillEvent)), readPrescribed([]json.RawMessage{example.Prescribed}).Seal)

	equal(t, "POS-07/S71 the lines are not in it", madeUp(2).seal(idOf(event(1))), madeUp(1, 2).seal(idOf(event(1))))
	seals := map[string]string{"": "nothing"}
	for what, change := range map[string]func(*prescription){
		"as it is": func(*prescription) {}, "name": func(p *prescription) { p.PatientName = nil },
		"no name": func(p *prescription) { p.PatientName = new("") }, "years": func(p *prescription) { p.PatientYears = new(int32(4)) }, "months": func(p *prescription) { p.PatientMonths = new(int32(0)) },
		"years for months": func(p *prescription) { p.PatientYears, p.PatientMonths = nil, p.PatientYears }, "address": func(p *prescription) { p.PatientAddress = new("x") }, "who": func(p *prescription) { p.PrescriberName = nil },
		"profession": func(p *prescription) { p.Profession = new("dentist") }, "place": func(p *prescription) { p.Place = nil }, "number": func(p *prescription) { p.No = nil }, "salt": func(p *prescription) { p.Salt = &saltB },
		"a letter from one to the next": func(p *prescription) {
			p.PrescriberName, p.Profession = new(ofPrescriber+"p"), new("hysician")
		},
	} {
		p := madeUp(1, 2)
		change(p)
		seal := p.seal(idOf(event(1)))
		if was, isThere := seals[seal]; isThere || seal == p.seal(idOf(event(2))) {
			t.Errorf("POS-07/S71 %s has the seal of %s, or of another bill", what, was)
		}
		seals[seal] = what
	}
}

func TestGate5WithAPrescription(t *testing.T) {
	s := setup(t)
	s.run(t, ofSpecial+has("ING-90004"))
	change := func(p *prescription, change func(*prescription)) *prescription { change(p); return p }
	none := func(p *prescription) *prescription {
		return change(p, func(p *prescription) {
			p.PatientName, p.PatientYears, p.PatientAddress, p.Place, p.No = nil, nil, nil, nil, nil
		})
	}
	const rules, neither, both = "1:drug_rules_unchecked 2:drug_rules_unchecked", "1:drug_rules_unchecked 1:no_prescription 2:drug_rules_unchecked 2:no_prescription", "0:prescription_other 1:drug_rules_unchecked 2:drug_rules_unchecked"
	n := 0
	for _, one := range []struct {
		what string
		said *prescription // what the bill says that it has
		came string        // empty: that one. -: none
		is   func(*Bill)
		want string
	}{
		{"POS-07/S60 both, in another order", madeUp(2, 1), "", nil, ""},
		{"POS-07/S60 POS-07/S61 the bill does not say what the terminal looked at", madeUp(1, 2), "", func(b *Bill) { b.Checked = nil }, rules},
		{"POS-07/S60 nothing but who prescribed", none(madeUp(1, 2)), "", nil, ""},
		{"POS-07/S60 a veterinarian", change(madeUp(1, 2), func(p *prescription) { p.Profession = new("veterinarian") }), "", nil, ""},
		{"POS-07/S61 none", nil, "-", nil, neither},
		{"POS-07/S61 for the first line only", madeUp(1), "", nil, "2:drug_rules_unchecked 2:no_prescription"},
		{"POS-07/S61 for the soap only", madeUp(3), "", nil, neither},
		{"POS-07/S61 nobody prescribed", change(madeUp(1, 2), func(p *prescription) { p.PrescriberName = nil }), "", nil, neither},
		{"POS-07/S61 a blank name", change(madeUp(1, 2), func(p *prescription) { p.PrescriberName = new(" ") }), "", nil, neither},
		{"POS-07/S61 no profession", change(madeUp(1, 2), func(p *prescription) { p.Profession = nil }), "", nil, neither},
		{"POS-07/S62 it did not come", madeUp(1, 2), "-", nil, "0:prescription_missing " + rules},
		{"POS-07/S62 it is null", madeUp(1, 2), "null", nil, "0:prescription_missing " + rules},
		{"POS-07/S62 POS-07/S61 and is for one line", madeUp(2), "-", nil, "0:prescription_missing 1:drug_rules_unchecked 1:no_prescription 2:drug_rules_unchecked"},
		{"POS-07/S62 of soap alone", madeUp(1), "-", func(b *Bill) { b.Lines, b.Checked.Lines = b.Lines[2:], b.Checked.Lines[2:] }, "0:prescription_missing"},
		{"POS-07/S63 another number", madeUp(1, 2), body(change(madeUp(1, 2), func(p *prescription) { p.No = new("RX2") })), nil, both},
		{"POS-07/S63 another salt", madeUp(1, 2), body(change(madeUp(1, 2), func(p *prescription) { p.Salt = &saltB })), nil, both},
		{"POS-07/S63 no salt", madeUp(1, 2), body(change(madeUp(1, 2), func(p *prescription) { p.Salt = nil })), nil, both},
		{"POS-07/S63 what is no salt", madeUp(1, 2), body(change(madeUp(1, 2), func(p *prescription) { p.Salt = new(ofPatient) })), nil, both},
		{"POS-07/S63 nobody can read it", madeUp(1, 2), `"x"`, nil, both},
		{"POS-07/S63 of another bill", madeUp(1, 2), "", func(b *Bill) { b.Prescribed.Seal = madeUp(1, 2).seal(idOf(event(1))) }, both},
		{"POS-07/S63 for other lines than the bill says", madeUp(1, 2), "", func(b *Bill) { b.Prescribed.Lines = []int32{1} }, "0:prescription_other 1:drug_rules_unchecked 2:drug_rules_unchecked 2:no_prescription"},
		{"POS-07/S63 the bill says nothing of it", madeUp(1, 2), "", func(b *Bill) { b.Prescribed = nil }, "0:prescription_other " + neither},
		{"POS-07/S63 nobody can read what the bill says", madeUp(1, 2), "", func(b *Bill) { b.Prescribed.Lines = []int32{1, 1} }, "0:prescription_other " + neither},
		{"POS-07/S64 a line that is not there", madeUp(1, 2, 4), "", nil, both},
		{"POS-07/S64 the soap too", madeUp(1, 2, 3), "", nil, ""},
		{"POS-07/S65 nobody knows when it was sold", madeUp(1, 2), "-", func(b *Bill) { b.SoldAt = "x" }, "0:prescription_missing"},
	} {
		n++
		b, came := special(n, 4), one.came
		if one.said != nil {
			b = one.said.in(b, n)
			if came == "" {
				came = body(one.said)
			}
		}
		if one.is != nil {
			one.is(&b)
		}
		equal(t, one.what, s.finds(t, SoldWith{}, n, b, strings.Trim(came, "-")), one.want)
	}
	before := SoldWith{Epoch: "made up", SetAt: time.Now().Add(time.Minute).Format(time.RFC3339)} // so every number still means the same
	equal(t, "POS-07/S65 before a restore, without one", s.finds(t, before, n+1, special(n+1, 4), ""), strings.ReplaceAll(neither, "no_prescription", "prescription_unchecked"))
	equal(t, "POS-07/S65 and with one that did not come", s.finds(t, before, n+2, madeUp(1, 2).in(special(n+2, 4), n+2), ""), "0:prescription_missing "+rules)
	equal(t, "POS-07/S65 and with one", s.finds(t, before, n+3, madeUp(1, 2).in(special(n+3, 4), n+3), body(madeUp(1, 2))), "")
	s.run(t, "update catalog.product set needs_pharmacist = true where id = 1")
	unsaid := func(n int) Bill { return with(special(n, 4), looked(6, 7, 8, 25, 26)) }
	equal(t, "POS-07/S61 nobody is sure of the class", s.finds(t, SoldWith{}, n+4, unsaid(n+4), ""), strings.ReplaceAll(neither, "no_prescription", "prescription_unchecked"))
	equal(t, "POS-07/S60 and it has one", s.finds(t, SoldWith{}, n+5, madeUp(1, 2).in(unsaid(n+5), n+5), body(madeUp(1, 2))), "")
	equal(t, "POS-07/S91 it has one for the soap alone, and the terminal says that it looked", s.finds(t, SoldWith{}, n+8, madeUp(3).in(special(n+8, 4), n+8), body(madeUp(3))), strings.ReplaceAll(neither, "no_prescription", "prescription_unchecked"))
	equal(t, "POS-07/S91 for the first line alone", s.finds(t, SoldWith{}, n+9, madeUp(1).in(special(n+9, 4), n+9), body(madeUp(1))), "2:drug_rules_unchecked 2:prescription_unchecked")
	equal(t, "POS-07/S91 none at all is as before", s.finds(t, SoldWith{}, n+10, special(n+10, 4), ""), rules)
	bare := madeUp(1, 2)
	bare.Profession = nil
	equal(t, "POS-07/S61 nor of who prescribed, whatever the terminal looked at", s.finds(t, SoldWith{}, n+6, bare.in(special(n+6, 4), n+6), body(bare)), strings.ReplaceAll(neither, "no_prescription", "prescription_unchecked"))
	s.run(t, "update catalog.product set needs_pharmacist = false, legal_class = 'dangerous' where id = 1")
	equal(t, "POS-07/S64 of a dangerous drug", s.finds(t, SoldWith{}, n+7, madeUp(1, 2).in(special(n+7, 4), n+7), body(madeUp(1, 2))), "")
	equal(t, "POS-07/S66 a bill of before says nothing of it", s.rows(t, fmt.Sprintf("select (content->'prescribed' is null)::text from sale.sale where event_id = '%s'", event(5))), "true")
	equal(t, "POS-07/S62 POS-07/S63 every bill is there", s.rows(t, "select count(*)::text from sale.sale"), fmt.Sprint(n+10))
	s.tellsNobody(t, "POS-07/S72")
}

func TestWhoSawThePrescription(t *testing.T) {
	s := setup(t)
	s.run(t, ofSpecial+has("ING-90004"))
	const rules = "1:drug_rules_unchecked 2:drug_rules_unchecked"
	other := func(of *approved) { of.Prescribed = &Prescribed{[]int32{1, 2}, strings.Repeat("c", 64)} }
	heard := map[string]bool{}
	for i, one := range []struct {
		what, result string
		is           func(*approved)
		isWithout    bool // the bill has no prescription
		want         string
	}{
		{"POS-07/S67 as it was sold", "right", nil, false, ""},
		{"POS-07/S68 another one", "right", other, false, "0:approval_other " + rules},
		{"POS-07/S68 none", "right", func(of *approved) { of.Prescribed = nil }, false, "0:approval_other " + rules},
		{"POS-07/S68 and the bill has none", "right", other, true, "0:approval_other 1:drug_rules_unchecked 1:no_prescription 2:drug_rules_unchecked 2:no_prescription"},
		{"POS-07/S61 POS-07/S70 neither has one, and no PIN goes past gate 5", "right", nil, true, "1:drug_rules_unchecked 1:no_prescription 2:drug_rules_unchecked 2:no_prescription"},
		{"POS-07/S70 what is no seal", "right", func(of *approved) { of.Prescribed = &Prescribed{[]int32{1, 2}, ofPatient} }, false, "0:approval_unreadable " + rules},
		{"POS-07/S70 a line that it does not have", "right", func(of *approved) { of.Prescribed = &Prescribed{[]int32{1, 4}, of.Prescribed.Seal} }, false, "0:approval_unreadable " + rules},
		{"POS-07/S69 a wrong PIN", "wrong", nil, false, "0:approval_pin_wrong"},
		{"POS-07/S69 nobody can tell", "unknown", nil, false, "0:approval_pin_unknown"},
		{"POS-07/S69 in a pause", "waiting", nil, false, "0:approval_in_pause"},
		{"POS-07/S69 it did not come", "", nil, false, "0:approval_missing"},
		{"POS-07/S69 who approved may not", "right", func(of *approved) { of.Staff = 1 }, false, "0:approver_no_right"},
	} {
		n, p := i+1, madeUp(1, 2)
		b, came := special(n, 3), ""
		if !one.isWithout {
			b, came = p.in(b, n), body(p)
		}
		of := asSeen(event(n), b, 4, ofControlled)
		if one.is != nil {
			one.is(&of)
		}
		b.Approvals = of.with(n)
		if one.result != "" {
			s.entered(t, n, of.Staff, june, one.result, one.result == "waiting", body(of))
		}
		equal(t, one.what, s.finds(t, SoldWith{}, n, b, came), one.want)
		if (one.is == nil || of.Staff != 4) && !one.isWithout {
			_, count, _ := strings.Cut(s.send(t, 1, event(n), fmt.Sprint(n), body(b)), `"checks":`)
			heard[count] = true
		}
	}
	if len(heard) != 1 {
		t.Errorf("POS-07/S69 the device learns what became of the PIN: %v", heard)
	}
	p := madeUp(1, 2)
	equal(t, "POS-07/S67 POS-07/S90 nobody approved it, and who sold may not", s.finds(t, SoldWith{}, 20, p.in(special(20, 3), 20), body(p)), "1:drug_rules_unchecked 1:needs_pharmacist 2:drug_rules_unchecked 2:needs_pharmacist")

	b := p.in(special(1, 3), 1)
	of := asSeen(event(1), b, 4, ofControlled)
	products := make([]*catalog.ToPrice, len(b.Lines)) // nobody knows what the lines were, so all of them count
	for _, gate := range []int{ofControlled, ofAllergy, ofInteraction, ofWarfarin, ofDiscount} {
		was := of
		other(&was)
		equal(t, fmt.Sprint("POS-07/S68 gate ", gate), fmt.Sprint(of.holds(gate, b, products), was.holds(gate, b, products)), fmt.Sprint(true, gate == ofDiscount))
	}
	b.Prescribed = nil
	if old := body(asSeen(event(1), b, 4, ofControlled)); strings.Contains(old, "prescribed") || !says([]byte(old), new(approved)) {
		t.Errorf("POS-07/S70 it says more than before, or cannot be read: %s", old)
	}
}

func TestAPharmacistSawWhatThePrescriptionIsFor(t *testing.T) {
	household, no := "household", false
	plain := &catalog.ToPrice{Kind: &household, HasIngredient: &no}
	// of reads "sA*C": soap, A with the prescription and C without.
	of := func(text string) (b Bill, products []*catalog.ToPrice) {
		b.Prescribed = &Prescribed{Seal: saltA}
		for _, one := range text {
			if one == '*' {
				b.Prescribed.Lines = append(b.Prescribed.Lines, int32(len(b.Lines))) // #nosec G115 -- a few
				continue
			}
			products = append(products, nil) // nobody knows what it was, so it counts as a drug
			if b.Lines = append(b.Lines, pieces(int64(one), 1)); one == 's' {
				products[len(products)-1] = plain
			}
		}
		return b, products
	}
	for _, one := range []struct{ approved, holds, not string }{
		{"A*", "A* sA* A*s s*A*", "C* CA* A*C C*A* A*C* A*A* AA*"},
		{"sA*", "A* sA* A*s", "s*A C*"},
		{"A*s", "A* sA*", "A*C"},
		{"s*A*", "A* A*s", "s*A"},
		{"A*C", "A* CA* A*C sA*", "C* C*A A*C* C*A*"},
		{"CA*", "A* A*C", "C* C*A AC*"},
		{"A*C*", "A* C* C*A*", "A*C CA* AC*"},
		{"A*A", "A* AA*", "A*A* A*AA"},
		{"AA*", "A* A*A", "A*A* AAA*"},
	} {
		was, _ := of(one.approved)
		for _, sent := range strings.Fields(one.holds + " | " + one.not) {
			b, products := of(strings.Trim(sent, "|"))
			if its := asSeen(event(1), was, 4, ofControlled); sent != "|" && its.holds(ofControlled, b, products) != slices.Contains(strings.Fields(one.holds), sent) {
				t.Errorf("POS-07/S68 BIL-01/S174 approved %s, sold %s: wrong", one.approved, sent)
			}
		}
	}

	s := setup(t)
	s.run(t, ofSpecial+has("ING-90004")+`; insert into catalog.product (organization_id, trade_name, kind, kind_by, kind_at, legal_class, needs_pharmacist, has_ingredient, updated_at) values (1, 'Made-up C', 'drug', 1, '2026-01-01Z', 'special', false, true, '2026-01-01Z');
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 3, 'เม็ด', 1, true)`)
	a, c, soap := pieces(1, 1), pieces(3, 1), soaps(1, 1000)
	c.Unit = 4
	sells := func(n int, line int32, lines ...Line) Bill {
		return madeUp(line).in(with(bill(n, lines...), func(b *Bill) { b.SoldAt, b.Seller = june, new(int64(3)); looked(claimable...)(b) }), n)
	}
	for i, one := range []struct {
		what      string
		was, sold Bill
		line      int32
		want      string
	}{
		{"POS-07/S68 the soap above it is gone", sells(1, 2, soap, a), sells(1, 1, a), 1, ""},
		{"POS-07/S68 the drug above is gone, and the line stayed", sells(2, 1, a, c), sells(2, 1, c), 1, "0:approval_other 1:drug_rules_unchecked"},
		{"POS-07/S68 they changed places, and the line stayed", sells(3, 1, a, c), sells(3, 1, c, a), 1, "0:approval_other 1:drug_rules_unchecked 2:drug_rules_unchecked 2:no_prescription"},
		{"POS-07/S68 the soap is gone, and the drug is merged into another", sells(4, 2, soap, c), sells(4, 1, c), 1, ""},
	} {
		n := i + 1
		if n == 4 {
			s.run(t, "insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) values (1, 3, 1, 1, 1, 1)")
		}
		its := asSeen(event(n), one.was, 4, ofControlled)
		s.entered(t, n, 4, june, "right", false, body(its))
		one.sold.Approvals = its.with(n)
		equal(t, one.what, s.finds(t, SoldWith{}, n, one.sold, body(madeUp(one.line))), one.want)
	}
}

func TestABillOfATerminalFromBefore(t *testing.T) {
	s := setup(t)
	s.run(t, ofSpecial+has("ING-90004"))
	approved := special(3, 3)
	of := asSeen(event(3), approved, 4, ofControlled)
	approved.Approvals = of.with(3)
	s.entered(t, 3, 4, june, "right", false, body(of))
	unsaid := special(2, 4)
	unsaid.Checked = nil
	const usual = "0:no_pharmacist_on_duty 0:seller_not_unlocked 0:sold_long_ago 1:drug_rules_unchecked 1:no_prescription 1:short 2:drug_rules_unchecked 2:no_prescription 2:short 3:short"
	for i, one := range []struct{ sent, answer, whys string }{
		{body(special(1, 4)), `{"result":"recorded","billId":1,"checks":8}`, usual},
		{body(unsaid), `{"result":"recorded","billId":2,"checks":12}`, strings.ReplaceAll(strings.ReplaceAll(usual, "1:no_", "1:history_unchecked 1:limit_unchecked 1:no_"), "2:no_", "2:history_unchecked 2:limit_unchecked 2:no_")},
		{body(approved), `{"result":"recorded","billId":3,"checks":8}`, usual},
		{beside(body(special(4, 4)), `"more":{"a":[1.50,null]}`), `{"result":"recorded","billId":4,"checks":9}`, strings.Replace(usual, " 1:", " 0:unknown_fields 1:", 1)},
		{`{"no":"x"}`, keptAnswer, ""},
	} {
		n := i + 1
		if strings.Contains(one.sent, "prescri") {
			t.Fatal("POS-07/S66 it is not from before: ", one.sent)
		}
		equal(t, fmt.Sprint("POS-07/S66 the answer ", n), s.send(t, 1, event(n), fmt.Sprint(n), one.sent), one.answer)
		equal(t, fmt.Sprint("POS-07/S66 every reason ", n), s.rows(t, fmt.Sprintf(`select coalesce(string_agg(concat(coalesce(l.position, 0), ':', c.why), ' ' order by coalesce(l.position, 0), c.why), '')
			from sale.sale_check c join sale.sale s on s.id = c.sale_id left join sale.sale_line l on l.id = c.line_id where s.event_id = '%s'`, event(n))), one.whys)
		kept := s.rows(t, fmt.Sprintf("select content::text from sale.sale where event_id = '%[1]s' union all select convert_from(body, 'UTF8') from sale.sale_sent where event_id = '%[1]s' and body is not null", event(n)))
		want := one.sent
		if n == 4 { // a Bill, and all that came
			want = body(special(4, 4)) + ", " + one.sent
		}
		if got := "[" + kept + "]"; !reflect.DeepEqual(tree([]byte(got)), tree([]byte("["+want+"]"))) {
			t.Errorf("POS-07/S66 what is kept of %d: %s, want %s", n, got, want)
		}
	}
	equal(t, "POS-07/S66 no prescription", s.rows(t, "select count(*)::text from sale.sale_prescription"), "0")
}

func TestAPrescriptionThatIsNotKeptIsNone(t *testing.T) {
	s := setup(t)
	s.run(t, ofSpecial+has("ING-90004"))
	for n := range mostPrescriptions {
		p := madeUp(1, 2)
		p.No = new(fmt.Sprint(paperNo, n))
		s.send(t, 1, event(1), "1", `{"prescription":`+body(p)+`}`)
	}
	p := madeUp(1, 2)
	equal(t, "POS-07/S57 POS-07/S63 there are too many", s.finds(t, SoldWith{}, 1, p.in(special(1, 4), 1), body(p)), "0:prescription_other 1:drug_rules_unchecked 2:drug_rules_unchecked")
	equal(t, "POS-07/S57 and what is kept", s.rows(t, "select concat_ws(' ', count(*) filter (where is_readable), count(*) filter (where not is_readable)) from sale.sale_prescription"), "10 1")
	p.No = new(fmt.Sprint(paperNo, 3))
	for n := range mostPrescriptions {
		p.Place = new(fmt.Sprint(atWork, n))
		s.send(t, 1, event(2), "2", `{"prescription":`+body(p)+`}`)
	}
	equal(t, "POS-07/S60 one of those that are", s.finds(t, SoldWith{}, 2, p.in(special(2, 4), 2), body(p)), "")
}

func TestThePrescriptionCanBeProvenLater(t *testing.T) {
	s := setup(t)
	s.run(t, ofSpecial+has("ING-90004"))
	p := madeUp(2, 1)
	b := p.in(special(1, 4), 1)
	s.finds(t, SoldWith{}, 1, b, body(p))
	kept := readPrescription([]byte(s.rows(t, `select json_build_object('lines', lines, 'patientName', patient_name, 'patientYears', patient_years, 'patientMonths', patient_months, 'patientAddress', patient_address, 'prescriberName', prescriber_name,
		'prescriberProfession', prescriber_profession, 'prescriberPlace', prescriber_place, 'prescriptionNo', prescription_no, 'salt', seal_salt)::text from sale.sale_prescription`)))
	equal(t, "POS-07/S72 from what is kept", kept.seal(idOf(event(1))), s.rows(t, "select content->'prescribed'->>'seal' from sale.sale"))
	sent := strings.Replace(body(p.in(special(2, 4), 2)), `"prescribed":{`, `"prescribed":{"note":"`+ofPatient+`",`, 1)
	s.send(t, 1, event(2), "2", beside(sent, `"customer":{"salt":"`+saltA+`"},"prescription":`+body(p)))
	equal(t, "POS-07/S72 nothing is kept of what cannot be read", s.rows(t, "select (content->'prescribed')::text from sale.sale order by id desc limit 1"), `{"lines":null,"seal":""}`)
	s.tellsNobody(t, "POS-07/S72")
	equal(t, "POS-07/S72 nor the salt", s.rows(t, fmt.Sprintf(notApart, saltA)), "0 0 0 0")

	b = p.in(special(3, 4), 3)
	before := s.finds(t, SoldWith{}, 3, b, "")
	equal(t, "BIL-01/S311 it did not come", before, "0:prescription_missing 1:drug_rules_unchecked 2:drug_rules_unchecked")
	if got := s.send(t, 1, event(3), "3", beside(body(b), `"prescription":`+body(p))); !strings.HasPrefix(got, `{"result":"same"`) {
		t.Error("BIL-01/S311", got)
	}
	equal(t, "BIL-01/S311 and later it did", s.rows(t, "select is_late::text from sale.sale_prescription order by id desc limit 1"), "true")
	equal(t, "BIL-01/S311 the reasons stay", s.rows(t, fmt.Sprintf(ofPaperOnly, event(3))), before)
}
