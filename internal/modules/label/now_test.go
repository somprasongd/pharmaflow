package label

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func TestLabelsNow(t *testing.T) {
	s, d := branched(t) // product 1 with 5 mg, and 2 with 10 mg
	now := func(who db.Actor, products ...int64) string {
		t.Helper()
		all, said := asks(t, d, who, func(ctx context.Context, r db.Reader) (map[int64]InUse, error) { return Now(ctx, r, s.goods, products) }), ""
		for _, id := range slices.Sorted(maps.Keys(all)) {
			chosen := []string{}
			for _, c := range all[id].Chosen {
				chosen = append(chosen, c.Code)
			}
			said += fmt.Sprintf("%d: %v chosen %v. ", id, slices.Sorted(maps.Keys(all[id].Texts)), chosen)
			if all[id].IsToChooseAgain {
				said += "To choose again. "
			}
		}
		return said
	}
	check := func(scenario, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("LBL-04/S36 %s: %s, want %s", scenario, got, want)
		}
	}
	check("no product", now(owner), "")
	check("nobody chose", now(owner, 2, 1), "1: [L1 L2 L4] chosen []. 2: [L3 L4] chosen []. ")
	if got := s.pick(t, pharm, 1, "any", "", "L4"); got != "<nil>" {
		t.Fatal(got)
	}
	exec(t, d, "update drugref.content set withdrawn_at = now(), withdrawn_reason = 'สมมติ' where code = 'L2'")
	check("one chosen and one withdrawn", now(owner, 1), "1: [L1 L4] chosen [L4]. ")
	check("the shop of another legal entity chose nothing", now(fourth, 1), "1: [L1 L4] chosen []. ")

	text := ownText("ข้อความสมมติ")
	text.Lines = append(text.Lines, labelapi.OwnLine{Field: "dose", Text: "อีกบรรทัดสมมติ", Numbers: []labelapi.OwnNumber{}})
	if err := s.write(t.Context(), pharm, true, 1, labelapi.OwnLabelWritten{DrugKey: s.page(t, pharm, 1).DrugKey, Text: text}); err != nil {
		t.Fatal(err)
	}
	check("one of the shop", now(owner, 1), "1: [L1 L4 OWN-1] chosen [L4]. ")
	its := asks(t, d, owner, func(ctx context.Context, r db.Reader) (map[int64]InUse, error) {
		return Now(ctx, r, s.goods, []int64{1})
	})
	check("its words", fmt.Sprint(its[1].Texts["OWN-1"]), "map[dose:ข้อความสมมติ อีกบรรทัดสมมติ]")
	if got := s.pick(t, pharm, 2, "child", "อาการสมมติ", "L4"); got != "<nil>" {
		t.Fatal(got)
	}
	exec(t, d, "update drugref.label set min_age_months = 24, max_age_months = 144, audience = 'child' where name_th = 'ฉลากสมมติ L4'")
	check("what was chosen is for others now", now(owner, 1, 2), "1: [L1 L4 OWN-1] chosen []. To choose again. 2: [L3 L4] chosen []. To choose again. ")
	if got := s.pick(t, pharm, 2, "child", "อาการสมมติ", "L4"); got != "<nil>" {
		t.Fatal(got)
	}
	its = asks(t, d, owner, func(ctx context.Context, r db.Reader) (map[int64]InUse, error) {
		return Now(ctx, r, s.goods, []int64{2})
	})
	c := its[2].Chosen[0]
	check("for whom", fmt.Sprintf("%s %s %s %v %d %d", c.Code, c.For, c.Of, c.IsForSymptom, *c.From, *c.Below), "L4 child child true 24 144")
	exec(t, d, "delete from label.product_label where product_id = 1; insert into label.drug_change (organization_id, product_id, created_by) values (1, 1, 1)")
	check("one of the shop for what the drug was", now(owner, 1), "1: [L1 L4] chosen []. To choose again. ")
	exec(t, d, "update catalog.shop_product set suspended = true, suspended_reason = 'x' where product_id = 1")
	check("not sold", now(owner, 1, 2), "2: [L3 L4] chosen [L4]. ")
}

func TestAnotherLabelChosen(t *testing.T) {
	usual := func(code, whom string) Chosen { return Chosen{Code: code, For: whom, Of: "any"} }
	forSymptom, forBig, ofAdults, ofBabies := usual("B", "any"), usual("B", "any"), usual("B", "any"), usual("B", "any")
	forSymptom.IsForSymptom, forBig.From, ofAdults.Of, ofBabies.Below = true, new(int32(100)), "adult", new(int32(24))
	its := usual("A", "any")
	its.IsForSymptom = true
	// A label A was printed. For an adult of 30, a child of 5, and when nobody knows the age.
	for what, c := range map[string]struct {
		chosen []Chosen
		want   string
	}{
		"nothing":                               {nil, "false false false"},
		"for anybody":                           {[]Chosen{usual("B", "any")}, "true true true"},
		"for adults":                            {[]Chosen{usual("B", "adult")}, "true false false"},
		"for children":                          {[]Chosen{usual("B", "child")}, "false true false"},
		"only for a symptom":                    {[]Chosen{forSymptom}, "false false false"},
		"this one for anybody":                  {[]Chosen{usual("A", "any"), forSymptom}, "false false false"},
		"this one for adults, and for children": {[]Chosen{usual("A", "adult"), usual("B", "child")}, "false true false"},
		"this one for adults, and for anybody":  {[]Chosen{usual("A", "adult"), usual("B", "any")}, "false true false"},
		"for anybody, and this one for adults":  {[]Chosen{usual("B", "any"), usual("A", "adult")}, "false true false"},
		"this one for a symptom too":            {[]Chosen{usual("B", "any"), its}, "false false false"},
		"one that is for older ones":            {[]Chosen{forBig}, "true false true"},
		"one that is for younger ones":          {[]Chosen{ofBabies}, "false false true"},
		"one that says for adults":              {[]Chosen{ofAdults}, "true false true"},
		"nothing usual, and this one":           {[]Chosen{its}, "false false false"},
	} {
		now := InUse{Chosen: c.chosen}
		if got := fmt.Sprint(now.IsOtherChosen("A", new(int32(30)), nil), now.IsOtherChosen("A", new(int32(5)), new(int32(6))), now.IsOtherChosen("A", nil, nil)); got != c.want {
			t.Errorf("LBL-04/S36 chosen %s: %s, want %s", what, got, c.want)
		}
	}
	// Of 11 years and some months, of 12 years, and of some months.
	now := InUse{Chosen: []Chosen{usual("B", "child")}}
	if got := fmt.Sprint(now.IsOtherChosen("A", new(int32(11)), nil), now.IsOtherChosen("A", new(int32(12)), nil), now.IsOtherChosen("A", nil, new(int32(3)))); got != "true false true" {
		t.Errorf("LBL-04/S36 until when somebody is a child: %s", got)
	}
	// Of 11 years, and nobody knows how many months: it may be for them.
	now.Chosen[0].From, now.Chosen[0].Below = new(int32(138)), new(int32(140))
	if !now.IsOtherChosen("A", new(int32(11)), nil) {
		t.Error("LBL-04/S36 one that may be for them")
	}
	ofBabies.Of, ofBabies.Below = "child", nil
	if now.Chosen = []Chosen{ofBabies}; now.IsOtherChosen("A", new(int32(30)), nil) {
		t.Error("LBL-04/S36 one that says for children, to an adult")
	}
}
