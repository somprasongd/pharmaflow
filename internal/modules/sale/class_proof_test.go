package sale

import (
	"cmp"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// pin is one that came to org for an approval of content.
type pin struct {
	device            int64
	event             string
	staff             int64
	at, result        string
	inPause, isAbsent bool
	content, hash     string // hash: empty for that of content
}

func (s shop) typed(t *testing.T, p pin) {
	t.Helper()
	if p.hash == "" {
		p.hash = fmt.Sprintf("%x", sha256.Sum256([]byte(p.content)))
	}
	s.run(t, fmt.Sprintf(`insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result, in_pause, pin_key_id, sealed_pin, approved_hash)
		select d.shop_id, d.id, '%s', 'C', (select count(*) + 1 from org.device_event), 'approve', '%s', %d, sha256('x'), '%s', %t, case when '%[4]s' = 'waiting' then gen_random_uuid() end, case when '%[4]s' = 'waiting' then '\x00'::bytea end, decode('%[6]s', 'hex') from org.device d where d.id = %[7]d`,
		p.event, p.at, p.staff, p.result, p.inPause, p.hash, p.device))
}

func sealedOf(p NewProduct) classText {
	return classText{p.ID, p.Name, p.Unit, p.Barcode, p.Drug.Class, p.Drug.By, p.Drug.At}
}

func TestTheProofOfAClass(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	const right, unproven = "drug dangerous 11 06-01 02:59:30|", "drug dangerous waits|new_class_unproven not_confirmed"
	heard := map[string]bool{}
	for i, c := range []struct {
		what string
		says func(*classText) // what the proof says is another thing than the bill
		came func(*pin)
		by   int64 // 11 when it does not say
		want string
	}{
		{what: "S94 all of it", want: right},
		{what: "S94 5 minutes before", came: func(p *pin) { p.at = "2026-06-01T09:54:30+07:00" }, want: right},
		{what: "S95 more than that", came: func(p *pin) { p.at = "2026-06-01T09:54:29+07:00" }},
		{what: "S94 5 minutes after", came: func(p *pin) { p.at = "2026-06-01T10:04:30+07:00" }, want: right},
		{what: "S95 later", came: func(p *pin) { p.at = "2026-06-01T10:04:31+07:00" }},
		{what: "S95 no such event", came: func(p *pin) { p.isAbsent = true }},
		{what: "S95 of another device", came: func(p *pin) { p.device = 2 }},
		{what: "S95 of another shop", came: func(p *pin) { p.device = 3 }},
		{what: "S95 the PIN of somebody else", came: func(p *pin) { p.staff = 4 }},
		{what: "S95 another hash", came: func(p *pin) { p.content += " " }},
		{what: "S95 another product", says: func(of *classText) { of.NewProduct = tillID(99) }},
		{what: "S95 another name", says: func(of *classText) { of.Name = "ของสมมติ 99" }},
		{what: "S95 another unit", says: func(of *classText) { of.Unit = "กล่องสมมติ" }},
		{what: "S95 another barcode", says: func(of *classText) { of.Barcode = new("2000000000022") }},
		{what: "S95 another class", says: func(of *classText) { of.Class = "general" }},
		{what: "S95 said by somebody else", says: func(of *classText) { of.By = new(int64(4)) }},
		{what: "S95 said at another time", says: func(of *classText) { of.At = new("2026-06-01T09:59:31+07:00") }},
		{what: "S96 a wrong PIN", came: func(p *pin) { p.result = "wrong" }},
		{what: "S96 the one of before", came: func(p *pin) { p.result = "old" }},
		{what: "S96 nobody can tell", came: func(p *pin) { p.result = "unknown" }},
		{what: "S96 not looked at yet", came: func(p *pin) { p.result, p.inPause = "waiting", true }},
		{what: "S96 right in a pause", came: func(p *pin) { p.inPause = true }},
		{what: "S96 wrong in a pause", came: func(p *pin) { p.result, p.inPause = "wrong", true }},
		{what: "S95 who might not, with a PIN that is right", by: 3, want: "drug dangerous waits|new_class_no_right not_confirmed"},
		{what: "S95 who might not, with a wrong one", by: 3, came: func(p *pin) { p.result = "wrong" }, want: "drug dangerous waits|new_class_no_right not_confirmed"},
	} {
		n := i + 1
		p := fresh(n, "").as("dangerous", cmp.Or(c.by, 11), stated)
		of := sealedOf(p)
		if c.says != nil {
			c.says(&of)
		}
		its := pin{device: 1, event: event(500 + n), staff: *p.Drug.By, at: stated, result: "right", content: body(of)}
		p.Drug.Proof = &ClassProof{Event: its.event, Content: its.content}
		if c.came != nil {
			c.came(&its)
		}
		if !its.isAbsent {
			s.typed(t, its)
		}
		sends := func(no int) string {
			b := with(adds([]NewProduct{p}, p.of(1)), func(b *Bill) { b.No = fmt.Sprintf("RX-2569-06-A-%06d", no) })
			return regexp.MustCompile(`"billId":\d+`).ReplaceAllString(s.send(t, 1, event(no), fmt.Sprint(no), body(b)), "")
		}
		heard[sends(n)] = true
		equal(t, "POS-03/"+c.what, s.classed(t, n), cmp.Or(c.want, unproven))
		if its.isAbsent { // it comes after the bill
			s.typed(t, its)
		}
		s.run(t, "update org.device_event set result = 'right', pin_key_id = null, sealed_pin = null, checked_at = now() where result = 'waiting'")
		if got := sends(n); !strings.Contains(got, `"same"`) {
			t.Errorf("POS-03/S94 sent again: %s", got)
		}
		equal(t, "POS-03/S96 sent again: "+c.what, s.classed(t, n), cmp.Or(c.want, unproven))
		sends(100 + n)
		product, _, _ := strings.Cut(s.classed(t, 100+n), "|")
		equal(t, "POS-03/S96 the product in another bill: "+c.what, product+"|", strings.SplitAfter(cmp.Or(c.want, unproven), "|")[0])
	}
	if len(heard) != 1 {
		t.Errorf("POS-03/S99 the device hears %v", heard)
	}
	equal(t, "POS-03/S94 one of each", s.rows(t, "select count(*) from catalog.till_product"), "25")
	equal(t, "POS-03/S98 a text that says something else is not kept", s.rows(t, "select count(*) from sale.sale where content::text like '%สมมติ 99%' or content::text like '%กล่องสมมติ%'"), "0")
}

func TestNoProofOfAClass(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	const waits = "drug dangerous waits|"
	none, seq := fresh(1, "").as("dangerous", 11, stated), 0
	sells := func(ps ...NewProduct) string {
		seq++
		b := with(adds(ps, ps[0].of(1)), func(b *Bill) { b.No = fmt.Sprintf("RX-2569-06-A-%06d", seq) })
		for _, p := range ps[1:] {
			b.Lines = append(b.Lines, p.of(1))
		}
		s.send(t, 1, event(seq), fmt.Sprint(seq), body(b))
		return s.classed(t, seq)
	}
	equal(t, "POS-03/S95 none", sells(none), waits+"new_class_unproven not_confirmed")
	equal(t, "POS-03/S95 one that comes with a later bill", sells(s.pinned(t, 1, none)), waits+"not_confirmed")
	equal(t, "POS-03/S95 and the other again", sells(none), waits+"new_class_unproven not_confirmed")

	good, stolen := s.pinned(t, 1, fresh(2, "").as("dangerous", 11, stated)), fresh(3, "").as("dangerous", 11, stated)
	stolen.Drug.Proof = good.Drug.Proof
	equal(t, "POS-03/S95 of another product in the same bill", sells(stolen, good), waits+"new_class_unproven not_confirmed")
	equal(t, "POS-03/S94 whose it is", s.rows(t, "select p.checked_by from catalog.product p join sale.sale_line l on l.product_id = p.id where l.sale_id = 4 and l.position = 2"), "11")

	undated := fresh(4, "").as("dangerous", 11, stated)
	undated.At = nil
	equal(t, "POS-03/S101 nobody says when it was added", sells(s.pinned(t, 1, undated)), waits+"new_class_unproven not_confirmed")
}

func TestTwoTextsForAPIN(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	const reasons = "select coalesce(string_agg(c.why, ' ' order by c.why), '') from sale.sale_check c join sale.sale s on s.id = c.sale_id where c.line_id is null and c.why like 'approv%%' and s.event_id = '%s'"
	p := fresh(1, "").as("dangerous", 11, stated)
	b := with(adds([]NewProduct{p}, p.of(1)), func(b *Bill) { b.Seller = new(int64(3)) })
	of := asSeen(event(1), b, 11, ofControlled)
	s.typed(t, pin{device: 1, event: pinEvent(1), staff: 11, at: stated, result: "right", content: body(of)})
	b.NewProducts[0].Drug.Proof = &ClassProof{pinEvent(1), body(of)}
	s.send(t, 1, event(1), "1", body(b))
	equal(t, "POS-03/S97 the text of a bill", s.classed(t, 1), "drug dangerous waits|new_class_unproven not_confirmed")

	p = s.pinned(t, 1, fresh(2, "").as("dangerous", 11, stated))
	for i, one := range []struct{ what, content, want string }{
		{"the text of a class", p.Drug.Proof.Content, ApprovalUnreadable},
		{"only its PIN", "", ApprovalOther},
		{"the right one", "", ""},
	} {
		n := i + 2
		b := with(adds([]NewProduct{p}, p.of(1)), func(b *Bill) { b.No, b.Seller = fmt.Sprintf("RX-2569-06-A-%06d", n), new(int64(3)) })
		of := asSeen(event(n), b, 11, ofControlled)
		a := Approval{p.Drug.Proof.Event, new(int64(11)), []int{ofControlled}, cmp.Or(one.content, body(of))}
		if one.want == "" {
			a.Event = pinEvent(n)
			s.typed(t, pin{device: 1, event: a.Event, staff: 11, at: stated, result: "right", content: a.Content})
		}
		b.Approvals = []Approval{a}
		s.send(t, 1, event(n), fmt.Sprint(n), body(b))
		equal(t, "POS-03/S97 "+one.what, s.rows(t, fmt.Sprintf(reasons, event(n))), one.want)
		equal(t, "POS-03/S97 the class with "+one.what, s.classed(t, n), "drug dangerous 11 06-01 02:59:30|")
	}
}

func TestAProofThatCannotBeRead(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	const secret = "SECRET-MADE-UP"
	for i, c := range []struct{ what, old, new string }{
		{"another field in it", `{\"newProduct`, `{\"answers\":\"` + secret + `\",\"newProduct`},
		{"a name twice", `{\"newProduct`, `{\"class\":\"` + secret + `\",\"newProduct`},
		{"a name in capitals", `\"newProduct`, `\"NEWPRODUCT`},
		{"a field is missing", `,\"barcode\":null`, ``},
		{"another type", `\"by\":11`, `\"by\":\"` + secret + `\"`},
		{"something after it", `\"}"}`, `\"} ` + secret + `"}`},
		{"no JSON", `"content":"{`, `"content":"` + secret + `{`},
		{"a longer text than may be", `"content":"{`, `"content":"` + strings.Repeat(" ", longestText) + `{`},
		{"a PIN", `"proof":{`, `"proof":{"pin":"` + secret + `",`},
		{"the content twice", `"proof":{`, `"proof":{"content":"` + secret + `",`},
		{"the proof twice", `"proof":{`, `"proof":{"event":"","content":"` + secret + `"},"proof":{"more":1,`},
		{"the drug twice", `"drug":{`, `"drug":{"proof":{"event":"","content":"` + secret + `"}},"drug":{`},
		{"no event", `"proof":{"event":"`, `"proof":{"event":"` + secret},
		{"no object", `"proof":{`, `"proof":"` + secret + `","Proof":{`},
		{"nothing", `"proof":{`, `"proof":null,"Proof":{"x":1,`},
	} {
		n := i + 1
		p := s.pinned(t, 1, fresh(n, "").as("dangerous", 11, stated))
		if c.what == "the drug twice" { // and only the first has a proof
			p.Drug.Proof = nil
		}
		text := strings.Replace(body(adds([]NewProduct{p}, p.of(1))), c.old, c.new, 1)
		if !strings.Contains(text, c.new) || c.new == "" && strings.Contains(text, c.old) {
			t.Fatalf("%s: %s is not in %s", c.what, c.old, text)
		}
		for _, want := range []string{"recorded", "same"} {
			if got := s.send(t, 1, event(n), fmt.Sprint(n), text); !strings.HasPrefix(got, `{"result":"`+want) {
				t.Errorf("POS-03/S98 %s: %s", c.what, got)
			}
		}
		if got := s.classed(t, n); got != "drug dangerous waits|new_class_unproven not_confirmed" {
			t.Errorf("POS-03/S98 %s: %s", c.what, got)
		}
	}
	if got := s.rows(t, "select content::text from sale.sale union all select content::text from sale.sale_other union all select convert_from(body, 'UTF8') from sale.sale_sent where body is not null"); strings.Contains(got, secret) || !strings.Contains(got, `"proof"`) {
		t.Errorf("POS-03/S98 it is kept: %s", got)
	}
}

func TestAClassThatWasConfirmedOnce(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	drug, seq := s.pinned(t, 1, fresh(1, "").as("dangerous", 11, stated)), 0
	sells := func(p NewProduct) string {
		seq++
		s.send(t, 1, event(seq), fmt.Sprint(seq), body(with(adds([]NewProduct{p}, p.of(1)), func(b *Bill) { b.No = fmt.Sprintf("RX-2569-06-A-%06d", seq) })))
		return s.classed(t, seq)
	}
	sells(drug)
	s.run(t, "update org.staff_permission set allowed = false, updated_at = now() where staff_id = 11; update org.staff set updated_at = now() where id = 11; update catalog.product set checked_by = null, checked_at = null where id = 3")
	equal(t, "POS-03/S100 somebody changed the product, and the right of who said it", sells(drug), "drug dangerous|")

	equal(t, "POS-03/S102 no drug in this bill", sells(fresh(1, "")), "drug dangerous|new_class_differs")
	line := s.details(t, manager, int64(seq)).Lines[0]
	equal(t, "POS-03/S102 what to compare", body(line.ClassSaid)+body([]*string{line.Check.KindNow, line.Check.LegalClassNow}), `null["drug","dangerous"]`)
	s.run(t, "update catalog.product set kind = 'household', legal_class = null where id = 3")
	sells(fresh(1, ""))
	line = s.details(t, manager, int64(seq)).Lines[0]
	equal(t, "POS-03/S102 it is no drug any more", body([]*string{line.Check.KindNow, line.Check.LegalClassNow}), `["household",null]`)
	if !strings.Contains(errOwnBill.Error()+body(errOwnBill), "ระบุประเภทยา") {
		t.Error("POS-03/S103 who said the class is not told why they cannot close it")
	}
}

func TestAClassOfBeforeARestore(t *testing.T) {
	restored, sold := twice(t, func(was shop) {
		was.run(t, more+";"+crew+"; update org.staff set license_no = 'สมมติ 11' where id = 11")
	})
	for i, one := range []struct {
		with SoldWith
		by   int64
		want string
	}{{SoldWith{}, 11, "drug dangerous 11 06-01 02:59:30|"}, {sold, 11, "drug dangerous waits|new_class_unproven not_confirmed"}, {sold, 7, "drug dangerous waits|new_class_unproven not_confirmed"}} {
		p := restored.pinned(t, 1, fresh(i+1, "").as("dangerous", one.by, stated))
		restored.sendWith(t, one.with, 1, event(i+1), "A", fmt.Sprint(i+1), body(with(adds([]NewProduct{p}, p.of(1)), func(b *Bill) { b.No = fmt.Sprintf("RX-2569-06-A-%06d", i+1) })))
		equal(t, fmt.Sprint("POS-03/S101 ", i), restored.classed(t, i+1), one.want)
	}
}

func TestAProofAndItsBillsAtOnce(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	p, answers := s.pinned(t, 1, fresh(1, "2000000000022").as("general", 11, stated)), make(chan string, 6)
	other := s.pinned(t, 1, fresh(2, "").as("general", 11, stated))
	for i := range 6 { // three bills, each of them twice, and the products in another order
		go func() {
			all := []NewProduct{p, other}
			if i%2 > 0 {
				all = []NewProduct{other, p}
			}
			answers <- s.send(t, 1, event(i%3+1), fmt.Sprint(i%3+1), body(with(adds([]NewProduct{p, other}, p.of(1), other.of(1)), func(b *Bill) { b.No, b.NewProducts = fmt.Sprintf("RX-2569-06-A-%06d", i%3+1), all })))
		}()
	}
	var err error
	for range 6 {
		var one Sent
		err = errors.Join(err, json.Unmarshal([]byte(soon.From(t, "a bill", answers)), &one))
	}
	if err != nil {
		t.Fatal(err)
	}
	const right = "drug general 11 06-01 02:59:30|"
	equal(t, "POS-03/S94 at once", s.classed(t, 1)+s.classed(t, 2)+s.classed(t, 3)+s.rows(t, "select count(*) || ' ' || count(distinct p.checked_by) from catalog.till_product t join catalog.product p on p.id = t.product_id"), right+right+right+"2 1")
}

func TestAProofWhereNoProductCanBeRead(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	const secret = "SECRET-MADE-UP"
	proof := `{"event":"` + event(900) + `","content":"` + secret + `"}`
	for i, c := range []struct{ what, old, new string }{
		{"something else among the products", `"newProducts":[`, `"newProducts":["x",{"drug":{"proof":` + proof + `}},`},
		{"no list", `"newProducts":[`, `"newProducts":{"0":{"drug":{"Proof":` + proof + `}}},"was":[`},
		{"a list as the drug", `"drug":{`, `"drug":[{"proof":` + proof + `}],"was":{`},
		{"a list as the drug, and a name twice", `"drug":{`, `"drug":[{"proof":` + proof + `,"proof":1}],"was":{`},
		{"of the product", `"drug":{`, `"proof":` + proof + `,"drug":{`},
		{"in another field of the drug", `"drug":{`, `"drug":{"made_up":{"proof":` + proof + `},`},
		{"as the class", `"class":"dangerous"`, `"class":{"proof":` + proof + `}`},
		{"no more than its content", `"drug":{`, `"drug":{"content":"` + secret + `",`},
		{"a text as the drug", `"drug":{`, `"drug":"` + secret + `","was":{`},
		{"the name of a field", `"drug":{`, `"drug":{"made_up":{"` + secret + `":1},`},
	} {
		n := i + 1
		text := strings.Replace(body(adds([]NewProduct{fresh(n, "").as("dangerous", 11, stated)}, fresh(n, "").of(1))), c.old, c.new, 1)
		if !strings.Contains(text, c.new) {
			t.Fatalf("%s: %s is not in %s", c.what, c.old, text)
		}
		s.send(t, 1, event(n), fmt.Sprint(n), text)
	}
	got := s.rows(t, "select content::text from sale.sale union all select content::text from sale.sale_other union all select convert_from(body, 'UTF8') from sale.sale_sent where body is not null")
	if strings.Contains(got, secret) || strings.Count(got, "ของสมมติ 1") == 0 {
		t.Errorf("POS-03/S113 it is kept, or the rest is not: %s", got)
	}
	number := json.RawMessage(`[{"satang":12345678901234567890,"drug":[1.50]}]`)
	if out, isOther := tidyProofs(number); isOther || string(out) != string(number) {
		t.Errorf("POS-03/S113 without a proof it is another text: %s", out)
	}
}

func TestTwoNewProductsWithOneNumber(t *testing.T) {
	heard := map[string]bool{}
	for _, result := range []string{"right", "wrong", "unknown", "absent"} {
		s := setup(t)
		s.run(t, classers)
		later, first := fresh(1, "2000000000039").as("general", 11, stated), fresh(1, "2000000000022").as("dangerous", 11, stated)
		if first.Drug.Proof = (&ClassProof{pinEvent(1), body(sealedOf(first))}); result != "absent" {
			s.typed(t, pin{device: 1, event: pinEvent(1), staff: 11, at: stated, result: result, content: first.Drug.Proof.Content})
		}
		heard[regexp.MustCompile(`"billId":\d+`).ReplaceAllString(s.send(t, 1, event(1), "1", body(adds([]NewProduct{later, first}, first.of(1)))), "")] = true
		line := s.details(t, manager, 1).Lines[0]
		equal(t, "POS-03/S114 the page and the product with a PIN that is "+result, line.ClassSaid.LegalClass+" "+s.rows(t, "select legal_class from catalog.product where id = 3"), "dangerous dangerous")
	}
	if len(heard) != 1 {
		t.Errorf("POS-03/S114 the device hears %v", heard)
	}
}

func TestWhatToCompareAfterTheQueueIsClosed(t *testing.T) {
	s := withClosers(t)
	drug := s.pinned(t, 1, fresh(1, "").as("dangerous", 3, stated))
	s.send(t, 1, event(1), "1", body(adds([]NewProduct{drug}, drug.of(1))))
	plain := fresh(1, "")
	s.send(t, 1, event(2), "2", body(with(adds([]NewProduct{plain}, plain.of(1)), func(b *Bill) { b.No = "RX-2569-06-A-000002" })))
	compared := func() string {
		var all []string
		for id := range int64(2) {
			line := s.details(t, manager, id+1).Lines[0]
			all = append(all, body([]any{line.ClassSaid != nil, line.Check.KindNow, line.Check.LegalClassNow}))
		}
		return strings.Join(all, " ")
	}
	const want = `[true,"drug","dangerous"] [false,"drug","dangerous"]`
	equal(t, "POS-03/S112 while it waits", compared(), want)
	for len(s.page(t, of(4), nil).Entries) > 0 {
		if got := s.closes(t, 4, s.ref(t, 4), why); !strings.HasPrefix(got, "สมมติ") {
			t.Fatalf("POS-03/S112 it is not closed: %s", got)
		}
	}
	equal(t, "POS-03/S112 after it was closed", compared(), want)
}

func TestAStatedDrugThatTheShopHasAsNone(t *testing.T) {
	for i, class := range []string{"dangerous", "special"} {
		s := setup(t)
		s.run(t, classers+"; insert into catalog.product_barcode (organization_id, product_unit_id, barcode, created_by) values (1, 3, '2000000000039', 1)")
		n := i + 1
		p := s.pinned(t, 1, fresh(n, "2000000000039").as(class, 11, stated)) // of Made-up B, which is no drug
		s.send(t, 1, event(n), fmt.Sprint(n), body(adds([]NewProduct{p}, p.of(1))))
		equal(t, "POS-03/S116 "+class, s.classed(t, n), "|new_barcode_taken new_class_differs product_unknown")
		line := s.details(t, manager, 1).Lines[0]
		equal(t, "POS-03/S116 what the bill says", body([]*string{&line.ClassSaid.LegalClass, line.Check.HasBarcode, line.Check.KindNow}), `["`+class+`","Made-up B","household"]`)
		equal(t, "POS-03/S116 the product of the shop", s.rows(t, "select kind || coalesce(legal_class, '') from catalog.product where id = 2"), "household")
	}
}
