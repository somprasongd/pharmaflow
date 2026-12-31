package sale

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// classes are those of the central data, but the one that only says to look at the registration. A database of a test has only two of them.
var classes = strings.Fields("general dangerous special psychotropic4 psychotropic3 narcotic3 narcotic5 psychotropic2 narcotic2")

// Made up, after crew: 8 is a pharmacist of shop 2 only, 6 was one before somebody closed them, 13 is one since July and 15 may not give a class.
const classers = more + ";" + crew + `; update org.staff set license_no = 'สมมติ ' || id where id in (6, 8, 13); update org.staff_shop set role = 'pharmacist' where staff_id in (6, 8);
	insert into org.staff_shop (shop_id, staff_id, role, updated_at) values (1, 13, 'pharmacist', '2026-07-01Z');
	insert into org.staff_permission (shop_id, staff_id, permission, allowed, updated_at) values (1, 15, 'classify-drugs', false, '2026-01-01Z');
	insert into drugref.legal_class (code, name_th, rank) select c, 'สมมติ', 98 from unnest('{unknown,special,psychotropic4,psychotropic3,narcotic3,narcotic5,psychotropic2,narcotic2}'::text[]) c on conflict do nothing`

const stated = "2026-06-01T09:59:30+07:00"

// as is the same product, of which somebody says that it is a drug of that class.
func (p NewProduct) as(class string, by int64, at string) NewProduct {
	p.Drug = &SaidDrug{Class: class, By: &by, At: &at}
	return p
}

// pinned is p with the PIN that its Drug.By gave for just that on a device, which was right.
func (s shop) pinned(t *testing.T, device int64, p NewProduct) NewProduct {
	t.Helper()
	if p.Drug == nil || p.Drug.By == nil {
		return p
	}
	text := body(sealedOf(p))
	proof, drug := ClassProof{Content: text}, *p.Drug
	proof.Event = s.rows(t, fmt.Sprintf("select substr(encode(sha256(convert_to('%d' || $x$%s$x$, 'UTF8')), 'hex'), 1, 32)::uuid", device, text))
	if _, isMoment := moment(time.RFC3339, *cmp.Or(p.Drug.At, new(""))); isMoment && s.rows(t, "select count(*) from org.device_event where event_id = '"+proof.Event+"'") == "0" {
		s.typed(t, pin{device: device, event: proof.Event, staff: *p.Drug.By, at: *p.Drug.At, result: "right", content: text})
	}
	drug.Proof, p.Drug = &proof, &drug
	return p
}

// classed gives what the product of the first line of a bill is now, who confirmed that and when, and why people look at that line.
func (s shop) classed(t *testing.T, no int) string {
	t.Helper()
	return s.rows(t, fmt.Sprintf(`select concat_ws(' ', p.kind, p.legal_class, p.checked_by, to_char(p.checked_at at time zone 'UTC', 'MM-DD HH24:MI:SS'), case when p.needs_pharmacist then 'waits' end) || '|' ||
		coalesce((select string_agg(c.why, ' ' order by c.why) from sale.sale_check c where c.line_id = l.id and c.why not in ('short', 'drug_rules_unchecked', 'history_unchecked', 'limit_unchecked', 'prescription_unchecked')), '')
		from sale.sale_line l join sale.sale s on s.id = l.sale_id left join catalog.product p on p.id = l.product_id where s.event_id = '%s' and l.position = 1`, event(no)))
}

func (s shop) unchecked(t *testing.T, no int) string {
	t.Helper()
	return s.rows(t, fmt.Sprintf(`select coalesce(string_agg(replace(c.why, '_unchecked', ''), ' ' order by c.why), '') from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id = '%s' and c.why like '%%\_unchecked'`, event(no)))
}

func TestEveryClassAtTheTill(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	reasons := map[string]string{"general": "|drug_rules history", "dangerous": "|drug_rules history limit", "special": "no_prescription|drug_rules history limit"}
	for i, class := range classes {
		p := s.pinned(t, 1, fresh(i+1, "").as(class, 11, stated))
		s.send(t, 1, event(i+1), fmt.Sprint(i+1), body(adds([]NewProduct{p}, p.of(1))))
		want, has := reasons[class]
		if !has {
			want = "class_without_rule|drug_rules history limit prescription"
		}
		equal(t, "POS-03/S77 POS-03/S82 "+class, s.classed(t, i+1)+"|"+s.unchecked(t, i+1), "drug "+class+" 11 06-01 02:59:30|"+want)
	}
	equal(t, "POS-03/S77 nothing else is known, and it waits for people", s.rows(t, "select distinct concat_ws(' ', p.has_ingredient, p.strength_text, p.dosage_form, p.created_by, p.kind_by, t.looked_at, t.class_by) from catalog.product p join catalog.till_product t on t.product_id = p.id"), "11 11")
}

func TestWhoGaveTheClass(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	const right, waits, noRight, unproven = "drug dangerous %d %s|", "drug dangerous waits|", "new_class_no_right not_confirmed", "new_class_unproven not_confirmed"
	now := time.Now().Truncate(time.Second)
	at := func(d time.Duration) string { return now.Add(d).Format(time.RFC3339) }
	yes := func(by int, at time.Time) string { return fmt.Sprintf(right, by, at.UTC().Format("01-02 15:04:05")) }
	june := time.Date(2026, 6, 1, 2, 59, 30, 0, time.UTC)
	seq := 0
	for _, one := range []struct {
		what           string
		by             int64
		added, at, day string // when it was added, classed and sold
		want           string
	}{
		{"S77 a pharmacist, and the bill comes in late", 11, "", stated, "", yes(11, june)},
		{"S77 a pharmacist, now", 11, at(-time.Minute), at(0), at(0), yes(11, now)},
		{"S77 a role that ended later", 4, "", stated, "", yes(4, june)},
		{"S79 a role that had ended", 4, "2026-07-01T00:09:00+07:00", "2026-07-01T00:09:30+07:00", "2026-07-01T00:10:00+07:00", waits + noRight},
		{"S79 an assistant", 3, "", stated, "", waits + noRight},
		{"S79 an owner without a licence", 1, "", stated, "", waits + noRight},
		{"S79 a pharmacist without the right", 15, "", stated, "", waits + noRight},
		{"S79 a pharmacist of another shop", 8, "", stated, "", waits + noRight},
		{"S79 closed", 6, "2026-03-01T09:59:00+07:00", "2026-03-01T09:59:30+07:00", "2026-03-01T10:00:00+07:00", waits + noRight},
		{"S79 nobody", 99, "", stated, "", waits + noRight},
		{"S80 the right was taken away since", 12, "", stated, "", waits + unproven},
		{"S80 the right was given since", 13, "", stated, "", waits + unproven},
		{"S80 after the right was given", 13, at(-time.Minute), at(0), at(0), yes(13, now)},
		{"S80 nobody says who", 0, "", stated, "", waits + unproven},
		{"S80 no time", 11, "", "", "", waits + unproven},
		{"S80 no time that can be read", 11, "", "2569-06-01T09:59:30+07:00", "", waits + unproven},
		{"S80 5 minutes after the sale", 11, "", "2026-06-01T10:05:00+07:00", "", yes(11, june.Add(5*time.Minute+30*time.Second))},
		{"S80 more than 5 minutes after the sale", 11, "", "2026-06-01T10:05:01+07:00", "", waits + unproven},
		{"S80 5 minutes before it was added", 11, "", "2026-06-01T09:54:00+07:00", "", yes(11, june.Add(-5*time.Minute-30*time.Second))},
		{"S80 more than that", 11, "", "2026-06-01T09:53:59+07:00", "", waits + unproven},
		{"S80 a time to come", 11, "", at(time.Hour), at(time.Hour), waits + "new_class_unproven"}, // of a bill to come nobody compares the products
	} {
		seq++
		p := fresh(seq, "").as("dangerous", one.by, one.at)
		if one.added != "" {
			p.At = &one.added
		}
		if one.by == 0 {
			p.Drug.By = nil
		}
		if one.at == "" {
			p.Drug.At = nil
		}
		p = s.pinned(t, 1, p)
		b := with(adds([]NewProduct{p}, p.of(1)), func(b *Bill) { b.No = fmt.Sprintf("RX-2569-06-A-%06d", seq) })
		if one.day != "" {
			b.SoldAt = one.day
		}
		var first, again Sent
		if err := errors.Join(json.Unmarshal([]byte(s.send(t, 1, event(seq), fmt.Sprint(seq), body(b))), &first), json.Unmarshal([]byte(s.send(t, 1, event(seq), fmt.Sprint(seq), body(b))), &again)); err != nil {
			t.Fatal(err)
		}
		equal(t, "POS-03/"+one.what, s.classed(t, seq), one.want)
		equal(t, "POS-03/S86 sent again: "+one.what, fmt.Sprint(first.Result, " ", again.Result, " ", again.Checks-first.Checks, " ", s.rows(t, "select count(*) from catalog.till_product")), fmt.Sprint("recorded same 0 ", seq))
	}
	p := s.pinned(t, 1, fresh(90, "").as("dangerous", 11, stated))
	if _, err := s.Send(t.Context(), till, event(90), "A", "90", SoldWith{}, at(-time.Hour), []byte(body(adds([]NewProduct{p}, p.of(1))))); err != nil {
		t.Fatal(err)
	}
	equal(t, "POS-03/S80 the clock of the device", s.classed(t, 90), waits+unproven)
}

func TestTheSameProductWithAnotherClass(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	seq := 0
	sells := func(p NewProduct) string {
		seq++
		p = s.pinned(t, 1, p)
		s.send(t, 1, event(seq), fmt.Sprint(seq), body(with(adds([]NewProduct{p}, p.of(1)), func(b *Bill) { b.No = fmt.Sprintf("RX-2569-06-A-%06d", seq) })))
		return s.classed(t, seq)
	}
	drug, plain, waiting := fresh(1, "").as("general", 11, stated), fresh(2, ""), fresh(3, "").as("general", 3, stated)
	const is = "drug general 11 06-01 02:59:30|"
	equal(t, "POS-03/S86 the first", sells(drug), is)
	equal(t, "POS-03/S86 another bill", sells(drug), is)
	equal(t, "POS-03/S83 another class", sells(fresh(1, "").as("special", 11, stated)), is+"new_class_differs")
	equal(t, "POS-03/S83 nobody can tell which is right", s.unchecked(t, seq), "drug_rules history limit prescription")
	equal(t, "POS-03/S83 no drug now", sells(fresh(1, "")), is+"new_class_differs")
	equal(t, "POS-03/S83 and of somebody who may not", sells(fresh(1, "").as("dangerous", 3, stated)), is+"new_class_differs")
	equal(t, "POS-03/S78 no drug", sells(plain), "other|")
	equal(t, "POS-03/S83 a drug now", sells(fresh(2, "").as("dangerous", 11, stated)), "other|new_class_differs")
	equal(t, "POS-03/S83 its gates", s.unchecked(t, seq), "drug_rules history limit prescription")
	equal(t, "POS-03/S79 each bill says it", sells(waiting)+", "+sells(waiting), "drug general waits|new_class_no_right not_confirmed, drug general waits|new_class_no_right not_confirmed")
	equal(t, "POS-03/S83 nobody confirms it with another bill", sells(fresh(3, "").as("general", 11, stated)), "drug general waits|not_confirmed")

	s.run(t, "update org.staff_permission set allowed = false, updated_at = now() where staff_id = 11; update org.staff set updated_at = now() where id = 11")
	equal(t, "POS-03/S86 the right was taken away since", sells(drug), is)
	s.run(t, "update catalog.product set legal_class = 'dangerous', checked_by = 1, checked_at = '2026-01-01Z', updated_at = '2026-01-01Z' where id = (select product_id from catalog.till_product where name = 'ของสมมติ 1')")
	equal(t, "POS-03/S83 the shop has it as another class now", sells(drug), "drug dangerous 1 01-01 00:00:00|new_class_differs")
	equal(t, "POS-03/S86 no more products", s.rows(t, "select string_agg(name, ', ' order by name) from catalog.till_product"), "ของสมมติ 1, ของสมมติ 2, ของสมมติ 3")
}

func TestAClassThatIsNone(t *testing.T) {
	s := setup(t)
	s.run(t, classers+"; insert into drugref.ingredient (code, name_en, name_th, warning_sources) values ('ING-90004', 'Madeup D', 'สมมติ', 1)")
	good := fresh(9, "")
	for i, class := range []string{"unknown", "ยาแรง", "", "dangerous\x00x"} {
		p := s.pinned(t, 1, fresh(i+1, "").as(class, 11, stated))
		s.send(t, 1, event(i+1), fmt.Sprint(i+1), body(adds([]NewProduct{good, p}, p.of(1), good.of(1))))
		equal(t, "POS-03/S81 "+class, s.classed(t, i+1), "|new_class_wrong product_unknown")
	}
	equal(t, "POS-03/S81 only the other one", s.rows(t, "select string_agg(name, ', ') from catalog.till_product")+" "+s.rows(t, "select count(*) from sale.sale_line where product_id is not null"), "ของสมมติ 9 4")

	named := fresh(5, "")
	named.Name = "Madeup D"
	named = s.pinned(t, 1, named.as("general", 11, stated))
	s.send(t, 1, event(5), "5", body(adds([]NewProduct{named}, named.of(1))))
	equal(t, "POS-03/S89 the name of a drug", s.classed(t, 5), "drug general 11 06-01 02:59:30|")
}

func TestTheBarcodeOfAnother(t *testing.T) {
	s := setup(t)
	s.run(t, classers+`; insert into catalog.product_barcode (organization_id, product_unit_id, barcode, created_by) values (1, 1, '2000000000022', 1), (1, 3, '2000000000039', 1);
		insert into drugref.ingredient (code, name_en, name_th, warning_sources) values ('ING-90004', 'Madeup D', 'สมมติ', 1)`)
	seq := 0
	sells := func(device int64, p NewProduct) string {
		seq++
		p = s.pinned(t, device, p)
		s.send(t, device, event(seq), fmt.Sprint(seq), body(adds([]NewProduct{p}, p.of(1))))
		return s.classed(t, seq)
	}
	const of = "|new_barcode_of_drug new_barcode_taken "
	page := func() string {
		check := s.details(t, manager, int64(seq)).Lines[0].Check
		return body([]*string{check.HasBarcode, check.KindNow, check.LegalClassNow})
	}
	equal(t, "POS-03/S85 of a drug", sells(1, fresh(1, "2000000000022")), of+"product_unknown")
	equal(t, "POS-03/S85 which one", page(), `["Made-up A","drug","dangerous"]`)
	equal(t, "POS-03/S85 of a drug of that class", sells(1, fresh(2, "2000000000022").as("dangerous", 11, stated)), of+"product_unknown")
	equal(t, "POS-03/S84 of a drug of another class", sells(1, fresh(3, "2000000000022").as("general", 11, stated)), of+"new_class_differs product_unknown")
	equal(t, "POS-03/S79 also of somebody who may not", sells(1, fresh(4, "2000000000022").as("dangerous", 3, stated)), of+"new_class_no_right product_unknown")
	equal(t, "POS-03/S84 a drug, and it is none", sells(1, fresh(5, "2000000000039").as("general", 11, stated)), "|new_barcode_taken new_class_differs product_unknown")
	equal(t, "POS-03/S84 what it is", page(), `["Made-up B","household",null]`)
	equal(t, "POS-03/S84 the first device", sells(1, fresh(6, "2000000000046").as("general", 11, stated)), "drug general 11 06-01 02:59:30|")
	equal(t, "POS-03/S84 the second", sells(2, fresh(6, "2000000000046").as("special", 11, stated)), of+"new_class_differs product_unknown")
	equal(t, "POS-03/S84 how they differ", page()+*s.details(t, manager, int64(seq)).Lines[0].ClassSaid.SaidBy+s.details(t, manager, int64(seq)).Lines[0].ClassSaid.LegalClass, `["ของสมมติ 6","drug","general"]สมมติ สิบเอ็ดspecial`)
	like := fresh(7, "2000000000053")
	like.Name = "Madeup D"
	sells(1, like)
	equal(t, "POS-03/S85 of what may be a drug", sells(2, fresh(7, "2000000000053")), of+"product_unknown")
	s.run(t, "update catalog.product set kind = null, kind_by = null, kind_at = null, needs_pharmacist = false where id = 2")
	equal(t, "POS-03/S85 of what nobody knows", sells(2, fresh(8, "2000000000039")), of+"product_unknown")
	equal(t, "POS-03/S84 nothing is changed", s.rows(t, "select string_agg(coalesce(legal_class, ''), ', ' order by id) from catalog.product"), "dangerous, , general, ")
}

func TestTheGatesOfAStatedClass(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	for i, one := range []struct {
		what, class string
		by, seller  int64
		want        string
	}{
		{"an assistant sold it, and no pharmacist approved", "dangerous", 11, 3, "no_pharmacist_on_duty needs_pharmacist"},
		{"a pharmacist sold it", "dangerous", 11, 11, "no_pharmacist_on_duty"},
		{"a general drug", "general", 11, 3, ""},
		{"nobody confirmed it", "general", 3, 3, "limit_unchecked new_class_no_right no_pharmacist_on_duty not_confirmed prescription_unchecked"},
	} {
		s.isUsedBy(t, one.seller)
		p := s.pinned(t, 1, fresh(i+1, "").as(one.class, one.by, stated))
		b := with(adds([]NewProduct{p}, p.of(1)), func(b *Bill) {
			b.No, b.Seller, b.Approvals = fmt.Sprintf("RX-2569-06-A-%06d", i+1), &one.seller, []Approval{}
		})
		s.send(t, 1, event(i+1), fmt.Sprint(i+1), body(b))
		want := strings.Fields(one.want)
		got := s.rows(t, fmt.Sprintf("select why from sale.sale_check where sale_id = (select id from sale.sale where bill_no = 'RX-2569-06-A-%06d') and why not in ('short', 'sold_long_ago', 'drug_rules_unchecked', 'history_unchecked') and (%t or why <> 'limit_unchecked') order by why", i+1, one.by == 3))
		equal(t, "POS-03/S82 "+one.what, got, strings.Join(slices.Sorted(slices.Values(want)), ", "))
	}
}

func TestWhoGaveTheClassOnThePageOfABill(t *testing.T) {
	s := withClosers(t)
	p, nobody := fresh(1, "").as("dangerous", 3, stated), fresh(2, "").as("general", 99, "ไม่ใช่เวลา")
	s.send(t, 1, event(1), "1", body(adds([]NewProduct{p, nobody, fresh(3, "")}, p.of(1), nobody.of(1), fresh(3, "").of(1), p.of(2))))
	lines := s.details(t, manager, 1).Lines
	said, who := lines[0].ClassSaid, s.rows(t, "select name from org.staff where id = 3")
	if said == nil || said.SaidAt == nil || !said.SaidAt.Equal(time.Date(2026, 6, 1, 2, 59, 30, 0, time.UTC)) || body(lines[3].ClassSaid) != body(said) {
		t.Fatalf("POS-03/S87 %s", body(lines))
	}
	equal(t, "POS-03/S87 who said what, and what it is", *said.SaidBy+" "+said.LegalClass+" "+*lines[0].Check.KindNow+" "+*lines[0].Check.LegalClassNow, who+" dangerous drug dangerous")
	equal(t, "POS-03/S87 not known", body(lines[1].ClassSaid), `{"legalClass":"general","saidAt":null,"saidBy":null}`)
	equal(t, "POS-03/S87 nobody said it", body(lines[2].ClassSaid)+body(lines[2].Check.KindNow), "nullnull")
	ref := s.ref(t, 3)
	equal(t, "POS-03/S90 who said it, and somebody else", s.closes(t, 3, ref, why)+", "+s.closes(t, 4, ref, why), "own_bill, สมมติ สี่ false")
	parties, isAll := partiesIn([]byte(body(adds([]NewProduct{p.as("general", 7, stated)}, p.of(1)))))
	equal(t, "POS-03/S90 a party", fmt.Sprint(parties, isAll), "[1 7] true")
	p.Drug.By = nil
	_, isAll = partiesIn([]byte(body(adds([]NewProduct{p}, p.of(1)))))
	equal(t, "POS-03/S90 not all are known", fmt.Sprint(isAll), "false")

	restored, sold := twice(t, func(shop) {})
	other := fresh(1, "").as("general", 3, stated) // who was added before the restore, and is somebody else now
	restored.sendWith(t, sold, 1, event(5), "A", "1", body(adds([]NewProduct{other}, other.of(1))))
	equal(t, "POS-03/S80 the number of somebody else", restored.rows(t, "select concat_ws(' ', t.class_by, p.checked_by, p.needs_pharmacist) from catalog.till_product t join catalog.product p on p.id = t.product_id"), "t")
	equal(t, "POS-03/S93 its page", body(restored.details(t, manager, 1).Lines[0].ClassSaid), `{"legalClass":"general","saidAt":"2026-06-01T09:59:30+07:00","saidBy":null}`)
}

func TestAnotherClassHidesNoPharmacist(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	s.isUsedBy(t, 3)
	is := fresh(1, "")
	for i, p := range []NewProduct{is.as("dangerous", 11, stated), is.as("general", 11, stated), is.as("special", 11, stated), is} {
		p = s.pinned(t, 1, p)
		b := with(adds([]NewProduct{p}, p.of(1)), func(b *Bill) {
			b.No, b.Seller, b.Approvals = fmt.Sprintf("RX-2569-06-A-%06d", i+1), new(int64(3)), []Approval{}
		})
		s.send(t, 1, event(i+1), fmt.Sprint(i+1), body(b))
		want := "needs_pharmacist, new_class_differs"
		if i == 0 {
			want = "needs_pharmacist"
		}
		equal(t, fmt.Sprint("POS-03/S92 ", i), s.rows(t, fmt.Sprintf("select why from sale.sale_check where sale_id = %d and why in ('needs_pharmacist', 'new_class_differs') order by why", i+1)), want)
	}
}

func TestAClassInTwoBillsAtOnce(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	p, answers := s.pinned(t, 1, fresh(1, "2000000000022").as("general", 11, stated)), make(chan string, 2)
	for i := range 2 {
		go func() { answers <- s.send(t, 1, event(i+1), fmt.Sprint(i+1), body(adds([]NewProduct{p}, p.of(1)))) }()
	}
	for range 2 {
		soon.From(t, "a bill", answers)
	}
	equal(t, "POS-03/S86 at once", s.classed(t, 1)+", "+s.classed(t, 2)+", "+s.rows(t, "select count(*) from catalog.till_product"), "drug general 11 06-01 02:59:30|, drug general 11 06-01 02:59:30|, 1")
}

func TestTheExampleOfAStatedClass(t *testing.T) {
	text, err := os.ReadFile("../../../test/cases/sent-bill.json")
	var file struct {
		NewProducts []NewProduct
		NewDrug     *SaidDrug

		NewDrugProof *ClassProof
		NewDrugHash  string
	}
	if err := errors.Join(err, json.Unmarshal(text, &file)); err != nil || file.NewDrug == nil || file.NewDrugProof == nil {
		t.Fatal(err)
	}
	p := file.NewProducts[0]
	if text := body(p); strings.Contains(text, "drug") {
		t.Errorf("POS-03/S78 a product of which nobody says it: %s", text)
	}
	p.Drug = file.NewDrug
	b, why := understand([]byte(body(adds([]NewProduct{p}, p.of(1)))))
	if why != "" || body(b.NewProducts[0].Drug) != `{"class":"dangerous","by":1,"at":"2026-12-01T10:14:30+07:00"}` {
		t.Errorf("POS-03/S77 the example: %q %s", why, body(b.NewProducts))
	}
	if _, why := understand([]byte(strings.Replace(body(b), `"by":1,"at":"2026-12-01T10:14:30`, `"why":1,"by":1,"at":"2026-12-01T10:14:30`, 1))); why != UnknownFields {
		t.Errorf("POS-03/S77 more than a server knows: %q", why)
	}
	s := setup(t)
	s.run(t, "update org.staff set license_no = 'สมมติ 1' where id = 1; insert into org.staff_shop (shop_id, staff_id, role, updated_at) values (1, 1, 'pharmacist', '2026-01-01Z')")
	b.SoldAt, b.NewProducts[0].Drug.Proof = "2026-12-01T10:15:00+07:00", file.NewDrugProof
	if _, why := understand([]byte(body(b))); why != "" {
		t.Errorf("POS-03/S94 the example: %q", why)
	}
	s.typed(t, pin{device: 1, event: file.NewDrugProof.Event, staff: 1, at: *file.NewDrug.At, result: "right", content: file.NewDrugProof.Content, hash: file.NewDrugHash})
	s.send(t, 1, event(1), "1", body(b))
	equal(t, "POS-03/S77 the example is taken", s.classed(t, 1), "drug dangerous 1 12-01 03:14:30|")
}
