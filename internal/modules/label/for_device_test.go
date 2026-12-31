package label

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const devices = `insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (2, 'A', 'สมมติ เครืออื่น', 2), (1, 'B', 'หลังร้าน', 1)`

var till = db.Actor{Shop: 1, Device: 1}

// set asks as a device that keeps the versions of kept. Every code of a product has to have its text in the answer, or in what the device has.
func (s *Service) set(t *testing.T, who db.Actor, kept labelapi.LabelSet) (out labelapi.LabelSet) {
	t.Helper()
	if err := dbtest.Within(t, "the labels of a device", func(ctx context.Context) (err error) {
		out, err = s.forDevice(ctx, who, &kept.TextsVersion, &kept.ProductsVersion)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	texts, products := out.Texts, out.Products
	if texts == nil {
		texts = kept.Texts
	}
	if products == nil {
		products = kept.Products
	}
	for _, p := range *products {
		for _, code := range slices.Concat(p.Labels, p.ToChoose) {
			if !slices.ContainsFunc(*texts, func(l labelapi.DrugLabel) bool { return l.Code == code }) {
				t.Errorf("OFF-01/S361 product %d has %s, and there is no text of it", p.Id, code)
			}
		}
	}
	return out
}

func said(p labelapi.LabelsOfProduct) string {
	why := ""
	if p.NoneBecause != nil {
		why = string(*p.NoneBecause)
	}
	return strings.Join(p.Labels, " ") + " | " + strings.Join(p.ToChoose, " ") + " | " + why
}

func TestLabelSet(t *testing.T) {
	s, d := setup(t)
	for _, in := range []string{`[["MADE-UP-1", 5, "mg"]]`, `[["MADE-UP-1", 10, "mg"]]`, `[["MADE-UP-2", 5, "mg"]]`} {
		product{kind: "drug", form: "tablet", route: "oral", in: in}.add(t, d)
	}
	exec(t, d, `insert into catalog.shop_product (shop_id, product_id, suspended, suspended_reason) values (1, 1, false, null), (1, 2, true, 'x')`)
	out := s.set(t, till, labelapi.LabelSet{})
	if len(*out.Products) != 1 || (*out.Products)[0].Id != 1 || said((*out.Products)[0]) != "L1 L2 | L4 | " || out.ShopId != 1 || out.DeviceId != 1 {
		t.Errorf("OFF-01/S360 the products: %+v", *out.Products)
	}
	if got := codes(*out.Texts); got != "L1 L2 L3 L4 L5 L6 L8 L9 M1 M2 N1 N2 N3 N4" {
		t.Errorf("OFF-01/S360 the texts, also of what nobody sells: %s", got)
	}
	one, err := s.ofProduct(t.Context(), owner, 1)
	if err != nil {
		t.Fatal(err)
	}
	for _, l := range slices.Concat(one.Labels, one.ToChoose) {
		if at := slices.IndexFunc(*out.Texts, func(o labelapi.DrugLabel) bool { return o.Code == l.Code }); !reflect.DeepEqual((*out.Texts)[at], l) || l.IsChecked {
			t.Errorf("OFF-01/S360 the text of %s: %+v, want %+v", l.Code, (*out.Texts)[at], l)
		}
	}
	if other := s.set(t, db.Actor{Shop: 2, Device: 2}, labelapi.LabelSet{}); len(*other.Products) != 0 || other.TextsVersion != out.TextsVersion {
		t.Errorf("OFF-01/S360 a shop of another group: %+v, and the texts are %q and %q", *other.Products, other.TextsVersion, out.TextsVersion)
	}
}

func TestLabelSetVersions(t *testing.T) {
	s, d := setup(t)
	for range 2 {
		product{kind: "drug", form: "tablet", route: "oral", in: `[["MADE-UP-1", 5, "mg"]]`}.add(t, d)
	}
	exec(t, d, "insert into catalog.shop_product (shop_id, product_id) values (1, 1)")
	kept := s.set(t, till, labelapi.LabelSet{})
	for _, step := range []struct {
		name, sql               string
		otherTexts, otherLabels bool
		want                    string // of the first product
	}{
		{"nothing", "select", false, false, "L1 L2 | L4 | "},
		{"a name", "update catalog.product set trade_name = 'Made-up New' where id = 1", false, false, "L1 L2 | L4 | "},
		{"sold in another shop of the group", "with s as (insert into org.shop (legal_entity_id, name) select legal_entity_id, 'สาขาอื่น' from org.shop where id = 1 returning id) insert into catalog.shop_product (shop_id, product_id) select id, 2 from s", false, false, "L1 L2 | L4 | "},
		{"a strength", "update catalog.product_ingredient set strength = 10 where product_id = 1", false, true, "L3 | L4 | "},
		{"a form", "update catalog.product set dosage_form = 'capsule' where id = 1", false, true, " |  | other_strength"},
		{"another ingredient", "update catalog.product_ingredient set ingredient_id = (select id from drugref.ingredient where code = 'MADE-UP-3') where product_id = 1", false, true, " |  | no_label"},
		{"all of it as before", "update catalog.product set dosage_form = 'tablet' where id = 1; update catalog.product_ingredient set strength = 5, ingredient_id = (select id from drugref.ingredient where code = 'MADE-UP-1') where product_id = 1", false, true, "L1 L2 | L4 | "},
		{"a route", "update catalog.product set route = 'vaginal' where id = 1", false, true, "L6 |  | "},
		{"the route from before", "update catalog.product set route = 'oral' where id = 1", false, true, "L1 L2 | L4 | "},
		{"sold now", "insert into catalog.shop_product (shop_id, product_id) values (1, 2)", false, true, "L1 L2 | L4 | "},
		{"suspended", "update catalog.shop_product set suspended = true, suspended_reason = 'x' where product_id = 2", false, true, "L1 L2 | L4 | "},
		{"a new text", "update drugref.label set how_to_use_th = 'ข้อความสมมติ' where name_th = 'ฉลากสมมติ L1'", true, false, "L1 L2 | L4 | "},
		{"withdrawn", "update drugref.content set withdrawn_at = now(), withdrawn_reason = 'สมมติ' where code = 'L2'", true, true, "L1 | L4 | "},
	} {
		exec(t, d, step.sql)
		now := s.set(t, till, kept)
		if (now.TextsVersion != kept.TextsVersion) != step.otherTexts || (now.Texts != nil) != step.otherTexts || (now.ProductsVersion != kept.ProductsVersion) != step.otherLabels || (now.Products != nil) != step.otherLabels {
			t.Errorf("OFF-01/S362 OFF-01/S363 %s: from %q and %q to %q and %q, with texts %t, with products %t", step.name, kept.TextsVersion, kept.ProductsVersion, now.TextsVersion, now.ProductsVersion, now.Texts != nil, now.Products != nil)
		}
		if now.Texts == nil {
			now.Texts = kept.Texts
		}
		if now.Products == nil {
			now.Products = kept.Products
		}
		if kept = now; said((*kept.Products)[0]) != step.want {
			t.Errorf("OFF-01/S363 %s: %q, want %q", step.name, said((*kept.Products)[0]), step.want)
		}
	}
	// A new revision for another strength. What it said before is not there any more.
	exec(t, d, addLabel, "L1", "tablet|oral|MADE-UP-1:20mg")
	exec(t, d, inUse)
	now := s.set(t, till, kept)
	if now.Texts == nil || now.Products == nil || said((*now.Products)[0]) != " | L4 | strength_not_compared" || strings.Count(codes(*now.Texts), "L1") != 1 || codes(*now.Texts) != "L1 L3 L4 L5 L6 L8 L9 M1 M2 N1 N2 N3 N4" {
		t.Errorf("OFF-01/S363 a new revision: %+v", now)
	}
}

func TestLabelSetIsOneView(t *testing.T) {
	s, d := setup(t)
	product{kind: "drug", form: "tablet", route: "oral", in: `[["MADE-UP-2", 5, "mg"]]`}.add(t, d)
	exec(t, d, "insert into catalog.shop_product (shop_id, product_id) values (1, 1)")
	exec(t, d, addLabel, "NEW", "tablet|oral|MADE-UP-2:5mg")
	// The label comes in use when the texts are read, and the products are not.
	var during labelapi.LabelSet
	if err := dbtest.Meanwhile(t, d.Owner, inUse+"; lock table catalog.product in access exclusive mode", func() (err error) {
		during, err = s.forDevice(t.Context(), till, nil, nil)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := said((*during.Products)[0]); got != " |  | no_label" || strings.Contains(codes(*during.Texts), "NEW") {
		t.Errorf("OFF-01/S362 all of it from before: %q, and the texts are of %s", got, codes(*during.Texts))
	}
	if after := s.set(t, till, during); after.Texts == nil || after.Products == nil || said((*after.Products)[0]) != "NEW |  | " {
		t.Errorf("OFF-01/S362 the next one: %+v", after)
	}
}

func TestOneLabelSetAtATime(t *testing.T) {
	s, d := setup(t)
	s.asking.Store(till.Device, true)
	_, err := s.forDevice(t.Context(), till, nil, nil)
	if p, ok := errors.AsType[*problem.Problem](err); !ok || p.Code != "labels_busy" || p.Kind != problem.TooMany || p.Wait <= 0 {
		t.Errorf("OFF-01/S365 asked twice at once: %v", err)
	}
	s.set(t, db.Actor{Shop: 1, Device: 3}, labelapi.LabelSet{})
	s.asking.Delete(till.Device)
	for range 2 {
		s.set(t, till, labelapi.LabelSet{})
	}
	exec(t, d, "update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'x' where id = 1")
	_, err = s.forDevice(t.Context(), till, nil, nil)
	if p, ok := errors.AsType[*problem.Problem](err); !ok || p.Code != "device_revoked" {
		t.Errorf("OFF-01/S364 revoked after somebody looked: %v", err)
	}
}

// A product for every formula of the real items. No text of the data stands here.
func TestLabelSetOfCentralItems(t *testing.T) {
	d := dbtest.NewWithCentralData(t)
	exec(t, d, `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a'); insert into org.shop (legal_entity_id, name) values (1, 'one');
		insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'); insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1);
		create table public.pick as select min(r.id) as revision, row_number() over (order by min(r.id)) as n from drugref.item i join drugref.item_revision r on r.id = i.current_revision_id join drugref.item_formula f on f.item_revision_id = r.id
			where i.level = 'product' and i.kind = 'drug' group by f.formula, case when f.formula is null then r.id % 100 end;
		insert into catalog.product (id, organization_id, trade_name, kind, kind_by, kind_at, needs_pharmacist, dosage_form, route, is_kit, has_ingredient, ingredients_complete) overriding system value
			select p.n, 1, 'Made-up ' || p.n, 'drug', 1, now(), true, r.dosage_form, r.route, r.is_kit, r.has_ingredient, r.ingredients_complete from public.pick p join drugref.item_revision r on r.id = p.revision;
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, n, 'เม็ด', 1, true from public.pick;
		insert into catalog.product_ingredient (organization_id, product_id, position, ingredient_id, substance_name, strength, strength_unit, per_amount, per_unit)
			select 1, p.n, i.position, i.ingredient_id, 'Made-up', i.strength, i.strength_unit, i.per_amount, i.per_unit from public.pick p join drugref.item_ingredient i on i.item_revision_id = p.revision;
		insert into catalog.shop_product (shop_id, product_id) select 1, n from public.pick`)
	at, drugs := db.New(d.App), drugref.New()
	s := New(at, catalog.New(at, drugs, func(context.Context, db.Reader, int64) (bool, error) { return false, nil }), drugs)
	out := s.set(t, till, labelapi.LabelSet{})
	texts, exact, whys := map[string]labelapi.DrugLabel{}, 0, map[string]int{}
	for _, l := range *out.Texts {
		texts[l.Code] = l
	}
	compare := func(p labelapi.LabelsOfProduct) {
		one, err := s.ofProduct(t.Context(), owner, p.Id)
		page := labelapi.LabelsOfProduct{Id: p.Id, LabelKey: p.LabelKey, Labels: []string{}, ToChoose: []string{}, NoneBecause: one.NoneBecause, Chosen: one.Chosen}
		for _, l := range one.Labels {
			page.Labels = append(page.Labels, l.Code)
		}
		for _, l := range one.ToChoose {
			page.ToChoose = append(page.ToChoose, l.Code)
		}
		if err != nil || !reflect.DeepEqual(p, page) {
			t.Errorf("OFF-01/S361 product %d: the device gets %s, and the page %s, %v", p.Id, said(p), said(page), err)
		}
		for _, l := range slices.Concat(one.Labels, one.ToChoose) {
			for n := range l.Lines {
				l.Lines[n].Phrase, l.Lines[n].Numbers = nil, nil // only for who may copy it (LBL-03/S84)
			}
			if !reflect.DeepEqual(texts[l.Code], l) {
				t.Errorf("OFF-01/S361 the text of %s is not that of the page", l.Code)
			}
		}
	}
	var wait sync.WaitGroup
	for some := range slices.Chunk(*out.Products, len(*out.Products)/4+1) { // one after the other takes too long
		wait.Go(func() {
			for _, p := range some {
				compare(p)
			}
		})
	}
	wait.Wait()
	for _, p := range *out.Products {
		if exact += len(p.Labels); p.NoneBecause != nil {
			whys[string(*p.NoneBecause)]++
		}
	}
	if exact == 0 || len(whys) < 5 {
		t.Errorf("OFF-01/S361 too little was compared: %d labels, %v", exact, whys)
	}
	t.Logf("%d products, %d labels, %v", len(*out.Products), exact, whys)
}
