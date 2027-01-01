package label

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// warnedIn says what a revision keeps of what its writer was warned of.
func warnedIn(v labelapi.OwnRevision) string {
	is, all := v.Warned, []string{}
	if is == nil {
		return "nobody knows"
	}
	if is.IsOfOldDrug {
		all = append(all, "old")
	}
	if is.Refused != nil {
		all = append(all, fmt.Sprint("refused ", is.Refused.Number, " ", *is.Refused.Reason))
	}
	if l := is.Label; l != nil {
		one := fmt.Sprint(l.Code, " ", l.IsStrengthUnsure, " ", l.HasUnsourced)
		if l.Note != nil {
			one += " " + *l.Note
		}
		all = append(all, one)
	}
	for _, here := range is.Here {
		all = append(all, fmt.Sprint("here ", here.TradeName, " of ", v.Copied.ProductId))
	}
	if is.IsUnknown {
		all = append(all, "unknown")
	}
	return strings.Join(all, ", ")
}

func TestDraftKeepsWhatItsWriterWasWarnedOf(t *testing.T) {
	s, d := branched(t)
	exec(t, d, `with r as (update drugref.content_revision r set note_th = 'หมายเหตุสมมติ' from drugref.content c where c.id = r.content_id and c.code = 'L4' returning r.id)
		update drugref.label l set has_unsourced = true from r where r.id = l.revision_id`)
	exec(t, d, "update catalog.product set trade_name = 'สมมติ ' || id")
	before, line := s.device(t, d), 0
	key := func() string { return s.page(t, pharm, 1).DrugKey }
	// writes saves a revision with words that no other has, and says what it keeps. id: of the label, 0 for a new one. from: the code of a label and its release, or nothing. there: the product that it is a copy of, or 0.
	writes := func(who db.Actor, id int64, began *labelapi.LabelBegan, there int64) (said string, label int64) {
		t.Helper()
		line++
		words := fmt.Sprint("ขนาดสมมติที่ ", line)
		typed := labelapi.OwnLabelWritten{DrugKey: key(), Text: ownText(words), Began: began}
		for _, l := range s.page(t, pharm, 1).Own {
			if l.Id == id {
				typed.Id, typed.Version = &l.Id, l.Version
			}
		}
		if there != 0 {
			typed.Copied = &labelapi.CopiedFrom{ProductId: there, Version: 1}
		}
		if err := s.write(t.Context(), who, who.Staff == pharm.Staff, 1, typed); err != nil {
			return refusal(err), 0
		}
		for _, l := range s.page(t, pharm, 1).Own {
			if l.Revisions[0].Text.Lines[0].Text == words {
				return warnedIn(l.Revisions[0]), l.Id
			}
		}
		return "not there", 0
	}
	decides := func(id int64, what labelapi.OwnLabelDecisionDecision) {
		t.Helper()
		for _, l := range s.page(t, pharm, 1).Own {
			if l.Id != id {
				continue
			}
			typed := labelapi.OwnLabelDecision{Id: id, Version: l.Version, Decision: what}
			if what == labelapi.Refuse {
				typed.Reason = new("เหตุผลสมมติ")
			}
			if err := s.decide(t.Context(), pharm, 1, typed); err != nil {
				t.Fatal(err)
			}
		}
	}
	is := func(name, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("%s: %q, want %q", name, got, want)
		}
	}
	first := key()
	at := func(key, code string, release int32) *labelapi.LabelBegan {
		if code == "" {
			return &labelapi.LabelBegan{DrugKey: key, Version: 1, SeenVersion: 1}
		}
		return &labelapi.LabelBegan{DrugKey: key, Version: 1, SeenVersion: 1, Code: &code, Release: &release}
	}
	own := func(id int64) string { return fmt.Sprint(ofShop, id) }
	const central = "L4 true true หมายเหตุสมมติ"
	for _, c := range []struct {
		name  string
		began *labelapi.LabelBegan
		there int64
		want  string
	}{
		{"LBL-05/S30 from nothing", at(first, "", 0), 0, ""},
		{"LBL-05/S31 from a label for just this strength", at(first, "L1", 2), 0, ""},
		{"LBL-05/S31 from one that says no strength", at(first, "L4", 2), 0, central},
		{"LBL-05/S31 from one for just the strength of the other drug", at(first, "L3", 2), 2, "here สมมติ 1 of 2"},
		{"LBL-05/S31 from one of the other drug that says no strength", at(first, "L4", 2), 2, central + ", here สมมติ 1 of 2"},
		{"LBL-05/S37 a page that does not say it", nil, 0, "nobody knows"},
		{"LBL-05/S37 words of another release", at(first, "L1", 1), 0, "unknown"},
		{"LBL-05/S37 no such label", at(first, "L99", 1), 0, "unknown"},
		{"LBL-05/S37 a code that no label has", at(first, "L\x00", 1), 0, "unknown"},
		{"LBL-05/S37 no such revision", at(first, "OWN-999", 1), 0, "unknown"},
		{"LBL-05/S37 a code without a release", &labelapi.LabelBegan{DrugKey: first, Version: 1, SeenVersion: 1, Code: new("L1")}, 0, "unknown"},
		{"LBL-05/S37 a release without a code", &labelapi.LabelBegan{DrugKey: first, Version: 1, SeenVersion: 1, Release: new(int32(2))}, 0, "unknown"},
	} {
		got, _ := writes(owner, 0, c.began, c.there)
		is(c.name, got, c.want)
	}

	_, draft := writes(owner, 0, at(first, "L4", 2), 2)
	got, _ := writes(owner, draft, at(first, own(draft), 1), 0)
	is("LBL-05/S35 it goes on and leaves out that it is a copy", got, central+", here สมมติ 1 of 2")
	decides(draft, labelapi.Refuse)
	got, _ = writes(owner, draft, at(first, own(draft), 2), 2)
	is("LBL-05/S34 from what was refused", got, "refused 2 เหตุผลสมมติ, "+central+", here สมมติ 1 of 2")
	got, _ = writes(owner, draft, at(first, own(draft), 3), 2)
	is("LBL-05/S35 and once more", got, "refused 2 เหตุผลสมมติ, "+central+", here สมมติ 1 of 2")
	decides(draft, labelapi.Accept)
	got, _ = writes(owner, draft, at(first, own(draft), 4), 0)
	is("LBL-05/S35 from what was accepted", got, "")

	_, old := writes(owner, 0, nil, 0)
	got, _ = writes(owner, old, at(first, own(old), 1), 0)
	is("LBL-05/S37 from a draft of which nobody knows", got, "unknown")
	got, _ = writes(owner, old, at(first, own(old), 2), 0)
	is("LBL-05/S37 and once more", got, "unknown")
	_, ended := writes(owner, 0, at(first, "L4", 2), 0)
	_, replaced := writes(owner, 0, at(first, "L4", 2), 0)
	if err := db.New(d.App).Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error { return DrugChanged(ctx, tx, 1) }); err != nil {
		t.Fatal(err)
	}
	now := key()
	got, _ = writes(owner, 0, at(first, "", 0), 0)
	is("LBL-05/S32 the drug changed while somebody typed", got, "old")
	got, _ = writes(owner, 0, at(first, "L4", 2), 0)
	is("LBL-05/S32 and while somebody copied", got, "old, "+central)
	decides(ended, labelapi.End)
	got, next := writes(owner, 0, at(now, own(ended), 1), 0)
	is("LBL-05/S33 from a draft of a label that was ended meanwhile", got, "old, "+central)
	got, _ = writes(owner, next, at(now, own(next), 1), 0)
	is("LBL-05/S35 from a draft that is of now, with words that are not", got, "old, "+central)
	got, _ = writes(pharm, replaced, at(now, "", 0), 0)
	is("LBL-05/S33 a pharmacist writes", got, "")
	got, _ = writes(owner, replaced, at(now, own(replaced), 1), 0)
	is("LBL-05/S33 from a draft after which another was accepted", got, "old, "+central)
	got, _ = writes(owner, draft, at(now, own(draft), 4), 0)
	is("LBL-05/S32 from what was accepted for the drug before", got, "old")

	for n, who := range []db.Actor{pharm, owner} { // of the other drug, one that is used and one that is a draft
		if err := s.write(t.Context(), who, n == 0, 2, labelapi.OwnLabelWritten{DrugKey: s.page(t, pharm, 2).DrugKey, Text: ownText(fmt.Sprint("ของอีกตัวสมมติ ", n))}); err != nil {
			t.Fatal(err)
		}
		got, _ = writes(owner, 0, at(now, own(s.page(t, pharm, 2).Own[n].Id), 1), 2)
		is("LBL-05/S31 from a label of the shop for the other drug", got, []string{"here สมมติ 1 of 2", "here สมมติ 1 of 2, unknown"}[n])
	}

	told, err := json.Marshal(s.set(t, till, labelapi.LabelSet{}))
	if err != nil || strings.Contains(string(told), "warned") || strings.Contains(string(told), "isOfOldDrug") || s.device(t, d) == before {
		t.Errorf("LBL-05/S38 a device has the labels that were accepted, and nothing of this: %v %s", err, told)
	}
	before = s.device(t, d)
	writes(owner, 0, at(now, "L4", 2), 0)
	is("LBL-05/S38 a draft changes nothing there", s.device(t, d), before)
	if err := dbtest.Exec(t, d.App, "update label.own_revision set warned = null"); err == nil || !strings.Contains(err.Error(), "permission denied") {
		t.Errorf("LBL-05/S38 it stays as it was saved: %v", err)
	}
}
