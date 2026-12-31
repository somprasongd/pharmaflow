package label

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// Every drug and text here is made up. 1 is in shop 1, and 2 in a shop of another group. MADE-UP-4 was merged into MADE-UP-3.
const (
	people = `drop index org.organization_only_one; insert into org.organization (name) values ('group'), ('other group');
	insert into org.legal_entity (organization_id, name) values (1, 'a'), (2, 'b');
	insert into org.shop (legal_entity_id, name) values (1, 'one'), (2, 'two');
	insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ'), (2, 'สมมติ เครืออื่น');
	insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (2, 2, 'owner');
	insert into drugref.strength_unit (code) values ('g'), ('%');
	insert into drugref.dosage_form (code, name_th, route, area) values ('capsule', 'แคปซูล', 'oral', 'systemic'), ('liquid', 'ยาน้ำสมมติ', 'oral', 'systemic');
	insert into drugref.ingredient (code, name_en, merged_into_id, merged_release_id) select 'MADE-UP-4', 'Made-up D', id, 1 from drugref.ingredient where code = 'MADE-UP-3'`
	addLabel = `with c as (insert into drugref.content (code, kind) values ($1, 'label') on conflict (code) do update set kind = 'label' returning id),
	r as (insert into drugref.content_revision (content_id, kind, release_id, source) select c.id, 'label', 2, 'สมมติ' from c returning id),
	l as (insert into drugref.label (revision_id, name_th, form_th, strength_th, audience, has_unsourced, dose_source) select r.id, 'ฉลากสมมติ ' || $1, 'สมมติ', 'สมมติ', 'any', false, 'prescriber' from r returning revision_id)
	insert into drugref.label_target (revision_id, formula) select l.revision_id, $2 from l`
	// The last revision is the one in use. Another connection sees the row of the label only after that statement.
	inUse = `update drugref.content c set current_revision_id = (select max(r.id) from drugref.content_revision r where r.content_id = c.id) where c.kind = 'label'`
	// $4: [[code or null, strength, unit, per, per unit]], or null when the shop said that there is none.
	addProduct = `with p as (insert into catalog.product (organization_id, trade_name, kind, kind_by, kind_at, needs_pharmacist, dosage_form, route, is_kit, has_ingredient, ingredients_complete)
		select 1, 'Made-up', $1, case when $1::text is not null then 1 end, case when $1::text is not null then now() end, $1 is not distinct from 'drug', $2, $3, $5, $4::jsonb is not null, $6 returning id),
	u as (insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, p.id, 'เม็ด', 1, true from p),
	i as (insert into catalog.product_ingredient (organization_id, product_id, position, ingredient_id, substance_name, strength, strength_unit, per_amount, per_unit)
		select 1, p.id, x.n, g.id, 'Made-up ' || x.n, (x.v ->> 1)::numeric, x.v ->> 2, (x.v ->> 3)::numeric, x.v ->> 4 from p, jsonb_array_elements($4::jsonb) with ordinality x (v, n) left join drugref.ingredient g on g.code = x.v ->> 0)
	select id::text from p`
)

var (
	owner    = db.Actor{Shop: 1, Staff: 1}
	stranger = db.Actor{Shop: 2, Staff: 2}
)

func setup(t *testing.T) (*Service, dbtest.DB) {
	t.Helper()
	d := dbtest.New(t)
	exec(t, d, people+"; "+devices)
	for _, l := range [][2]string{
		{"L1", "tablet|oral|MADE-UP-1:5mg"}, {"L2", "tablet|oral|MADE-UP-1:5mg"}, {"L3", "tablet|oral|MADE-UP-1:10mg"}, {"L4", "tablet|oral|MADE-UP-1"},
		{"L5", "tablet|oral|MADE-UP-1:5mg+MADE-UP-2:10mg"}, {"L6", "tablet|vaginal|MADE-UP-1:5mg"}, {"L7", "tablet|oral|MADE-UP-1:5mg"}, {"L0", "capsule|oral|MADE-UP-2:5mg"},
		{"L8", "tablet|oral|MADE-UP-1:5mg"}, {"L8", "tablet|oral|MADE-UP-1:20mg"}, {"L9", "tablet|oral|MADE-UP-4:5mg"}, {"M1", "tablet|oral|MADE-UP-3:6mg"}, {"M2", "capsule|oral|MADE-UP-1:5mg"},
		{"N1", "liquid|oral|MADE-UP-1:25mg/mL"}, {"N2", "liquid|oral|MADE-UP-2:0.5%"}, {"N3", "liquid|oral|MADE-UP-1:25mg/mL+MADE-UP-2:5mg/mL"}, {"N4", "liquid|oral|MADE-UP-3"},
	} {
		exec(t, d, addLabel, l[0], l[1])
	}
	exec(t, d, inUse)
	exec(t, d, "update drugref.content set withdrawn_at = now(), withdrawn_reason = 'สมมติ' where code in ('L0', 'L7')")
	at, drugs := db.New(d.App), drugref.New()
	nothingMoved := func(context.Context, db.Reader, int64) (bool, error) { return false, nil }
	return New(at, catalog.New(at, drugs, nothingMoved), drugs), d
}

func exec(t *testing.T, d dbtest.DB, sql string, args ...any) {
	t.Helper()
	if err := dbtest.Exec(t, d.Owner, sql, args...); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

type product struct {
	kind, form, route any
	in                any
	isKit, isPartial  bool
}

func (p product) add(t *testing.T, d dbtest.DB) (id int64) {
	t.Helper()
	said := dbtest.Rows(t, d.Owner, addProduct, p.kind, p.form, p.route, p.in, p.isKit, !p.isPartial && p.in != nil)
	if _, err := fmt.Sscan(said, &id); err != nil {
		t.Fatal(err)
	}
	return id
}

func codes(all []labelapi.DrugLabel) string {
	var said []string
	for _, l := range all {
		said = append(said, l.Code)
	}
	return strings.Join(said, " ")
}

func TestLabelsOfAProduct(t *testing.T) {
	s, d := setup(t)
	tablet := func(in string) product { return product{kind: "drug", form: "tablet", route: "oral", in: in} }
	liquid := func(in string) product { return product{kind: "drug", form: "liquid", route: "oral", in: in} }
	const five = `[["MADE-UP-1", 5, "mg"]]`
	wanted := map[int64]string{} // of the whole shop at once
	for _, c := range []struct {
		name string
		product
		want string // those that fit | those to choose from | why none fits
	}{
		{"LBL-03/S1 all of them, and LBL-03/S6 not one that was withdrawn or that said it before", tablet(five), "L1 L2 | L4 | "},
		{"LBL-03/S1 in another unit", tablet(`[["MADE-UP-1", 0.005, "g"]]`), "L1 L2 | L4 | "},
		{"LBL-03/S1 without a kind", product{form: "tablet", route: "oral", in: five}, "L1 L2 | L4 | "},
		{"LBL-03/S6 the last revision", tablet(`[["MADE-UP-1", 20, "mg"]]`), "L8 | L4 | "},
		{"LBL-03/S3 a mixture, in any order", tablet(`[["MADE-UP-2", 10, "mg"], ["MADE-UP-1", 5, "mg"]]`), "L5 |  | "},
		{"LBL-03/S3 a mixture of which only the drugs have labels", tablet(`[["MADE-UP-1", 5, "mg"], ["MADE-UP-3", 5, "mg"]]`), " |  | no_label"},
		{"LBL-03/S3 another route", product{kind: "drug", form: "tablet", route: "vaginal", in: five}, "L6 |  | "},
		{"LBL-03/S3 another form", product{kind: "drug", form: "capsule", route: "oral", in: five}, "M2 |  | "},
		{"LBL-03/S3 LBL-03/S4 another strength", tablet(`[["MADE-UP-1", 7, "mg"]]`), " | L4 | strength_not_compared"},
		{"LBL-03/S4 an unknown strength", tablet(`[["MADE-UP-1", null, null]]`), " | L1 L2 L3 L4 L8 | strength_unknown"},
		{"LBL-03/S4 a mixture with one unknown strength", tablet(`[["MADE-UP-1", 5, "mg"], ["MADE-UP-2", null, null]]`), " | L5 | strength_unknown"},
		{"LBL-03/S4 LBL-03/S5 and the other one is not that of the label", tablet(`[["MADE-UP-1", 6, "mg"], ["MADE-UP-2", null, null]]`), " |  | other_strength"},
		{"LBL-03/S1 in 5 mL", liquid(`[["MADE-UP-1", 125, "mg", 5, "mL"]]`), "N1 |  | "},
		{"LBL-03/S5 only other strengths", liquid(`[["MADE-UP-1", 125, "mg", 10, "mL"]]`), " |  | other_strength"},
		{"LBL-03/S5 nobody said in how many mL", liquid(`[["MADE-UP-1", 125, "mg"]]`), " |  | strength_not_compared"},
		{"LBL-03/S5 a percentage", liquid(`[["MADE-UP-2", 5, "mg", 1, "mL"]]`), " |  | strength_not_compared"},
		{"LBL-03/S5 one cannot be compared and the other is another", liquid(`[["MADE-UP-1", 125, "mg"], ["MADE-UP-2", 6, "mg", 1, "mL"]]`), " |  | other_strength"},
		{"LBL-03/S5 one cannot be compared and the other is the same", liquid(`[["MADE-UP-1", 125, "mg"], ["MADE-UP-2", 5, "mg", 1, "mL"]]`), " |  | strength_not_compared"},
		{"LBL-03/S5 the label says no strength", liquid(`[["MADE-UP-3", 5, "mg", 1, "mL"]]`), " | N4 | strength_not_compared"},
		{"LBL-03/S5 no label in any strength", tablet(`[["MADE-UP-2", null, null]]`), " |  | no_label"},
		{"LBL-03/S5 LBL-03/S6 the only one of that strength was withdrawn", product{kind: "drug", form: "capsule", route: "oral", in: `[["MADE-UP-2", 6, "mg"]]`}, " |  | no_label"},
		{"LBL-03/S5 the shop said that there is no ingredient", product{form: "tablet", route: "oral"}, " |  | no_ingredient"},
		{"LBL-03/S7 the label has the number that was merged", tablet(`[["MADE-UP-3", 5, "mg"]]`), "L9 |  | "},
		{"LBL-03/S7 the product has it", tablet(`[["MADE-UP-4", 6, "mg"]]`), "M1 |  | "},
		{"LBL-03/S7 both have it", tablet(`[["MADE-UP-4", 5, "mg"]]`), "L9 |  | "},
		{"LBL-03/S5 no drug", product{kind: "supplement", form: "tablet", route: "oral", in: five}, " |  | not_drug"},
		{"LBL-03/S5 a kit", product{kind: "drug", form: "tablet", route: "oral", in: five, isKit: true}, " |  | kit"},
		{"LBL-03/S3 LBL-03/S5 not all that is in it", product{kind: "drug", form: "tablet", route: "oral", in: five, isPartial: true}, " |  | ingredients_unknown"},
		{"LBL-03/S3 LBL-03/S5 something that is not in the register", tablet(`[["MADE-UP-1", 5, "mg"], [null, 5, "mg"]]`), " |  | ingredients_unknown"},
		{"LBL-03/S5 no form", product{kind: "drug", route: "oral", in: five}, " |  | form_unknown"},
		{"LBL-03/S5 no route", product{kind: "drug", form: "tablet", in: five}, " |  | form_unknown"},
		{"LBL-03/S5 another route than those of labels", product{kind: "drug", form: "tablet", route: "other", in: five}, " |  | form_unknown"},
	} {
		id := c.add(t, d)
		wanted[id] = c.want
		all, err := s.ofProduct(t.Context(), owner, id)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		why := ""
		if all.NoneBecause != nil {
			why = string(*all.NoneBecause)
		}
		if got := codes(all.Labels) + " | " + codes(all.ToChoose) + " | " + why; got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
	exec(t, d, "insert into catalog.shop_product (shop_id, product_id) select 1, id from catalog.product")
	for _, p := range *s.set(t, till, labelapi.LabelSet{}).Products {
		if got := said(p); got != wanted[p.Id] {
			t.Errorf("OFF-01/S361 product %d: %q, want %q", p.Id, got, wanted[p.Id])
		}
		delete(wanted, p.Id)
	}
	if len(wanted) > 0 {
		t.Errorf("OFF-01/S360 the device does not get %v", wanted)
	}
}

func TestWhatALabelSays(t *testing.T) {
	s, d := setup(t)
	of := "(select current_revision_id from drugref.content where code = 'L6')"
	exec(t, d, `update drugref.label set audience = 'child', min_age_months = 24, max_age_months = 72, notice_th = 'ประกาศสมมติ', dose_source = 'document', has_unsourced = true, used_for_th = 'อาการสมมติ', how_to_use_th = E'วิธีสมมติ  1\nวิธีสมมติ 2', warnings_th = 'คำเตือนสมมติ' where revision_id = `+of+`;
		update drugref.label set dose_source = 'document' where name_th = 'ฉลากสมมติ L1';
		update drugref.content_revision set note_th = 'หมายเหตุสมมติ' where id = `+of+`;
		insert into drugref.content (code, kind) values ('PHR-1', 'phrase');
		insert into drugref.content_revision (content_id, kind, release_id, source) select id, 'phrase', 1, 'สมมติ' from drugref.content where code = 'PHR-1';
		insert into drugref.phrase (revision_id, part, text_th) select max(id), 'usage', 'ทุก {hours} ชั่วโมงสมมติ ครั้งละ {n} หน่วย' from drugref.content_revision;
		insert into drugref.label_line (revision_id, position, field, phrase_revision_id, numbers) select `+of+`, 2, 'dose', max(revision_id), '{"n": "½", "hours": "4–6"}' from drugref.phrase;
		insert into drugref.label_line (revision_id, position, field, text_th) values (`+of+`, 1, 'used_for', 'อาการสมมติ'), (`+of+`, 3, 'warning', 'คำเตือนสมมติ');
		insert into drugref.label_line (revision_id, position, field, text_th) select revision_id, 1, 'meal', 'มื้อสมมติ' from drugref.label where name_th = 'ฉลากสมมติ L1';
		insert into drugref.document (code, kind, title, url) values ('A', 'เอกสารสมมติ', 'สมมติ ก', 'https://a.test'), ('B', 'เอกสารสมมติ', 'สมมติ ข', 'https://b.test');
		insert into drugref.revision_document (revision_id, position, document_id, section) select `+of+`, case code when 'A' then 2 else 1 end, id, case code when 'A' then 'ข้อสมมติ' end from drugref.document`)
	for route, want := range map[string]string{
		"vaginal": `{"audience":"child","code":"L6","doseSource":"document","hasDose":true,"hasUnsourced":true,"howToUse":"วิธีสมมติ  1\nวิธีสมมติ 2","isChecked":false,"lines":[{"field":"used_for","text":"อาการสมมติ"},{"field":"dose","text":"ทุก 4–6 ชั่วโมงสมมติ ครั้งละ ½ หน่วย"},{"field":"warning","text":"คำเตือนสมมติ"}],` +
			`"maxAgeMonths":72,"minAgeMonths":24,"name":"ฉลากสมมติ L6","note":"หมายเหตุสมมติ","notice":"ประกาศสมมติ","release":2,"sources":[{"kind":"เอกสารสมมติ","section":null,"title":"สมมติ ข","url":"https://b.test"},{"kind":"เอกสารสมมติ","section":"ข้อสมมติ","title":"สมมติ ก","url":"https://a.test"}],"usedFor":"อาการสมมติ","warnings":"คำเตือนสมมติ"}`,
		"oral": `{"audience":"any","code":"L1","doseSource":"document","hasDose":false,"hasUnsourced":false,"howToUse":null,"isChecked":false,"lines":[{"field":"meal","text":"มื้อสมมติ"}],"maxAgeMonths":null,"minAgeMonths":null,"name":"ฉลากสมมติ L1","note":null,"notice":null,"release":2,"sources":[],"usedFor":null,"warnings":null}`,
	} {
		all, err := s.ofProduct(t.Context(), owner, product{kind: "drug", form: "tablet", route: route, in: `[["MADE-UP-1", 5, "mg"]]`}.add(t, d))
		if err != nil || len(all.Labels) == 0 {
			t.Fatalf("LBL-03/S2 %s: %+v %v", route, all, err)
		}
		// Whoever may copy it gets what the phrase is too, and a device what it always got.
		copied := strings.Replace(want, `{"field":"dose","text":`, `{"field":"dose","numbers":[{"mark":"hours","value":"4–6"},{"mark":"n","value":"½"}],"phrase":"PHR-1","text":`, 1)
		if got, err := json.Marshal(all.Labels[0]); err != nil || string(got) != copied {
			t.Errorf("LBL-03/S2 LBL-03/S84 %s: %s %v, want %s", route, got, err, copied)
		}
		kept := *s.set(t, till, labelapi.LabelSet{}).Texts
		at := slices.IndexFunc(kept, func(l labelapi.DrugLabel) bool { return l.Code == all.Labels[0].Code })
		if got, err := json.Marshal(kept[at]); err != nil || string(got) != want {
			t.Errorf("LBL-03/S84 a device gets %s: %s %v, want %s", route, got, err, want)
		}
	}
}

func TestLabelsOfAnotherGroup(t *testing.T) {
	s, d := setup(t)
	id := product{kind: "drug", form: "tablet", route: "oral", in: `[["MADE-UP-1", 5, "mg"]]`}.add(t, d)
	all, there := s.ofProduct(t.Context(), stranger, id)
	_, not := s.ofProduct(t.Context(), stranger, id+1)
	if there == nil || not == nil || there.Error() != not.Error() || len(all.Labels) > 0 {
		t.Errorf("LBL-03/S8 a product of others: %v %+v, none: %v", there, all, not)
	}
}
