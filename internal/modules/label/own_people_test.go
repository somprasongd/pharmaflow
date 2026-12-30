package label

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// other is a second pharmacist of the shop, whom the third shop does not know.
var other = db.Actor{Shop: 1, Staff: 4}

const secondPharmacist = `insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ คนที่สอง', 'MADE-UP-6'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 4, 'pharmacist')`

// people is who did what with each label: ended by, and for each revision written by and decided by. ? for a name that nobody knows here, and - for nothing.
func (s *Service) people(t *testing.T, who db.Actor, product int64) string {
	t.Helper()
	name := func(isThere bool, one *string) string {
		if !isThere && one == nil {
			return "-"
		} else if one == nil {
			return "?"
		}
		return strings.TrimPrefix(*one, "สมมติ ")
	}
	var said []string
	page := s.page(t, who, product)
	for _, l := range append(page.Own, page.Ended...) {
		one := fmt.Sprint(l.Id, " ", name(l.EndedAt != nil, l.EndedBy))
		for _, v := range l.Revisions {
			one += fmt.Sprint(" ", v.Number, ":", name(true, v.WrittenBy), "/", name(v.DecidedAt != nil, v.DecidedBy))
		}
		said = append(said, one)
	}
	return strings.Join(said, ", ")
}

func TestWhoDidWhatWithOwnLabels(t *testing.T) {
	s, d := branched(t)
	exec(t, d, secondPharmacist)
	exec(t, d, "update org.staff set name = 'สมมติ เจ้าของ' where id = $1", owner.Staff)
	why := "เหตุผลสมมติ"
	for _, line := range []string{"หนึ่ง", "สอง"} {
		if err := s.write(t.Context(), owner, false, 1, labelapi.OwnLabelWritten{DrugKey: s.page(t, pharm, 1).DrugKey, Text: ownText(line)}); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.write(t.Context(), pharm, true, 2, labelapi.OwnLabelWritten{DrugKey: s.page(t, pharm, 2).DrugKey, Text: ownText("ของอีกสินค้า")}); err != nil {
		t.Fatal(err)
	}
	for _, one := range []labelapi.OwnLabelDecision{{Id: 1, Version: 1, Decision: labelapi.Accept}, {Id: 2, Version: 1, Decision: labelapi.Refuse, Reason: &why}, {Id: 2, Version: 2, Decision: labelapi.End}} {
		who := other
		if one.Decision == labelapi.End {
			who = pharm
		}
		if err := s.decide(t.Context(), who, 1, one); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []struct {
		who     db.Actor
		product int64
		want    string
	}{
		{pharm, 1, "1 - 1:เจ้าของ/คนที่สอง, 2 เภสัช 1:เจ้าของ/คนที่สอง"},
		{third, 1, "1 - 1:?/?, 2 เภสัช 1:?/?"},
		{pharm, 2, "3 - 1:เภสัช/เภสัช"},
		{fourth, 1, ""},
	} {
		if got := s.people(t, c.who, c.product); got != c.want {
			t.Errorf("LBL-03/S64 product %d in shop %d: %q, want %q", c.product, c.who.Shop, got, c.want)
		}
	}
	set, err := json.Marshal(s.set(t, till, labelapi.LabelSet{}))
	if err != nil {
		t.Fatal(err)
	}
	for _, never := range []string{"สมมติ เภสัช", "สมมติ คนที่สอง", "writtenBy", "decidedBy", "endedBy", why} {
		if strings.Contains(string(set), never) {
			t.Errorf("LBL-03/S58 LBL-03/S64 the set of the till has %s", never)
		}
	}
}

func TestSameDecisionOnceMore(t *testing.T) {
	s, d := branched(t)
	exec(t, d, secondPharmacist)
	one, why := int64(1), "เหตุผลสมมติ"
	key := s.page(t, pharm, 1).DrugKey
	writes := func(who db.Actor, id *int64, version int32, line string) string {
		return refusal(s.write(t.Context(), who, who.Staff == pharm.Staff, 1, labelapi.OwnLabelWritten{Id: id, Version: version, DrugKey: key, Text: ownText(line)}))
	}
	decides := func(who db.Actor, version int32, what labelapi.OwnLabelDecisionDecision, more ...any) string {
		typed := labelapi.OwnLabelDecision{Id: one, Version: version, Decision: what}
		for _, m := range more {
			switch m := m.(type) {
			case string:
				typed.Reason = &m
			case int32:
				typed.ForVersion = &m
			}
		}
		return refusal(s.decide(t.Context(), who, 1, typed))
	}
	now := s.page(t, pharm, 1).ForVersion
	for _, c := range []struct {
		name string
		do   func() string
		want string
		own  string
	}{
		{"LBL-03/S70 a draft", func() string { return writes(owner, nil, 0, "หนึ่ง") }, "<nil>", "1v1 1?"},
		{"LBL-03/S70 refused", func() string { return decides(pharm, 1, labelapi.Refuse, why) }, "<nil>", "1v2 1-"},
		{"LBL-03/S70 and once more", func() string { return decides(pharm, 1, labelapi.Refuse, why) }, "<nil>", "1v2 1-"},
		{"LBL-03/S70 for another reason", func() string { return decides(pharm, 1, labelapi.Refuse, "อย่างอื่น") }, "changed", "1v2 1-"},
		{"LBL-03/S70 accepted after all", func() string { return decides(pharm, 1, labelapi.Accept) }, "changed", "1v2 1-"},
		{"LBL-03/S32 LBL-03/S70 by somebody else", func() string { return decides(other, 1, labelapi.Refuse, why) }, "changed", "1v2 1-"},
		{"LBL-03/S70 with the version of now", func() string { return decides(pharm, 2, labelapi.Refuse, why) }, "changed", "1v2 1-"},
		{"LBL-03/S70 another draft", func() string { return writes(owner, &one, 2, "สอง") }, "<nil>", "1v3 2? 1-"},
		{"LBL-03/S70 the one before it", func() string { return decides(pharm, 1, labelapi.Refuse, why) }, "changed", "1v3 2? 1-"},
		{"LBL-03/S70 with the version that the new draft took the place of", func() string { return decides(pharm, 2, labelapi.Refuse, why) }, "changed", "1v3 2? 1-"},
		{"LBL-03/S69 the product was changed", func() string { return decides(pharm, 3, labelapi.Accept, now+1) }, "drug_changed", "1v3 2? 1-"},
		{"LBL-03/S69 as it was seen", func() string { return decides(pharm, 3, labelapi.Accept, now) }, "<nil>", "1v4 2+ 1-"},
		{"LBL-03/S70 accepted once more", func() string { return decides(pharm, 3, labelapi.Accept, now) }, "<nil>", "1v4 2+ 1-"},
		{"LBL-03/S70 a pharmacist writes", func() string { return writes(pharm, &one, 4, "สาม") }, "<nil>", "1v5 3+ 2+ 1-"},
		{"LBL-03/S70 which is no decision on what was there", func() string { return decides(pharm, 4, labelapi.Accept, now) }, "changed", "1v5 3+ 2+ 1-"},
		{"LBL-03/S69 ended, whatever the product is now", func() string { return decides(pharm, 5, labelapi.End, now+1) }, "<nil>", ""},
		{"LBL-03/S70 ended once more", func() string { return decides(pharm, 5, labelapi.End) }, "<nil>", ""},
		{"LBL-03/S70 by somebody else", func() string { return decides(other, 5, labelapi.End) }, "changed", ""},
	} {
		if got := c.do(); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
		if got := s.said(t, pharm, 1); got != c.own {
			t.Errorf("%s: %q, want %q", c.name, got, c.own)
		}
	}
	if got := dbtest.Rows(t, d.Owner, "select action || ' ' || count(*) from platform.audit_log where action in ('label.own_accepted', 'label.own_refused', 'label.own_ended') group by action order by action"); got != "label.own_accepted 1\nlabel.own_ended 1\nlabel.own_refused 1" {
		t.Errorf("LBL-03/S70 decisions in the log: %q", got)
	}
}
