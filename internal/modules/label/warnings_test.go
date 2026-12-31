package label

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// kept is the list of warnings of a shop: the number and the words of each.
func (s *Service) kept(t *testing.T, who db.Actor) string {
	t.Helper()
	all, err := s.phrases(t.Context(), who)
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprint(all.Warnings)
}

func TestWarningsOfTheShop(t *testing.T) {
	s, d := branched(t)
	exec(t, d, secondPharmacist)
	exec(t, d, "insert into org.staff_shop (shop_id, staff_id, role) values (3, 4, 'pharmacist'); insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (3, 4, 'edit-products', false)")
	exec(t, d, addPhrase, "PHR-1", "คำเตือนกลางสมมติ")
	exec(t, d, addPhrase, "PHR-2", "วิธีใช้กลางสมมติ")
	exec(t, d, newestPhrase)
	exec(t, d, "update drugref.phrase set part = 'warning' where text_th = 'คำเตือนกลางสมมติ'")
	adds := func(who db.Actor, text string) func() string {
		return func() string {
			its, err := s.addWarning(t.Context(), who, text)
			if err != nil {
				return refusal(err)
			}
			return fmt.Sprint(its.Id, its.Text, its.IsNew)
		}
	}
	ends := func(who db.Actor, id int64) func() string {
		return func() string { return refusal(s.retireWarning(t.Context(), who, id)) }
	}
	const wrong = "invalid text"
	for _, c := range []struct {
		name string
		do   func() string
		want string
		list string // afterwards, in both shops of the legal entity
	}{
		{"LBL-05/S9 the owner is no pharmacist", adds(owner, "ง่วงสมมติ"), "forbidden", "[]"},
		{"LBL-05/S9 a pharmacist who may not edit products", adds(db.Actor{Shop: 3, Staff: 4}, "ง่วงสมมติ"), "forbidden", "[]"},
		{"LBL-05/S1 a pharmacist", adds(pharm, " ง่วง  สมมติ "), "1ง่วง สมมติtrue", "[{1 ง่วง สมมติ}]"},
		{"LBL-05/S4 the same from another shop", adds(third, "ง่วง สมมติ"), "1ง่วง สมมติfalse", "[{1 ง่วง สมมติ}]"},
		{"LBL-05/S4 the central data has it", adds(pharm, "คำเตือนกลางสมมติ"), wrong, "[{1 ง่วง สมมติ}]"},
		{"LBL-05/S4 for another field it does not count", adds(pharm, "วิธีใช้กลางสมมติ"), "2วิธีใช้กลางสมมติtrue", "[{1 ง่วง สมมติ} {2 วิธีใช้กลางสมมติ}]"},
		{"LBL-05/S6 empty", adds(pharm, "  "), wrong, "[{1 ง่วง สมมติ} {2 วิธีใช้กลางสมมติ}]"},
		{"LBL-05/S6 too long", adds(pharm, strings.Repeat("ก", 301)), wrong, "[{1 ง่วง สมมติ} {2 วิธีใช้กลางสมมติ}]"},
		{"LBL-05/S6 a mark", adds(pharm, "สมมติ {n}"), wrong, "[{1 ง่วง สมมติ} {2 วิธีใช้กลางสมมติ}]"},
		{"LBL-05/S6 a barcode", adds(pharm, "สมมติ 2000000000022"), wrong, "[{1 ง่วง สมมติ} {2 วิธีใช้กลางสมมติ}]"},
		{"LBL-05/S6 a scanner on a Thai keyboard", adds(pharm, "คคถจๅ/-ภถุึคต"), wrong, "[{1 ง่วง สมมติ} {2 วิธีใช้กลางสมมติ}]"},
		{"LBL-05/S9 the owner ends it", ends(owner, 1), "forbidden", "[{1 ง่วง สมมติ} {2 วิธีใช้กลางสมมติ}]"},
		{"LBL-05/S9 another legal entity of the group ends it", ends(fourth, 1), "not_found", "[{1 ง่วง สมมติ} {2 วิธีใช้กลางสมมติ}]"},
		{"LBL-05/S7 ended in the other shop", ends(third, 1), "<nil>", "[{2 วิธีใช้กลางสมมติ}]"},
		{"LBL-05/S7 and by another pharmacist once more", ends(other, 1), "<nil>", "[{2 วิธีใช้กลางสมมติ}]"},
		{"LBL-05/S4 the same words after that", adds(pharm, "ง่วง สมมติ"), "3ง่วง สมมติtrue", "[{2 วิธีใช้กลางสมมติ} {3 ง่วง สมมติ}]"},
		{"LBL-05/S7 there is none", ends(pharm, 99), "not_found", "[{2 วิธีใช้กลางสมมติ} {3 ง่วง สมมติ}]"},
	} {
		if got := c.do(); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
		if a, b := s.kept(t, owner), s.kept(t, third); a != c.list || b != c.list {
			t.Errorf("%s: %s and %s, want %s", c.name, a, b, c.list)
		}
		if got := s.kept(t, fourth) + s.kept(t, stranger); got != "[][]" {
			t.Errorf("LBL-05/S9 %s: another legal entity has %s", c.name, got)
		}
	}
	if got := adds(fourth, "ง่วง สมมติ")() + s.kept(t, fourth); got != "4ง่วง สมมติtrue[{4 ง่วง สมมติ}]" {
		t.Errorf("LBL-05/S9 the other legal entity adds its own: %s", got)
	}
	if got := dbtest.Rows(t, d.Owner, "select concat_ws(' ', id, added_by, ended_by) from label.own_warning order by id"); got != "1 3 3\n2 3\n3 3\n4 3" {
		t.Errorf("LBL-05/S10 who added and who ended each: %s", got)
	}
	trail := dbtest.Rows(t, d.Owner, "select concat_ws(' ', staff_id, action, entity_id) from platform.audit_log where action like 'label.warning%' order by id")
	if want := "3 label.warning_added 1\n3 label.warning_added 2\n3 label.warning_ended 1\n3 label.warning_added 3\n3 label.warning_added 4"; trail != want {
		t.Errorf("LBL-05/S10 the trail: %s", trail)
	}
	for _, never := range []string{"delete from label.own_warning", "update label.own_warning set text_th = 'x'", "update label.own_warning set added_by = 1", "update label.own_revision set copied_version = 1"} {
		if err := dbtest.Exec(t, d.App, never); err == nil || !strings.Contains(err.Error(), "permission denied") {
			t.Errorf("LBL-05/S10 %s: %v", never, err)
		}
	}
}

func TestSameWarningTwiceAtOnce(t *testing.T) {
	s, d := branched(t)
	var got labelapi.LabelWarningAdded
	err := dbtest.Meanwhile(t, d.Owner, `select pg_advisory_xact_lock(hashtextextended('label.own_warning ง่วงสมมติ', 0)); insert into label.own_warning (legal_entity_id, text_th, added_by) values (1, 'ง่วงสมมติ', 3)`, func() (err error) {
		got, err = s.addWarning(t.Context(), pharm, "ง่วงสมมติ")
		return err
	})
	if err != nil || got.Id != 1 || got.IsNew || s.kept(t, pharm) != "[{1 ง่วงสมมติ}]" {
		t.Errorf("LBL-05/S5 %+v %v %s", got, err, s.kept(t, pharm))
	}
	if did := dbtest.Rows(t, d.Owner, "select count(*)::text from platform.audit_log where action = 'label.warning_added'"); did != "0" {
		t.Errorf("LBL-05/S5 the trail says that it was added %s times more", did)
	}
}

func TestLabelWithAWarningThatWasEnded(t *testing.T) {
	s, _ := branched(t)
	its, err := s.addWarning(t.Context(), pharm, "ง่วงสมมติ")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"ก่อนสมมติ", "หลังสมมติ"} { // it is ended in between
		text := ownText("สมมติ")
		text.Name, text.Lines = name, append(text.Lines, labelapi.OwnLine{Field: "warning", Text: its.Text, Numbers: []labelapi.OwnNumber{}})
		if err := errors.Join(s.write(t.Context(), pharm, true, 1, labelapi.OwnLabelWritten{DrugKey: s.page(t, pharm, 1).DrugKey, Text: text}), s.retireWarning(t.Context(), pharm, its.Id)); err != nil {
			t.Fatal(err)
		}
	}
	all := s.page(t, pharm, 1).Own
	for _, l := range all {
		if line := l.Revisions[0].Text.Lines[1]; line.Text != "ง่วงสมมติ" || line.Phrase != nil || len(all) != 2 {
			t.Errorf("LBL-05/S2 LBL-05/S7 LBL-05/S8 %s of %d has %+v", l.Revisions[0].Text.Name, len(all), line)
		}
	}
}

func TestWhereADraftIsFrom(t *testing.T) {
	s, d := branched(t)
	exec(t, d, "update catalog.product set trade_name = 'ต้นทางสมมติ', strength_text = '10 สมมติ' where id = 2")
	id := int64(1)
	writes := func(who db.Actor, at int32, line string, copied *labelapi.CopiedFrom) string {
		t.Helper()
		typed := labelapi.OwnLabelWritten{Version: at, DrugKey: s.page(t, owner, 1).DrugKey, Text: ownText(line), Copied: copied}
		if at > 0 {
			typed.Id = &id
		}
		return refusal(s.write(t.Context(), who, who.Staff == pharm.Staff, 1, typed))
	}
	from := func() string {
		t.Helper()
		var all []string
		for _, v := range s.page(t, pharm, 1).Own[0].Revisions {
			one := "-"
			if v.Copied != nil {
				one = fmt.Sprint(v.Copied.ProductId, " ", v.Copied.Details.TradeName, " ", *v.Copied.Details.StrengthText, " ", len(v.Copied.Details.Ingredients))
			}
			all = append(all, one)
		}
		return strings.Join(all, ", ")
	}
	seen, before := &labelapi.CopiedFrom{ProductId: 2, Version: 1}, s.device(t, d)
	const old, now = "2 ต้นทางสมมติ 10 สมมติ 1", "2 ชื่อใหม่สมมติ 10 สมมติ 1"
	is := func(name, got, want, said string) {
		t.Helper()
		if its := from(); got != want || its != said {
			t.Errorf("%s: %s and %s, want %s and %s", name, got, its, want, said)
		}
	}
	is("LBL-03/S115 a draft of another drug", writes(owner, 0, "ร่างสมมติ 1", seen), "<nil>", old)
	exec(t, d, "update catalog.product set trade_name = 'ชื่อใหม่สมมติ', version = 2 where id = 2")
	is("LBL-03/S117 it goes on after the other drug changed", writes(owner, 1, "ร่างสมมติ 2", seen), "<nil>", old+", "+old)
	is("LBL-03/S118 a version that nobody saved", writes(owner, 2, "ร่างสมมติ 3", &labelapi.CopiedFrom{ProductId: 2, Version: 99}), "source_changed", old+", "+old)
	is("LBL-03/S118 copied anew", writes(owner, 2, "ร่างสมมติ 3", &labelapi.CopiedFrom{ProductId: 2, Version: 2}), "<nil>", now+", "+old+", "+old)
	is("LBL-03/S115 no such drug", writes(owner, 3, "ร่างสมมติ 4", &labelapi.CopiedFrom{ProductId: 99, Version: 1}), "not_found", now+", "+old+", "+old)
	is("LBL-03/S117 of this drug", writes(owner, 3, "ร่างสมมติ 4", nil), "<nil>", "-, "+now+", "+old+", "+old)
	if after := s.device(t, d); after != before {
		t.Errorf("LBL-03/S115 the devices were told of a draft: %s, before %s", after, before)
	}
	if got := writes(pharm, 4, "ฉลากสมมติ", &labelapi.CopiedFrom{ProductId: 2, Version: 2}); got != "<nil>" {
		t.Fatal(got)
	}
	if told, err := json.Marshal(s.set(t, till, labelapi.LabelSet{})); err != nil || !strings.Contains(string(told), "ฉลากสมมติ") || strings.Contains(string(told), "ชื่อใหม่สมมติ") {
		t.Errorf("LBL-03/S115 a device has the words and not where they are from: %v %s", err, told)
	}
	// A new label is not of a revision of another one, so it is of the drug as it is now.
	if got := writes(owner, 0, "ใบใหม่สมมติ", seen); got != "source_changed" {
		t.Errorf("LBL-03/S118 a new label of the drug as it was: %s", got)
	}
	// Somebody saves it between the two questions: after the version, before the ingredients.
	var version int32
	var details []byte
	if err := dbtest.Meanwhile(t, d.Owner, "lock table catalog.product_ingredient; update catalog.product_ingredient set strength = 77 where product_id = 2; update catalog.product set version = 3 where id = 2", func() error {
		return s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) (err error) {
			version, details, err = s.goods.Described(ctx, tx, 2)
			return err
		})
	}); err != nil || version != 3 || !strings.Contains(string(details), `"77"`) {
		t.Errorf("LBL-03/S115 the version and what is in it are not of one time: %d %s %v", version, details, err)
	}
}

func TestWarningsOnADevice(t *testing.T) {
	s, d := branched(t)
	for code, part := range map[string]string{"PHR-1": "warning", "PHR-2": "usage", "PHR-3": "storage"} {
		exec(t, d, addPhrase, code, "สมมติ "+part)
		exec(t, d, "update drugref.phrase set part = $1 where text_th = 'สมมติ ' || $1", part)
	}
	exec(t, d, newestPhrase)
	before := s.set(t, till, labelapi.LabelSet{})
	its, err := s.addWarning(t.Context(), pharm, "ง่วงสมมติ")
	if err != nil {
		t.Fatal(err)
	}
	const central = "[{PHR-1 [] warning สมมติ warning} {PHR-3 [] storage สมมติ storage}]"
	is := func(name string, who db.Actor, want string) {
		t.Helper()
		if got := s.set(t, who, before); fmt.Sprint(got.ToTick) != want || got.TextsVersion != before.TextsVersion || got.ProductsVersion != before.ProductsVersion {
			t.Errorf("%s: %+v, want %s and no other version", name, got.ToTick, want)
		}
	}
	is("LBL-05/S14 LBL-05/S16", till, "{"+central+" [{1 ง่วงสมมติ}]}")
	is("LBL-05/S14 another shop of the legal entity", thirdTill, "{"+central+" [{1 ง่วงสมมติ}]}")
	if got := s.set(t, otherTill, labelapi.LabelSet{}); fmt.Sprint(got.ToTick) != "{"+central+" []}" {
		t.Errorf("LBL-05/S9 another legal entity: %+v", got.ToTick)
	}
	exec(t, d, "update drugref.content set withdrawn_at = now(), withdrawn_reason = 'สมมติ' where code = 'PHR-1'")
	if err := s.retireWarning(t.Context(), pharm, its.Id); err != nil {
		t.Fatal(err)
	}
	is("LBL-05/S18", till, "{[{PHR-3 [] storage สมมติ storage}] []}")
}
