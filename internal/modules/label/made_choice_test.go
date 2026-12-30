package label

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// seen is what a person sees of what was chosen for a product, each on a line.
func (s *Service) seen(t *testing.T, who db.Actor, product int64) string {
	t.Helper()
	var said []string
	for _, c := range s.page(t, who, product).Choices {
		one := []string{string(c.Audience), c.Code, "no name", "nobody known", "in use"}
		if c.Symptom != nil {
			one[0] += ":" + *c.Symptom
		}
		if c.Name != nil {
			one[2] = *c.Name
		}
		if c.ChosenBy != nil {
			one[3] = *c.ChosenBy
		}
		if c.Stopped != nil {
			one[4] = string(*c.Stopped)
		}
		if ago := time.Since(c.ChosenAt); ago < -time.Minute || ago > 10*time.Minute {
			t.Errorf("LBL-03/S50 %v was chosen at %v", one, c.ChosenAt)
		}
		said = append(said, strings.Join(one, ", "))
	}
	return strings.Join(said, "\n")
}

func TestWhoChoseAndWhyItStopped(t *testing.T) {
	s, d := branched(t)
	exec(t, d, `insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ สาขาอื่น', 'MADE-UP-6'); insert into org.staff_shop (shop_id, staff_id, role) values (3, 4, 'pharmacist')`)
	exec(t, d, addPhrase, "PHR-1", "ข้อความสมมติ")
	exec(t, d, newestPhrase)
	phrase, text := "PHR-1", ownText("ฉลากสมมติ")
	text.Lines = append(text.Lines, labelapi.OwnLine{Field: "warning", Text: "ข้อความสมมติ", Phrase: &phrase, Numbers: []labelapi.OwnNumber{}})
	if err := s.write(t.Context(), pharm, true, 1, labelapi.OwnLabelWritten{DrugKey: s.page(t, pharm, 1).DrugKey, Text: text}); err != nil {
		t.Fatal(err)
	}
	away := db.Actor{Shop: 3, Staff: 4}
	for _, c := range []struct {
		who                     db.Actor
		product                 int64
		audience, symptom, code string
	}{{pharm, 1, "any", "", "OWN-1"}, {pharm, 1, "adult", "", "L1"}, {away, 1, "child", "", "L4"}, {away, 2, "any", "อาการสมมติ", "L3"}} {
		if got := s.pick(t, c.who, c.product, c.audience, c.symptom, c.code); got != "<nil>" {
			t.Fatal(c, got)
		}
	}
	is := func(name string, who db.Actor, product int64, want ...string) {
		t.Helper()
		if got := s.seen(t, who, product); got != strings.Join(want, "\n") {
			t.Errorf("%s:\n%s\nwant\n%s", name, got, strings.Join(want, "\n"))
		}
	}
	is("LBL-03/S50 who chose what", pharm, 1, "adult, L1, ฉลากสมมติ L1, สมมติ เภสัช, in use", "any, OWN-1, ฉลากร้านสมมติ, สมมติ เภสัช, in use", "child, L4, ฉลากสมมติ L4, nobody known, in use")
	is("LBL-03/S50 of the other product", pharm, 2, "any:อาการสมมติ, L3, ฉลากสมมติ L3, nobody known, in use")
	is("LBL-03/S50 in the shop of who chose", third, 2, "any:อาการสมมติ, L3, ฉลากสมมติ L3, สมมติ สาขาอื่น, in use")
	is("LBL-03/S50 nothing in another legal entity", fourth, 1)

	exec(t, d, addPhrase, "PHR-1", "ข้อความสมมติใหม่")
	exec(t, d, "update drugref.content set withdrawn_at = now(), withdrawn_reason = 'สมมติ' where code in ('PHR-1', 'L4')")
	exec(t, d, "update drugref.label set min_age_months = 24 where name_th = 'ฉลากสมมติ L1'")
	is("LBL-03/S52 each for its own reason", pharm, 1, "adult, L1, no name, สมมติ เภสัช, label_changed", "any, OWN-1, no name, สมมติ เภสัช, phrase_withdrawn", "child, L4, no name, nobody known, label_gone")
	is("LBL-03/S52 the other product goes on", pharm, 2, "any:อาการสมมติ, L3, ฉลากสมมติ L3, nobody known, in use")
	exec(t, d, "update catalog.product_ingredient set strength = 20 where product_id = 2")
	is("LBL-03/S52 another strength", pharm, 2, "any:อาการสมมติ, L3, ฉลากสมมติ L3, nobody known, drug_changed")

	if got := s.pick(t, pharm, 1, "adult", "", "L2"); got != "<nil>" {
		t.Fatal(got)
	}
	is("LBL-03/S52 chosen again, and the ones in use come first", pharm, 1, "adult, L2, ฉลากสมมติ L2, สมมติ เภสัช, in use", "any, OWN-1, no name, สมมติ เภสัช, phrase_withdrawn", "child, L4, no name, nobody known, label_gone")
	set, err := json.Marshal(s.set(t, till, labelapi.LabelSet{}).Products)
	if err != nil {
		t.Fatal(err)
	}
	for _, never := range []string{"สมมติ เภสัช", "chosenAt", "chosenBy", "stopped", "choices"} {
		if strings.Contains(string(set), never) || !strings.Contains(string(set), `"code":"L2"`) {
			t.Errorf("LBL-03/S58 the device gets %s: %s", never, set)
		}
	}
}

// The key of the drug is the same for another name of a product whose strengths are all known.
func TestProductThatSomebodySaw(t *testing.T) {
	s, d := branched(t)
	exec(t, d, "update catalog.product set version = 7 where id = 1")
	all := s.page(t, pharm, 1)
	code, saw := "L1", all.ForVersion
	choose := func(version *int32, code *string, of int32) string {
		return fmt.Sprint(s.choose(t.Context(), pharm, 1, labelapi.LabelChoice{DrugKey: all.DrugKey, ForVersion: version, Code: code, Release: releaseOf(all, "L1"), Audience: "adult", Version: of}))
	}
	exec(t, d, "update catalog.product set trade_name = 'สมมติ ชื่อใหม่', version = 8 where id = 1")
	if got := choose(&saw, &code, 0); saw != 7 || got != fmt.Sprint(errDrugChanged) || s.seen(t, pharm, 1) != "" {
		t.Errorf("LBL-03/S59 chosen for version %d: %s, and now %s", saw, got, s.seen(t, pharm, 1))
	}
	now := s.page(t, pharm, 1)
	if got := choose(&now.ForVersion, &code, 0); got != "<nil>" || now.DrugKey != all.DrugKey {
		t.Error("LBL-03/S59 not chosen for the version of now:", got)
	}
	if got := choose(&saw, nil, 1); got != "<nil>" || s.seen(t, pharm, 1) != "" {
		t.Error("LBL-03/S59 not stopped:", got)
	}
}
