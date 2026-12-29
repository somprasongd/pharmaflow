package label

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// Shops 1 and 3 are of one legal entity, and 4 is of another one of the same group. The pharmacist works in all of them. Each has a device, and sells the products 1 and 2, of 5 mg and 10 mg.
const branches = `insert into org.legal_entity (organization_id, name) values (1, 'c'); insert into org.shop (legal_entity_id, name) values (1, 'three'), (3, 'four');
	insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เภสัช', 'MADE-UP-5'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 3, 'pharmacist'), (3, 3, 'pharmacist'), (4, 3, 'pharmacist');
	insert into org.device (shop_id, code, name, created_by) values (3, 'A', 'สาขาสมมติ', 3), (4, 'A', 'อีกบริษัทสมมติ', 3)`

var (
	pharm, third, fourth = db.Actor{Shop: 1, Staff: 3}, db.Actor{Shop: 3, Staff: 3}, db.Actor{Shop: 4, Staff: 3}
	thirdTill, otherTill = db.Actor{Shop: 3, Device: 4}, db.Actor{Shop: 4, Device: 5}
)

func branched(t *testing.T) (*Service, dbtest.DB) {
	t.Helper()
	s, d := setup(t)
	exec(t, d, branches)
	for _, mg := range []string{"5", "10"} {
		product{kind: "drug", form: "tablet", route: "oral", in: `[["MADE-UP-1", ` + mg + `, "mg"]]`}.add(t, d)
	}
	exec(t, d, "insert into catalog.shop_product (shop_id, product_id) select s, p from unnest(array[1, 3, 4]) s, unnest(array[1, 2]) p")
	return s, d
}

func words(all []labelapi.ChosenLabel) string {
	var said []string
	for _, l := range all {
		one := string(l.Audience) + ":" + l.Code
		if l.Symptom != nil {
			one += ":" + *l.Symptom
		}
		said = append(said, one)
	}
	return strings.Join(said, " ")
}

// chosen is what may be used for a product, and what somebody has to choose again.
func (s *Service) chosen(t *testing.T, who db.Actor, id int64) string {
	t.Helper()
	all, err := s.ofProduct(t.Context(), who, id)
	if err != nil {
		t.Fatal(err)
	}
	return words(all.Chosen) + " | " + words(all.ToChooseAgain)
}

// onDevice is the same of a device, for the products 1 and 2.
func (s *Service) onDevice(t *testing.T, who db.Actor) string {
	t.Helper()
	var said []string
	for _, p := range *s.set(t, who, labelapi.LabelSet{}).Products {
		said = append(said, words(p.Chosen))
	}
	return strings.Join(said, " / ")
}

// pick chooses as somebody who has just looked. symptom and code "": none.
func (s *Service) pick(t *testing.T, who db.Actor, id int64, audience, symptom, code string) string {
	t.Helper()
	all, err := s.ofProduct(t.Context(), who, id)
	if err != nil {
		t.Fatal(err)
	}
	one := labelapi.LabelChoice{DrugKey: all.DrugKey, Audience: labelapi.LabelAudience(audience)}
	if symptom != "" {
		one.Symptom = &symptom
	}
	if code != "" {
		one.Code, one.Release = &code, releaseOf(all, code)
	}
	for _, c := range append(all.Chosen, all.ToChooseAgain...) {
		if c.Audience == one.Audience && (c.Symptom == nil) == (one.Symptom == nil) {
			one.Version = c.Version
		}
	}
	return refusal(s.choose(t.Context(), who, id, one))
}

// releaseOf is of a label on the page of a product. Nil: it is not there.
func releaseOf(page labelapi.ProductLabels, code string) *int32 {
	for _, l := range append(page.Labels, page.ToChoose...) {
		if l.Code == code {
			return &l.Release
		}
	}
	return nil
}

func refusal(err error) string {
	p, ok := errors.AsType[*problem.Problem](err)
	if !ok {
		return fmt.Sprint(err)
	}
	for _, f := range p.Fields {
		return p.Code + " " + f.Name
	}
	return p.Code
}

func again(t *testing.T, d dbtest.DB, who db.Actor) (ids []string) {
	t.Helper()
	if err := db.New(d.App).Read(t.Context(), who, func(ctx context.Context, r db.Reader) (err error) {
		ids, err = ToChooseAgain(ctx, r)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return ids
}

func TestChooseALabel(t *testing.T) {
	s, d := branched(t)
	exec(t, d, "update drugref.label set audience = 'adult' where name_th = 'ฉลากสมมติ L1'; update drugref.label set audience = 'child' where name_th = 'ฉลากสมมติ L2'")
	before := s.set(t, till, labelapi.LabelSet{})
	for _, c := range []struct {
		name                    string
		who                     db.Actor
		product                 int64
		audience, symptom, code string
		want, chosen            string // of product 1 afterwards, in shop 1
	}{
		{"LBL-03/S16 the first one", pharm, 1, "adult", "", "L1", "<nil>", "adult:L1 | "},
		{"LBL-03/S16 one for children, and LBL-03/S17 of a strength that nobody confirmed", pharm, 1, "child", "", "L4", "<nil>", "adult:L1 child:L4 | "},
		{"LBL-03/S16 in place of that", pharm, 1, "child", "", "L2", "<nil>", "adult:L1 child:L2 | "},
		{"LBL-03/S16 one for a symptom too", pharm, 1, "adult", " อาการสมมติ ", "L4", "<nil>", "adult:L1 child:L2 adult:L4:อาการสมมติ | "},
		{"LBL-03/S17 for another strength", pharm, 1, "any", "", "L3", "invalid code", "adult:L1 child:L2 adult:L4:อาการสมมติ | "},
		{"LBL-03/S17 withdrawn", pharm, 1, "any", "", "L7", "invalid code", "adult:L1 child:L2 adult:L4:อาการสมมติ | "},
		{"LBL-03/S17 for adults, to children", pharm, 1, "child", "", "L1", "invalid audience", "adult:L1 child:L2 adult:L4:อาการสมมติ | "},
		{"LBL-03/S17 for children, to adults", pharm, 1, "adult", "", "L2", "invalid audience", "adult:L1 child:L2 adult:L4:อาการสมมติ | "},
		{"LBL-03/S17 too long", pharm, 1, "any", strings.Repeat("ก", 61), "L4", "invalid symptom", "adult:L1 child:L2 adult:L4:อาการสมมติ | "},
		{"LBL-03/S34 a symptom of only marks", pharm, 1, "any", "-", "L4", "invalid symptom", "adult:L1 child:L2 adult:L4:อาการสมมติ | "},
		{"LBL-03/S34 of only spaces", pharm, 1, "any", " ", "L4", "invalid symptom", "adult:L1 child:L2 adult:L4:อาการสมมติ | "},
		{"LBL-03/S34 and to stop", pharm, 1, "adult", "–", "", "invalid symptom", "adult:L1 child:L2 adult:L4:อาการสมมติ | "},
		{"LBL-03/S34 no audience", pharm, 1, "all", "", "L4", "invalid audience", "adult:L1 child:L2 adult:L4:อาการสมมติ | "},
		{"LBL-03/S17 the owner is no pharmacist", owner, 1, "any", "", "L4", "forbidden", "adult:L1 child:L2 adult:L4:อาการสมมติ | "},
		{"LBL-03/S16 no longer for the symptom", pharm, 1, "adult", "อาการสมมติ", "", "<nil>", "adult:L1 child:L2 | "},
		{"LBL-03/S18 of the other product", third, 2, "any", "", "L3", "<nil>", "adult:L1 child:L2 | "},
		{"LBL-03/S18 of another legal entity", fourth, 1, "any", "", "L4", "<nil>", "adult:L1 child:L2 | "},
		{"LBL-03/S18 which stops only its own", fourth, 1, "child", "", "", "<nil>", "adult:L1 child:L2 | "},
	} {
		if got := s.pick(t, c.who, c.product, c.audience, c.symptom, c.code); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
		if got := s.chosen(t, pharm, 1); got != c.chosen {
			t.Errorf("%s: %q, want %q", c.name, got, c.chosen)
		}
	}
	for who, want := range map[db.Actor]string{till: "adult:L1 child:L2 / any:L3", thirdTill: "adult:L1 child:L2 / any:L3", otherTill: "any:L4 / "} {
		if got := s.onDevice(t, who); got != want {
			t.Errorf("LBL-03/S18 OFF-01/S380 shop %d gets %q, want %q", who.Shop, got, want)
		}
	}
	after := s.set(t, till, before)
	if after.Texts != nil || after.Products == nil || said((*after.Products)[0]) != said((*before.Products)[0]) {
		t.Errorf("OFF-01/S380 only the products are new, and the lists of them are the same: %+v", after)
	}
	const trail = "select staff_id || ' ' || action || ' ' || change || ' ' || coalesce(after ->> 'code', before ->> 'code') || ' ' || (coalesce(before::text, '') || coalesce(after::text, '') like '%อาการ%') from platform.audit_log where entity = 'label.product_label' order by id"
	log := dbtest.Rows(t, d.Owner, trail)
	if n := strings.Count(log, "\n") + 1; n != 7 || !strings.Contains(log, "3 label.chosen insert L1 false") || !strings.Contains(log, "3 label.choice_ended update L4 false") {
		t.Errorf("LBL-03/S16 %d entries: %s", n, log)
	}
	if got := s.pick(t, pharm, 1, "adult", "", "L1"); got != "<nil>" || dbtest.Rows(t, d.Owner, trail) != log {
		t.Errorf("LBL-03/S16 the same once more: %s", got)
	}
	for _, action := range []string{labelChosen, labelNotInUse} {
		if Sentences[action] == "" {
			t.Errorf("LBL-03/S16 nothing says what %s is", action)
		}
	}
}

func TestChooseAgain(t *testing.T) {
	s, d := branched(t)
	for _, who := range []db.Actor{pharm, fourth} {
		for id, code := range map[int64]string{1: "L1", 2: "L3"} {
			if got := s.pick(t, who, id, "any", "", code); got != "<nil>" {
				t.Fatal(got)
			}
		}
	}
	told := func() { // as the module of the products does
		t.Helper()
		if err := db.New(d.App).Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error { return DrugChanged(ctx, tx, 1) }); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []struct {
		name, sql string
		isTold    bool
		want      string // of product 1
		ids       string // to choose again
	}{
		{"LBL-03/S19 only a name", "update catalog.product set trade_name = 'Made-up New'", false, "any:L1 | ", "[]"},
		{"LBL-03/S20 a new revision", "", false, "any:L1 | ", "[]"},
		{"LBL-03/S19 another strength, also when nobody told it", "update catalog.product_ingredient set strength = 20 where product_id = 1", false, " | any:L1", "[1]"},
		{"LBL-03/S19 changed back", "update catalog.product_ingredient set strength = 5 where product_id = 1", true, " | any:L1", "[1]"},
		{"LBL-03/S20 withdrawn", "update drugref.content set withdrawn_at = now(), withdrawn_reason = 'สมมติ' where code = 'L3'", false, " | any:L1", "[1 2]"},
		{"LBL-03/S21 not sold here", "update catalog.shop_product set suspended = true, suspended_reason = 'x' where product_id = 2", false, " | any:L1", "[1]"},
	} {
		if c.sql == "" {
			exec(t, d, addLabel, "L1", "tablet|oral|MADE-UP-1:5mg")
			c.sql = inUse
		}
		if exec(t, d, c.sql); c.isTold {
			told()
		}
		for _, who := range []db.Actor{pharm, third, fourth} {
			if got, ids := s.chosen(t, who, 1), fmt.Sprint(again(t, d, who)); got != c.want || ids != c.ids {
				t.Errorf("%s, in shop %d: %q and %s, want %q and %s", c.name, who.Shop, got, ids, c.want, c.ids)
			}
		}
	}
	if got := s.onDevice(t, till); got != "" {
		t.Errorf("OFF-01/S380 the device gets %q", got)
	}
	old, code := "made up", "L1"
	if got := refusal(s.choose(t.Context(), pharm, 1, labelapi.LabelChoice{DrugKey: old, Audience: "any", Code: &code})); got != "drug_changed" {
		t.Errorf("LBL-03/S17 it is another drug than the one that somebody looked at: %s", got)
	}
	if got := s.pick(t, pharm, 1, "any", "", "L1") + " " + s.chosen(t, third, 1) + fmt.Sprint(again(t, d, third), again(t, d, fourth)); got != "<nil> any:L1 | [] [1]" {
		t.Errorf("LBL-03/S19 LBL-03/S21 chosen again: %s", got)
	}
	exec(t, d, addLabel, "L1", "tablet|oral|MADE-UP-2:5mg")
	exec(t, d, inUse)
	if got := s.chosen(t, pharm, 1); got != " | any:L1" {
		t.Errorf("LBL-03/S20 the new revision is for another drug: %q", got)
	}
}

func TestNewRevisionOfAChosenLabel(t *testing.T) {
	s, d := branched(t)
	exec(t, d, "update catalog.product_ingredient set strength = null, strength_unit = null where product_id = 1") // so any label for the ingredient may be chosen
	// revised publishes L1 as it is, and then with what one test changes.
	revised := func(sql string) {
		t.Helper()
		exec(t, d, addLabel, "L1", "tablet|oral|MADE-UP-1:5mg")
		if sql != "" {
			exec(t, d, strings.ReplaceAll(sql, "$last", "(select max(revision_id) from drugref.label)"))
		}
		exec(t, d, inUse)
	}
	choose := func() {
		t.Helper()
		for _, who := range []db.Actor{pharm, fourth} {
			if got := s.pick(t, who, 1, "child", "", "L1"); got != "<nil>" {
				t.Fatal(got)
			}
		}
	}
	for _, c := range []struct {
		name, sql string
		isUsed    bool
	}{
		{"LBL-03/S22 only its words", "update drugref.label set name_th = 'ฉลากสมมติใหม่', warnings_th = 'คำเตือนสมมติใหม่', dose_source = 'document' where revision_id = $last", true},
		{"LBL-03/S22 another strength", "update drugref.label_target set formula = 'tablet|oral|MADE-UP-1:10mg' where revision_id = $last", false},
		{"LBL-03/S22 one more strength", "insert into drugref.label_target (revision_id, formula) values ($last, 'tablet|oral|MADE-UP-1:10mg')", false},
		{"LBL-03/S22 the strength in words", "update drugref.label set strength_th = 'สมมติ 2' where revision_id = $last", false},
		{"LBL-03/S22 for adults now", "update drugref.label set audience = 'adult' where revision_id = $last", false},
		{"LBL-03/S22 from an age", "update drugref.label set min_age_months = 24 where revision_id = $last", false},
		{"LBL-03/S22 below an age", "update drugref.label set max_age_months = 24 where revision_id = $last", false},
	} {
		revised("")
		choose()
		revised(c.sql)
		want, ids := " | child:L1", "[1]"
		if c.isUsed {
			want, ids = "child:L1 | ", "[]"
		}
		for _, who := range []db.Actor{pharm, third, fourth} {
			if got, now := s.chosen(t, who, 1), fmt.Sprint(again(t, d, who)); got != want || now != ids {
				t.Errorf("%s, in shop %d: %q and %s, want %q and %s", c.name, who.Shop, got, now, want, ids)
			}
		}
	}
}

func TestTwoPeopleChoose(t *testing.T) {
	s, d := branched(t)
	page, err := s.ofProduct(t.Context(), pharm, 1)
	if err != nil {
		t.Fatal(err)
	}
	// Every one has looked at the version that it says.
	for _, c := range []struct {
		name, code    string // no code: stops
		version       int32
		want, current string
	}{
		{"LBL-03/S24 the first", "L1", 0, "<nil>", "any:L1 1"},
		{"LBL-03/S24 another one who saw none", "L2", 0, "changed", "any:L1 1"},
		{"LBL-03/S24 the same once more, as after a lost answer", "L1", 0, "<nil>", "any:L1 1"},
		{"LBL-03/S24 who saw the first", "L2", 1, "<nil>", "any:L2 2"},
		{"LBL-03/S24 who stops the one before", "", 1, "changed", "any:L2 2"},
		{"LBL-03/S24 who stops this one", "", 2, "<nil>", ""},
		{"LBL-03/S24 it was stopped already", "", 2, "<nil>", ""},
		{"LBL-03/S24 who still sees it", "L1", 2, "changed", ""},
		{"LBL-03/S24 chosen anew", "L2", 0, "<nil>", "any:L2 4"},
		{"LBL-03/S24 who saw it before it was stopped", "L1", 2, "changed", "any:L2 4"},
	} {
		one := labelapi.LabelChoice{DrugKey: page.DrugKey, Audience: "any", Version: c.version}
		if c.code != "" {
			one.Code, one.Release = &c.code, releaseOf(page, c.code)
		}
		got := refusal(s.choose(t.Context(), third, 1, one))
		all, err := s.ofProduct(t.Context(), pharm, 1)
		if err != nil {
			t.Fatal(err)
		}
		current := words(all.Chosen)
		if current != "" {
			current += fmt.Sprint(" ", all.Chosen[0].Version)
		}
		if got != c.want || current != c.current {
			t.Errorf("%s: %s and %q, want %s and %q", c.name, got, current, c.want, c.current)
		}
	}
	if got := dbtest.Rows(t, d.Owner, "select count(*)::text from platform.audit_log where entity = 'label.product_label'"); got != "4" {
		t.Errorf("LBL-03/S24 %s entries", got)
	}
}

func TestLabelThatSomebodySaw(t *testing.T) {
	s, d := branched(t)
	page, err := s.ofProduct(t.Context(), pharm, 1)
	if err != nil {
		t.Fatal(err)
	}
	choose := func(code string, release *int32) string {
		t.Helper()
		return refusal(s.choose(t.Context(), pharm, 1, labelapi.LabelChoice{DrugKey: page.DrugKey, Audience: "any", Code: &code, Release: release}))
	}
	if got := choose("L1", nil); got != "invalid release" {
		t.Errorf("LBL-03/S35 it does not say which one: %s", got)
	}
	// Only its words are new, so for whoever chose it before it stays in use.
	exec(t, d, addLabel, "L1", "tablet|oral|MADE-UP-1:5mg")
	exec(t, d, `with v as (insert into drugref.release (version) values (900) returning id), r as (update drugref.content_revision set release_id = (select id from v) where id = (select max(revision_id) from drugref.label) returning id)
		update drugref.label set warnings_th = 'คำเตือนสมมติใหม่' where revision_id = (select id from r)`)
	exec(t, d, inUse)
	if got := choose("L1", releaseOf(page, "L1")) + " " + s.chosen(t, pharm, 1); got != "label_changed  | " {
		t.Errorf("LBL-03/S35 the page is from before: %s", got)
	}
	if got := s.pick(t, pharm, 2, "any", "", "L3") + " " + choose("L2", releaseOf(page, "L2")) + " " + s.chosen(t, pharm, 1); got != "<nil> <nil> any:L2 | " {
		t.Errorf("LBL-03/S35 of the other labels nothing is new: %s", got)
	}
	if got := s.pick(t, pharm, 1, "any", "", "L1") + " " + s.chosen(t, third, 1); got != "<nil> any:L1 | " {
		t.Errorf("LBL-03/S35 looked again: %s", got)
	}
}
