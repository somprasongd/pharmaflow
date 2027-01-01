package label

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labeldb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// addPhrase adds a revision of a phrase of the central data, and newestPhrase puts the last one of each in use.
const addPhrase = `with c as (insert into drugref.content (code, kind) values ($1, 'phrase') on conflict (code) do update set kind = excluded.kind returning id),
	r as (insert into drugref.content_revision (content_id, kind, release_id, source) select id, 'phrase', 1, 'สมมติ' from c returning id)
	insert into drugref.phrase (revision_id, part, text_th) select id, 'usage', $2 from r`
const newestPhrase = "update drugref.content c set current_revision_id = (select max(id) from drugref.content_revision r where r.content_id = c.id) where kind = 'phrase'"

// ownText is a made-up label with one line of its own words.
func ownText(line string) labelapi.OwnText {
	return labelapi.OwnText{Name: "ฉลากร้านสมมติ", Audience: "any", Lines: []labelapi.OwnLine{{Field: "dose", Text: line, Numbers: []labelapi.OwnNumber{}}}}
}

func (s *Service) page(t *testing.T, who db.Actor, product int64) labelapi.ProductLabels {
	t.Helper()
	all, err := s.ofProduct(t.Context(), who, product)
	if err != nil {
		t.Fatal(err)
	}
	return all
}

// said is what the shop wrote for a product: the number and version of each label, and its revisions with + accepted, - refused or ? neither.
func (s *Service) said(t *testing.T, who db.Actor, product int64) string {
	t.Helper()
	var all []string
	for _, l := range s.page(t, who, product).Own {
		one := fmt.Sprintf("%dv%d", l.Id, l.Version)
		for _, v := range l.Revisions {
			mark := "?"
			if v.IsAccepted != nil {
				mark = map[bool]string{true: "+", false: "-"}[*v.IsAccepted]
			}
			one += fmt.Sprint(" ", v.Number, mark)
		}
		all = append(all, one)
	}
	return strings.Join(all, ", ")
}

// device is all that the device of a shop is told of labels, with the keys that make it ask again.
func (s *Service) device(t *testing.T, d dbtest.DB) string {
	t.Helper()
	set := s.set(t, till, labelapi.LabelSet{})
	return fmt.Sprint(set.TextsVersion, set.ProductsVersion, asks(t, d, db.Actor{Shop: 1, Job: "test"}, Keys))
}

func asks[T any](t *testing.T, d dbtest.DB, who db.Actor, what func(context.Context, db.Reader) (T, error)) (all T) {
	t.Helper()
	if err := dbtest.Read(t, db.New(d.App), who, func(ctx context.Context, r db.Reader) (err error) {
		all, err = what(ctx, r)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return all
}

func TestOwnLabels(t *testing.T) {
	s, d := branched(t)
	one, before := int64(1), s.device(t, d)
	key := func(who db.Actor) string { return s.page(t, who, 1).DrugKey }
	writes := func(who db.Actor, id *int64, version int32, line string) func() error {
		return func() error {
			return s.write(t.Context(), who, who.Staff == pharm.Staff, 1, labelapi.OwnLabelWritten{Id: id, Version: version, DrugKey: key(pharm), Text: ownText(line)})
		}
	}
	decides := func(who db.Actor, version int32, what labelapi.OwnLabelDecisionDecision, reason ...string) func() error {
		return func() error {
			typed := labelapi.OwnLabelDecision{Id: 1, Version: version, Decision: what}
			for _, r := range reason {
				typed.Reason = &r
			}
			return s.decide(t.Context(), who, 1, typed)
		}
	}
	old := key(pharm)
	for _, c := range []struct {
		name string
		do   func() error
		want string
		own  string // afterwards, of product 1 in both shops of the legal entity
		wait string // the products with a draft
	}{
		{"LBL-03/S26 a draft", writes(owner, nil, 0, "ร่างสมมติ 1"), "<nil>", "1v1 1?", "[1]"},
		{"LBL-03/S32 the same once more", writes(owner, nil, 0, "ร่างสมมติ 1"), "<nil>", "1v1 1?", "[1]"},
		{"LBL-03/S26 no reason", decides(pharm, 1, labelapi.Refuse), "invalid reason", "1v1 1?", "[1]"},
		{"LBL-03/S26 LBL-03/S31 refused", decides(pharm, 1, labelapi.Refuse, "เหตุผลสมมติ"), "<nil>", "1v2 1-", "[]"},
		{"LBL-03/S26 LBL-03/S31 another draft", writes(owner, &one, 2, "ร่างสมมติ 2"), "<nil>", "1v3 2? 1-", "[1]"},
		{"LBL-03/S26 the owner is no pharmacist", decides(owner, 3, labelapi.Accept), "forbidden", "1v3 2? 1-", "[1]"},
		{"LBL-03/S26 nor may she end it", decides(owner, 3, labelapi.End), "forbidden", "1v3 2? 1-", "[1]"},
		{"LBL-03/S32 who saw the draft before", decides(pharm, 1, labelapi.Accept), "changed", "1v3 2? 1-", "[1]"},
		{"LBL-03/S26 LBL-03/S30 accepted in the other shop", decides(third, 3, labelapi.Accept), "<nil>", "1v4 2+ 1-", "[]"},
		{"LBL-03/S32 nothing waits", decides(pharm, 4, labelapi.Refuse, "เหตุผลสมมติ"), "changed", "1v4 2+ 1-", "[]"},
		{"LBL-03/S32 who saw the label before that", writes(owner, &one, 3, "ร่างสมมติ 3"), "changed", "1v4 2+ 1-", "[]"},
		{"LBL-03/S26 a draft of an accepted one", writes(owner, &one, 4, "ร่างสมมติ 3"), "<nil>", "1v5 3? 2+ 1-", "[1]"},
		{"LBL-03/S25 LBL-03/S31 a pharmacist writes", writes(third, &one, 5, "ฉลากสมมติ 4"), "<nil>", "1v6 4+ 3? 2+ 1-", "[]"},
		{"LBL-03/S32 and once more", writes(third, &one, 5, "ฉลากสมมติ 4"), "<nil>", "1v6 4+ 3? 2+ 1-", "[]"},
		{"LBL-03/S30 the other legal entity writes", writes(fourth, &one, 6, "ฉลากสมมติ 5"), "changed", "1v6 4+ 3? 2+ 1-", "[]"},
		{"LBL-03/S30 and decides", decides(fourth, 6, labelapi.End), "changed", "1v6 4+ 3? 2+ 1-", "[]"},
		{"LBL-03/S30 the other group writes", writes(stranger, &one, 6, "ฉลากสมมติ 5"), "not_found", "1v6 4+ 3? 2+ 1-", "[]"},
		{"LBL-03/S29 a draft", writes(owner, &one, 6, "ร่างสมมติ 6"), "<nil>", "1v7 5? 4+ 3? 2+ 1-", "[1]"},
		{"LBL-03/S29 the drug changed, and back", func() error {
			return db.New(d.App).Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error { return DrugChanged(ctx, tx, 1) })
		}, "<nil>", "1v7 5? 4+ 3? 2+ 1-", "[1]"},
		{"LBL-03/S29 it was for the drug before", decides(pharm, 7, labelapi.Accept), "drug_changed", "1v7 5? 4+ 3? 2+ 1-", "[1]"},
		{"LBL-03/S29 and so was the page", func() error {
			return s.write(t.Context(), pharm, true, 1, labelapi.OwnLabelWritten{Id: &one, Version: 7, DrugKey: old, Text: ownText("ฉลากสมมติ 7")})
		}, "drug_changed", "1v7 5? 4+ 3? 2+ 1-", "[1]"},
		{"LBL-03/S29 saved again", writes(owner, &one, 7, "ร่างสมมติ 6"), "<nil>", "1v8 6? 5? 4+ 3? 2+ 1-", "[1]"},
		{"LBL-03/S25 LBL-03/S31 ended", decides(pharm, 8, labelapi.End), "<nil>", "", "[]"},
		{"LBL-03/S25 for good", writes(pharm, &one, 9, "ฉลากสมมติ 8"), "changed", "", "[]"},
	} {
		if got := refusal(c.do()); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
		for _, who := range []db.Actor{pharm, third} {
			if got, ids := s.said(t, who, 1), fmt.Sprint(asks(t, d, who, ToDecide)); got != c.own || ids != c.wait {
				t.Errorf("%s, in shop %d: %q and %s wait, want %q and %s", c.name, who.Shop, got, ids, c.own, c.wait)
			}
		}
		if got := s.said(t, fourth, 1) + s.said(t, pharm, 2) + fmt.Sprint(asks(t, d, fourth, ToDecide), asks(t, d, stranger, ToDecide)); got != "[] []" {
			t.Errorf("LBL-03/S30 %s: another legal entity or product has %s", c.name, got)
		}
		if strings.Contains(c.own, "+") || c.own == "" || strings.Contains(c.name, "S29") {
			continue
		}
		code, release := "OWN-1", int32(1)
		if got := refusal(s.choose(t.Context(), pharm, 1, labelapi.LabelChoice{DrugKey: key(pharm), Audience: "any", Code: &code, Release: &release})); got != "invalid code" || codes(s.page(t, pharm, 1).Labels) != "L1 L2" || s.device(t, d) != before {
			t.Errorf("LBL-03/S36 %s: a draft is of use: %s", c.name, got)
		}
	}
	const rows = "select concat_ws(' ', r.number, r.is_accepted, r.decided_by, n.text_th, r.reason) from label.own_revision r join label.own_line n on n.revision_id = r.id order by r.number"
	if got, want := dbtest.Rows(t, d.Owner, rows), "1 f 3 ร่างสมมติ 1 เหตุผลสมมติ\n2 t 3 ร่างสมมติ 2\n3 ร่างสมมติ 3\n4 t 3 ฉลากสมมติ 4\n5 ร่างสมมติ 6\n6 ร่างสมมติ 6"; got != want {
		t.Errorf("LBL-03/S25 every revision stays: %s", got)
	}
	for _, never := range []string{"delete from label.own_label", "delete from label.own_revision", "delete from label.own_line", "update label.own_line set text_th = 'x'", "update label.own_revision set name = 'x'"} {
		if err := dbtest.Exec(t, d.App, never); err == nil || !strings.Contains(err.Error(), "permission denied") {
			t.Errorf("LBL-03/S25 %s: %v", never, err)
		}
	}
	more := "เติมสมมติ"
	if err := db.New(d.App).Write(t.Context(), pharm, func(ctx context.Context, tx *db.Tx) error {
		return labeldb.New(tx).AddOwnLine(ctx, labeldb.AddOwnLineParams{Revision: 4, Position: 9, Field: "dose", Numbers: []byte("{}"), Text: &more})
	}); err == nil || !strings.Contains(err.Error(), "own_line_with_its_revision") {
		t.Errorf("LBL-03/S25 one more line: %v", err)
	}
	trail := dbtest.Rows(t, d.Owner, "select concat_ws(' ', staff_id, action, before, after) from platform.audit_log where entity like 'label.own%' order by id")
	if strings.Contains(trail, "สมมติ") || strings.Contains(trail, "own_line") {
		t.Errorf("LBL-03/S33 the trail has a text: %s", trail)
	}
	for action := range Sentences {
		if strings.HasPrefix(action, "label.own") && !strings.Contains(trail, action) {
			t.Errorf("LBL-03/S33 nothing says %s: %s", action, trail)
		}
	}
	var up, down string
	for _, name := range []string{"00097_label_own_label", "00098_label_choose_own_label", "00113_label_own_warning", "00122_label_warned"} { // each is on top of the one before
		migration, err := fs.ReadFile(os.DirFS("../../../db/migrations"), name+".sql")
		if err != nil {
			t.Fatal(err)
		}
		does, undoes, _ := strings.Cut(string(migration), "-- +goose Down")
		up, down = up+does, undoes+down
	}
	exec(t, d, down+up)
	if got := refusal(writes(owner, nil, 0, "ร่างสมมติ")()) + " " + s.said(t, pharm, 1); got != "<nil> 1v1 1?" {
		t.Errorf("LBL-03/S26 after the tables went and came again: %s", got)
	}
}

func TestWhatAnOwnLabelMaySay(t *testing.T) {
	s, d := branched(t)
	exec(t, d, `insert into drugref.content (code, kind) values ('PHR-1', 'phrase');
		insert into drugref.content_revision (content_id, kind, release_id, source) select id, 'phrase', 1, 'สมมติ' from drugref.content where code = 'PHR-1'`)
	exec(t, d, `insert into drugref.phrase (revision_id, part, text_th) select max(id), 'usage', 'ข้อความสมมติ {n} หน่วย' from drugref.content_revision;
		update drugref.content set current_revision_id = (select max(id) from drugref.content_revision) where code = 'PHR-1'`)
	exec(t, d, addPhrase, "PHR-2N", "สมมติ {n} ครั้ง ห่าง {m} ชั่วโมง")
	exec(t, d, newestPhrase)
	phrase := func(code, text string, numbers ...labelapi.OwnNumber) func(*labelapi.OwnText) {
		return func(o *labelapi.OwnText) {
			o.Lines = append(o.Lines, labelapi.OwnLine{Field: "warning", Text: text, Phrase: &code, Numbers: numbers})
		}
	}
	own := func(text string) func(*labelapi.OwnText) { return func(o *labelapi.OwnText) { o.Lines[0].Text = text } }
	for _, c := range []struct {
		name string
		with func(*labelapi.OwnText)
		want string
	}{
		{"a phrase and own words", phrase("PHR-1", "ข้อความสมมติ ½ หน่วย", labelapi.OwnNumber{Mark: "n", Value: "½"}), "<nil>"},
		{"no number", phrase("PHR-1", "ข้อความสมมติ {n} หน่วย"), "invalid text.lines.1"},
		{"one too many", phrase("PHR-1", "ข้อความสมมติ 1 หน่วย", labelapi.OwnNumber{Mark: "n", Value: "1"}, labelapi.OwnNumber{Mark: "m", Value: "2"}), "invalid text.lines.1"},
		{"no number at all", phrase("PHR-1", "ข้อความสมมติ x หน่วย", labelapi.OwnNumber{Mark: "n", Value: "x"}), "invalid text.lines.1"},
		{"no such phrase", phrase("PHR-2", ""), "invalid text.lines.1"},
		{"LBL-03/S43 a code that cannot be kept", phrase("PHR-1\x00", ""), "invalid text.lines.1"},
		{"LBL-03/S43 two numbers", phrase("PHR-2N", "สมมติ 1 ครั้ง ห่าง 2 ชั่วโมง", labelapi.OwnNumber{Mark: "n", Value: "1"}, labelapi.OwnNumber{Mark: "m", Value: "2"}), "<nil>"},
		{"LBL-03/S43 one mark across two", phrase("PHR-2N", "สมมติ 1 ชั่วโมง", labelapi.OwnNumber{Mark: "n} ครั้ง ห่าง {m", Value: "1"}), "invalid text.lines.1"},
		{"LBL-03/S43 a scanner on a Thai keyboard", own("คคถจๅ/-ภถุึคต"), "invalid text.lines.0"},
		{"LBL-03/S43 the first letters of it as a word", own("สมมติ ภถุ"), "<nil>"},
		{"other words than the phrase", phrase("PHR-1", "ข้อความสมมติ 2 หน่วย", labelapi.OwnNumber{Mark: "n", Value: "1"}), "invalid text.lines.1"},
		{"only marks", own("-"), "invalid text.lines.0"},
		{"braces", own("สมมติ {n}"), "invalid text.lines.0"},
		{"like a barcode", own("สมมติ 20000000"), "invalid text.lines.0"},
		{"300 letters", own(strings.Repeat("ก", 300)), "<nil>"},
		{"too long together", func(o *labelapi.OwnText) {
			o.Lines[0].Text = strings.Repeat("ก", 200)
			o.Lines = append(o.Lines, labelapi.OwnLine{Field: "dose", Text: strings.Repeat("ข", 100)})
		}, "invalid text.lines.1"},
		{"no such field", func(o *labelapi.OwnText) { o.Lines[0].Field = "x" }, "invalid text.lines.0"},
		{"no lines", func(o *labelapi.OwnText) { o.Lines = nil }, "invalid text.lines"},
		{"no name", func(o *labelapi.OwnText) { o.Name = " " }, "invalid text.name"},
		{"for nobody", func(o *labelapi.OwnText) { o.Audience = "all" }, "invalid text.audience"},
		{"until before from", func(o *labelapi.OwnText) { o.MinAgeMonths, o.MaxAgeMonths = new(int32(24)), new(int32(24)) }, "invalid text.maxAgeMonths"},
	} {
		text := ownText("สมมติ " + c.name)
		c.with(&text)
		if got := refusal(s.write(t.Context(), owner, false, 1, labelapi.OwnLabelWritten{DrugKey: s.page(t, owner, 1).DrugKey, Text: text})); got != c.want {
			t.Errorf("LBL-03/S27 %s: %s, want %s", c.name, got, c.want)
		}
	}
	if own := s.page(t, owner, 1).Own; len(own) != 4 || own[0].Revisions[0].Text.Lines[1].Text != "ข้อความสมมติ ½ หน่วย" || *own[0].Revisions[0].Text.Lines[1].Phrase != "PHR-1" {
		t.Errorf("LBL-03/S27 only those four are there, as somebody typed them: %+v", own)
	}
}

func TestSameOwnLabelTwiceAtOnce(t *testing.T) {
	s, d := branched(t)
	key := s.page(t, owner, 1).DrugKey
	other := `select pg_advisory_xact_lock(hashtextextended('label.own 1', 0)); insert into label.own_label (legal_entity_id, product_id) values (1, 1);
		insert into label.own_revision (legal_entity_id, own_label_id, number, drug_key, name, audience, written_by) values (1, 1, 1, '` + key + `', 'ฉลากร้านสมมติ', 'any', 1);
		insert into label.own_line (legal_entity_id, revision_id, position, field, text_th) values (1, 1, 1, 'dose', 'ร่างสมมติ')`
	err := dbtest.Meanwhile(t, d.Owner, other, func() error {
		return s.write(t.Context(), owner, false, 1, labelapi.OwnLabelWritten{DrugKey: key, Text: ownText("ร่างสมมติ")})
	})
	if got := refusal(err) + " " + s.said(t, pharm, 1); got != "<nil> 1v1 1?" {
		t.Errorf("LBL-03/S32 the same request twice at once: %s", got)
	}
}

func TestOwnLabelInUse(t *testing.T) {
	s, d := branched(t)
	bare := product{kind: "drug", form: "tablet", route: "oral", in: `[["MADE-UP-1", 5, "mg"]]`, isPartial: true}.add(t, d) // nobody knows all that is in it, so the central data has none
	exec(t, d, "insert into catalog.shop_product (shop_id, product_id) select s, $1 from unnest(array[1, 3, 4]) s", bare)
	exec(t, d, addPhrase, "PHR-1", "ข้อความสมมติ {n}")
	exec(t, d, newestPhrase)
	saves := func(who db.Actor, product, id int64, change ...func(*labelapi.OwnText)) string {
		t.Helper()
		page, typed := s.page(t, who, product), labelapi.OwnLabelWritten{Text: ownText("สมมติ")}
		for _, l := range page.Own {
			if l.Id == id {
				typed.Id, typed.Version = &id, l.Version
			}
		}
		for _, c := range change {
			c(&typed.Text)
		}
		typed.DrugKey = page.DrugKey
		return refusal(s.write(t.Context(), who, who.Staff == pharm.Staff, product, typed))
	}
	says := func(text string) func(*labelapi.OwnText) { return func(o *labelapi.OwnText) { o.Lines[0].Text = text } }
	of := func(audience labelapi.LabelAudience) func(*labelapi.OwnText) {
		return func(o *labelapi.OwnText) { o.Audience = audience }
	}
	phrased := func(o *labelapi.OwnText) {
		code := "PHR-1"
		o.Lines = append(o.Lines, labelapi.OwnLine{Field: "warning", Text: "ข้อความสมมติ 1", Phrase: &code, Numbers: []labelapi.OwnNumber{{Mark: "n", Value: "1"}}})
	}
	decides := func(product, id int64, what labelapi.OwnLabelDecisionDecision) string {
		t.Helper()
		typed := labelapi.OwnLabelDecision{Id: id, Decision: what}
		for _, l := range s.page(t, pharm, product).Own {
			if l.Id == id {
				typed.Version = l.Version
			}
		}
		if what == labelapi.Refuse {
			typed.Reason = new("เหตุผลสมมติ")
		}
		return refusal(s.decide(t.Context(), pharm, product, typed))
	}
	changed := func() string {
		return refusal(db.New(d.App).Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error { return DrugChanged(ctx, tx, 1) }))
	}
	// told is what a device has: of each product its labels, what was chosen, and ! when somebody has to choose again. The words are of those that the shop wrote.
	told := func(who db.Actor) string {
		t.Helper()
		set, all := s.set(t, who, labelapi.LabelSet{}), []string{}
		words := map[string]string{}
		for _, l := range *set.Texts {
			if words[l.Code] = l.Code; strings.HasPrefix(l.Code, "OWN-") {
				words[l.Code] = fmt.Sprintf("%s=%s", l.Code, l.Lines[0].Text)
				if !l.IsChecked {
					t.Errorf("LBL-03/S37 %s is not said to be checked", l.Code)
				}
			}
		}
		for _, p := range *set.Products {
			one := []string{}
			for _, c := range append(p.Labels, p.ToChoose...) {
				one = append(one, words[c])
			}
			for _, c := range p.Chosen {
				one = append(one, string(c.Audience)+":"+c.Code)
			}
			if p.IsToChooseAgain {
				one = append(one, "!")
			}
			if (p.NoneBecause == nil) != (len(p.Labels) > 0) {
				t.Errorf("LBL-03/S37 product %d has %v, and why it has none is %v", p.Id, p.Labels, p.NoneBecause)
			}
			all = append(all, strings.Join(one, " "))
		}
		return strings.Join(all, " / ")
	}
	const none = "L1 L2 L4 / L3 L4 / "
	other := told(otherTill)
	for _, c := range []struct {
		name string
		do   func() string
		want string
		told string // to the devices of both shops of the legal entity
		ids  string // to choose again
		news bool   // whether the key of product 1 is another one
	}{
		{"LBL-03/S37 OFF-01/S389 a draft", func() string { return saves(owner, 1, 0, says("หนึ่ง")) }, "<nil>", none, "[]", false},
		{"LBL-03/S37 OFF-01/S389 accepted", func() string { return decides(1, 1, labelapi.Accept) }, "<nil>", "OWN-1=หนึ่ง L1 L2 L4 / L3 L4 / ", "[]", true},
		{"LBL-03/S37 a draft after that", func() string { return saves(owner, 1, 1, says("สอง")) }, "<nil>", "OWN-1=หนึ่ง L1 L2 L4 / L3 L4 / ", "[]", false},
		{"LBL-03/S37 and refused", func() string { return decides(1, 1, labelapi.Refuse) }, "<nil>", "OWN-1=หนึ่ง L1 L2 L4 / L3 L4 / ", "[]", false},
		{"LBL-03/S37 the central data has none", func() string { return saves(pharm, bare, 0, says("สาม")) }, "<nil>", "OWN-1=หนึ่ง L1 L2 L4 / L3 L4 / OWN-2=สาม", "[]", false},
		{"LBL-03/S38 chosen", func() string { return s.pick(t, pharm, 1, "adult", "", "OWN-1") }, "<nil>", "OWN-1=หนึ่ง L1 L2 L4 adult:OWN-1 / L3 L4 / OWN-2=สาม", "[]", true},
		{"LBL-03/S38 of another product", func() string {
			code, release := "OWN-2", int32(1)
			return refusal(s.choose(t.Context(), pharm, 1, labelapi.LabelChoice{DrugKey: s.page(t, pharm, 1).DrugKey, Audience: "any", Code: &code, Release: &release}))
		}, "invalid code", "OWN-1=หนึ่ง L1 L2 L4 adult:OWN-1 / L3 L4 / OWN-2=สาม", "[]", false},
		{"LBL-03/S38 of another legal entity", func() string { return s.pick(t, fourth, 1, "any", "", "OWN-1") }, "invalid code", "OWN-1=หนึ่ง L1 L2 L4 adult:OWN-1 / L3 L4 / OWN-2=สาม", "[]", false},
		{"LBL-03/S39 other words", func() string { return saves(pharm, 1, 1, says("สี่")) }, "<nil>", "OWN-1=สี่ L1 L2 L4 adult:OWN-1 / L3 L4 / OWN-2=สาม", "[]", true},
		{"LBL-03/S38 the revision before", func() string {
			code, release := "OWN-1", int32(1)
			return refusal(s.choose(t.Context(), pharm, 1, labelapi.LabelChoice{DrugKey: s.page(t, pharm, 1).DrugKey, Audience: "any", Code: &code, Release: &release}))
		}, "label_changed", "OWN-1=สี่ L1 L2 L4 adult:OWN-1 / L3 L4 / OWN-2=สาม", "[]", false},
		{"LBL-03/S39 OFF-01/S390 for others", func() string { return saves(pharm, 1, 1, says("สี่"), of("adult")) }, "<nil>", "OWN-1=สี่ L1 L2 L4 ! / L3 L4 / OWN-2=สาม", "[1]", true},
		{"LBL-03/S38 of adults, to children", func() string { return s.pick(t, pharm, 1, "child", "", "OWN-1") }, "invalid audience", "OWN-1=สี่ L1 L2 L4 ! / L3 L4 / OWN-2=สาม", "[1]", false},
		{"OFF-01/S390 chosen again", func() string { return s.pick(t, pharm, 1, "adult", "", "OWN-1") }, "<nil>", "OWN-1=สี่ L1 L2 L4 adult:OWN-1 / L3 L4 / OWN-2=สาม", "[]", true},
		{"LBL-03/S40 OFF-01/S390 another drug, and back", changed, "<nil>", "L1 L2 L4 ! / L3 L4 / OWN-2=สาม", "[1]", true},
		{"LBL-03/S40 nobody wants the choice any more, and the label is still of before", func() string { return s.pick(t, pharm, 1, "adult", "", "") }, "<nil>", "L1 L2 L4 ! / L3 L4 / OWN-2=สาม", "[1]", true},
		{"LBL-03/S40 written again", func() string { return saves(pharm, 1, 1, says("ห้า"), phrased) }, "<nil>", "OWN-1=ห้า L1 L2 L4 / L3 L4 / OWN-2=สาม", "[]", true},
		{"LBL-03/S41 a draft with the phrase", func() string { return saves(owner, 2, 0, says("หก"), phrased) }, "<nil>", "OWN-1=ห้า L1 L2 L4 / L3 L4 / OWN-2=สาม", "[]", false},
		{"LBL-03/S41 newer words", func() string {
			exec(t, d, addPhrase, "PHR-1", "ข้อความใหม่สมมติ {n}")
			exec(t, d, newestPhrase)
			return decides(2, 3, labelapi.Accept)
		}, "phrase_changed", "OWN-1=ห้า L1 L2 L4 / L3 L4 / OWN-2=สาม", "[]", false},
		{"LBL-03/S41 withdrawn", func() string {
			exec(t, d, "update drugref.content set withdrawn_at = now(), withdrawn_reason = 'สมมติ' where code = 'PHR-1'")
			return decides(2, 3, labelapi.Accept)
		}, "phrase_changed", "L1 L2 L4 ! / L3 L4 / OWN-2=สาม", "[1]", false},
		{"LBL-03/S40 ended", func() string { return decides(1, 1, labelapi.End) }, "<nil>", "L1 L2 L4 / L3 L4 / OWN-2=สาม", "[]", true},
	} {
		key := asks(t, d, pharm, Keys)[1]
		if got := c.do(); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
		for _, who := range []db.Actor{till, thirdTill} {
			if got, ids := told(who), fmt.Sprint(again(t, d, db.Actor{Shop: who.Shop, Staff: 3})); got != c.told || ids != c.ids {
				t.Errorf("%s, in shop %d: %q and %s, want %q and %s", c.name, who.Shop, got, ids, c.told, c.ids)
			}
		}
		if is := asks(t, d, pharm, Keys)[1] != key; is != c.news {
			t.Errorf("OFF-01/S389 %s: the key is another one: %t", c.name, is)
		}
		if got := told(otherTill); got != other {
			t.Errorf("LBL-03/S37 %s: the other legal entity has %q", c.name, got)
		}
	}
	if got := s.page(t, pharm, bare); len(got.Labels) != 1 || got.Labels[0].Code != "OWN-2" || got.NoneBecause != nil {
		t.Errorf("LBL-03/S37 the page of a product without a central label: %+v", got)
	}
}

func TestOwnLabelSentAgain(t *testing.T) {
	s, d := branched(t)
	writes := func(who db.Actor, line, drugKey string) string {
		return refusal(s.write(t.Context(), who, who.Staff == pharm.Staff, 1, labelapi.OwnLabelWritten{DrugKey: drugKey, Text: ownText(line)}))
	}
	one, key := int64(1), s.page(t, pharm, 1).DrugKey
	edits := func() string {
		return refusal(s.write(t.Context(), owner, false, 1, labelapi.OwnLabelWritten{Id: &one, Version: 1, DrugKey: key, Text: ownText("สอง")}))
	}
	if got := writes(owner, "หนึ่ง", key) + edits() + writes(owner, "หนึ่ง", key) + " " + s.said(t, pharm, 1); got != "<nil><nil><nil> 1v2 2? 1?" {
		t.Errorf("LBL-03/S45 the first one comes again after another revision: %s", got)
	}
	if got := writes(pharm, "สอง", key) + " " + s.said(t, pharm, 1); got != "<nil> 1v3 3+ 2? 1?" {
		t.Errorf("LBL-03/S45 a pharmacist writes what waits: %s", got)
	}
	if got := writes(owner, "สาม", key); got != "<nil>" {
		t.Fatal(got)
	}
	why := "เหตุผลสมมติ"
	if err := s.decide(t.Context(), pharm, 1, labelapi.OwnLabelDecision{Id: 2, Version: 1, Decision: labelapi.Refuse, Reason: &why}); err != nil {
		t.Fatal(err)
	}
	if got := writes(owner, "สาม", key) + " " + s.said(t, pharm, 1); got != "changed 1v3 3+ 2? 1?, 2v2 1-" {
		t.Errorf("LBL-03/S45 after it was refused: %s", got)
	}
	if err := db.New(d.App).Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error { return DrugChanged(ctx, tx, 1) }); err != nil {
		t.Fatal(err)
	}
	if got := writes(pharm, "สอง", key); got != "drug_changed" {
		t.Errorf("LBL-03/S44 the same words, for the drug before: %s", got)
	}
	exec(t, d, "update catalog.shop_product set suspended = true, suspended_reason = 'x' where product_id = 1 and shop_id = 1")
	if got := writes(owner, "สี่", s.page(t, pharm, 1).DrugKey) + fmt.Sprint(asks(t, d, pharm, ToDecide), asks(t, d, third, ToDecide)); got != "<nil>[] [1]" {
		t.Errorf("LBL-03/S46 a product that this shop does not sell now: %s", got)
	}
	exec(t, d, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'edit-products', false)")
	for _, what := range []labelapi.OwnLabelDecisionDecision{labelapi.Accept, labelapi.Refuse, labelapi.End} {
		typed := labelapi.OwnLabelDecision{Id: 3, Version: 1, Decision: what}
		if what == labelapi.Refuse {
			typed.Reason = &why
		}
		if got := refusal(s.decide(t.Context(), pharm, 1, typed)); got != "forbidden" {
			t.Errorf("LBL-03/S42 %s of somebody who may not read it: %s", what, got)
		}
	}
	if got := refusal(s.decide(t.Context(), third, 1, labelapi.OwnLabelDecision{Id: 3, Version: 1, Decision: labelapi.Accept})); got != "<nil>" {
		t.Errorf("LBL-03/S42 with both rights: %s", got)
	}
}

func TestChosenOwnLabelForAnotherAge(t *testing.T) {
	s, d := branched(t)
	for id, product := range []int64{1, 2} {
		code := fmt.Sprint(ofShop, id+1)
		saves := func(from int32) {
			t.Helper()
			page := s.page(t, pharm, product)
			typed := labelapi.OwnLabelWritten{DrugKey: page.DrugKey, Text: ownText("สมมติ")}
			if typed.Text.MinAgeMonths = &from; len(page.Own) > 0 {
				typed.Id, typed.Version = &page.Own[0].Id, page.Own[0].Version
			}
			if err := s.write(t.Context(), pharm, true, product, typed); err != nil {
				t.Fatal(err)
			}
		}
		// told is from which age the device has it, what is chosen and what has to be chosen again, there and in the pending work.
		told := func() string {
			t.Helper()
			set, its := s.set(t, till, labelapi.LabelSet{}), (*labelapi.LabelsOfProduct)(nil)
			for n, p := range *set.Products {
				if p.Id == product {
					its = &(*set.Products)[n]
				}
			}
			from := "-"
			for _, l := range *set.Texts {
				if l.Code == code && slices.Contains(its.Labels, code) && l.MinAgeMonths != nil {
					from = fmt.Sprint(*l.MinAgeMonths)
				}
			}
			return fmt.Sprint(from, " ", words(its.Chosen), " ", its.IsToChooseAgain, " ", slices.Contains(again(t, d, pharm), fmt.Sprint(product)))
		}
		chosen := " child:" + code + " false false"
		saves(12)
		if got := s.pick(t, pharm, product, "child", "", code) + " " + told(); got != "<nil> 12"+chosen {
			t.Errorf("LBL-03/S38 product %d: %s", product, got)
		}
		if saves(24); told() != "24  true true" {
			t.Errorf("LBL-03/S39 product %d for another age: %s", product, told())
		}
		if got := s.pick(t, pharm, product, "child", "", code) + " " + told(); got != "<nil> 24"+chosen {
			t.Errorf("LBL-03/S39 product %d chosen again: %s", product, got)
		}
		own := s.page(t, pharm, product).Own[0]
		if err := s.decide(t.Context(), pharm, product, labelapi.OwnLabelDecision{Id: own.Id, Version: own.Version, Decision: labelapi.End}); err != nil || told() != "-  true true" {
			t.Errorf("LBL-03/S39 product %d ended while it is chosen: %v %s", product, err, told())
		}
		if got := s.pick(t, pharm, product, "child", "", "") + " " + told(); got != "<nil> -  false false" {
			t.Errorf("LBL-03/S39 product %d not chosen any more: %s", product, got)
		}
	}
}

func TestPharmacistSendsOldWords(t *testing.T) {
	s, _ := branched(t)
	for _, product := range []int64{1, 2} {
		first := int64(0) // the id of the first label of this product
		// does writes in the label with this place among those of the product, or a new one for 0.
		does := func(who db.Actor, place int64, line string) string {
			t.Helper()
			page := s.page(t, who, product)
			typed := labelapi.OwnLabelWritten{DrugKey: page.DrugKey, Text: ownText(line)}
			for _, l := range page.Own {
				if l.Id == first+place-1 && place > 0 {
					typed.Id, typed.Version = &l.Id, l.Version
				}
			}
			got := refusal(s.write(t.Context(), who, who.Staff == pharm.Staff, product, typed))
			if all := s.page(t, who, product).Own; first == 0 && len(all) > 0 {
				first = all[0].Id
			}
			return got
		}
		decides := func(place int64, what labelapi.OwnLabelDecisionDecision) string {
			t.Helper()
			for _, l := range s.page(t, pharm, product).Own {
				if l.Id == first+place-1 {
					typed := labelapi.OwnLabelDecision{Id: l.Id, Version: l.Version, Decision: what}
					if what == labelapi.Refuse {
						typed.Reason = new("เหตุผลสมมติ")
					}
					return refusal(s.decide(t.Context(), pharm, product, typed))
				}
			}
			return "not there"
		}
		has := func() string {
			var all []string
			for _, l := range s.page(t, pharm, product).Own {
				one := fmt.Sprint(l.Id-first+1, ":")
				for _, v := range l.Revisions {
					mark := "?"
					if v.IsAccepted != nil {
						mark = map[bool]string{true: "+", false: "-"}[*v.IsAccepted]
					}
					one += v.Text.Lines[0].Text + mark
				}
				all = append(all, one)
			}
			return strings.Join(all, " ")
		}
		for _, c := range []struct{ name, got, want string }{
			{"written", does(pharm, 0, "a1"), "<nil>"},
			{"the same request again", does(pharm, 0, "a1"), "<nil>"},
			{"a draft after it", does(owner, 1, "a2"), "<nil>"},
			{"what is used still", does(pharm, 0, "a1") + " " + has(), "<nil> 1:a2?a1+"},
			{"replaced", does(pharm, 1, "a3"), "<nil>"},
			{"what was used", does(pharm, 0, "a1") + " " + has(), "changed 1:a3+a2?a1+"},
			{"a draft that was replaced", does(pharm, 0, "a2") + " " + has(), "changed 1:a3+a2?a1+"},
			{"the same of who wrote the draft", does(owner, 0, "a2") + " " + has(), "<nil> 1:a3+a2?a1+"},
			{"a draft", does(owner, 0, "b1"), "<nil>"},
			{"refused", decides(2, labelapi.Refuse), "<nil>"},
			{"what was refused", does(pharm, 0, "b1") + does(owner, 0, "b1") + " " + has(), "changedchanged 1:a3+a2?a1+ 2:b1-"},
			{"replaced after that", does(pharm, 2, "b2"), "<nil>"},
			{"what was refused before", does(pharm, 0, "b1") + does(owner, 0, "b1") + " " + has(), "changedchanged 1:a3+a2?a1+ 2:b2+b1-"},
			{"a draft that waits", does(owner, 0, "c"), "<nil>"},
			{"the same words in another label", does(owner, 1, "c") + does(owner, 1, "a4"), "<nil><nil>"},
			{"it accepts the one that waits", does(pharm, 0, "c") + " " + has(), "<nil> 1:a4?c?a3+a2?a1+ 2:b2+b1- 3:c+c?"},
			{"ended", decides(3, labelapi.End), "<nil>"},
			{"it does not come back, but for the draft of the other label", does(owner, 0, "c") + " " + has(), "<nil> 1:a4?c?a3+a2?a1+ 2:b2+b1-"},
			{"ended too", decides(1, labelapi.End) + decides(2, labelapi.End), "<nil><nil>"},
			{"nothing comes back", does(pharm, 0, "a3") + does(pharm, 0, "b2") + does(owner, 0, "c") + " " + has(), "changedchangedchanged "},
			{"other words do", does(pharm, 0, "d"), "<nil>"},
		} {
			if c.got != c.want {
				t.Errorf("LBL-03/S45 product %d, %s: %q, want %q", product, c.name, c.got, c.want)
			}
		}
	}
}

func TestDraftThatCannotBeAccepted(t *testing.T) {
	s, d := branched(t)
	exec(t, d, addPhrase, "PHR-1", "ข้อความสมมติ {n}")
	exec(t, d, newestPhrase)
	products := []int64{1, 2}
	for id, product := range products {
		typed := labelapi.OwnLabelWritten{DrugKey: s.page(t, pharm, product).DrugKey, Text: ownText("สมมติ")}
		if err := s.write(t.Context(), pharm, true, product, typed); err != nil {
			t.Fatal(err)
		}
		// What no program of today writes: more in one field than can be printed.
		exec(t, d, `with r as (insert into label.own_revision (legal_entity_id, own_label_id, number, drug_key, name, audience, written_by) values (1, $1, 2, $2, 'สมมติ', 'any', 2) returning id)
			insert into label.own_line (legal_entity_id, revision_id, position, field, text_th) select 1, r.id, n, 'dose', repeat('ก', 200) from r, generate_series(1, 2) n`, id+1, typed.DrugKey)
		own := s.page(t, pharm, product).Own[0]
		if got := refusal(s.decide(t.Context(), pharm, product, labelapi.OwnLabelDecision{Id: own.Id, Version: own.Version, Decision: labelapi.Accept})); got == "phrase_changed" || got == "<nil>" {
			t.Errorf("LBL-03/S41 product %d: no phrase changed, and it says %s", product, got)
		}
		phrase := "PHR-1"
		typed.Id, typed.Version, typed.Text.Lines = &own.Id, own.Version, []labelapi.OwnLine{{Field: "dose", Text: "ข้อความสมมติ 1", Phrase: &phrase, Numbers: []labelapi.OwnNumber{{Mark: "n", Value: "1"}}}}
		if err := s.write(t.Context(), pharm, true, product, typed); err != nil {
			t.Fatal(err)
		}
	}
	lost := func() (all string) {
		for _, product := range products {
			for _, v := range s.page(t, pharm, product).Own[0].Revisions {
				all += fmt.Sprint(product, ":", v.Number, " ", v.IsWithdrawn, " ")
			}
		}
		return all
	}
	if got := lost(); strings.Contains(got, "true") {
		t.Errorf("LBL-03/S48 nothing was withdrawn: %s", got)
	}
	exec(t, d, "update drugref.content set withdrawn_at = now(), withdrawn_reason = 'สมมติ' where code = 'PHR-1'")
	if got := lost(); got != "1:3 true 1:2 false 1:1 false 2:3 true 2:2 false 2:1 false " {
		t.Errorf("LBL-03/S48 withdrawn: %s", got)
	}
}

// A program of before made the key of a drug without what only the names say.
func TestChosenBeforeTheNamesCounted(t *testing.T) {
	s, d := branched(t)
	partial := product{kind: "drug", form: "tablet", route: "oral", in: `[["MADE-UP-1", 5, "mg"]]`, isPartial: true}.add(t, d)
	unsure := product{kind: "drug", form: "tablet", route: "oral", in: `[["MADE-UP-1", null, null]]`}.add(t, d)
	exec(t, d, "insert into catalog.shop_product (shop_id, product_id) select 1, p from unnest(array[$1::bigint, $2::bigint]) p", partial, unsure)
	all := []int64{1, 2, partial, unsure}
	for id, product := range all {
		if err := s.write(t.Context(), pharm, true, product, labelapi.OwnLabelWritten{DrugKey: s.page(t, pharm, product).DrugKey, Text: ownText("สมมติ")}); err != nil {
			t.Fatal(err)
		}
		if got := s.pick(t, pharm, product, "any", "", fmt.Sprint(ofShop, id+1)); got != "<nil>" {
			t.Fatal(got)
		}
		var its catalog.ToLabel
		if err := db.New(d.App).Read(t.Context(), pharm, func(ctx context.Context, r db.Reader) (err error) {
			its, err = s.goods.WhatToLabel(ctx, r, product)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		plain, err := json.Marshal([]any{its.Form, its.Route, its.IsKit, its.HasNone, its.Ingredients})
		if err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(plain)
		before := base64.RawURLEncoding.EncodeToString(sum[:12]) + ".0"
		exec(t, d, "update label.product_label set drug_key = $2 where product_id = $1", product, before)
		exec(t, d, "update label.own_revision r set drug_key = $2 from label.own_label w where w.id = r.own_label_id and w.product_id = $1", product, before)
	}
	if got, want := fmt.Sprint(again(t, d, pharm)), fmt.Sprint([]int64{partial, unsure}); got != want {
		t.Errorf("LBL-03/S47 to choose again: %s, want %s", got, want)
	}
	for id, product := range all {
		code, isKnown := fmt.Sprint(ofShop, id+1), product < partial
		if got := s.page(t, pharm, product); (words(got.Chosen) == "any:"+code) != isKnown || (len(got.ToChooseAgain) == 0) != isKnown {
			t.Errorf("LBL-03/S47 product %d chosen before: %+v", product, got.Chosen)
		}
		old := dbtest.Rows(t, d.Owner, fmt.Sprintf("select left(md5(string_agg(said, ' ' order by said)), 12) from (select 'chosen ' || id || ' ' || version as said from label.product_label where product_id = %d union all select 'own ' || max(r.id) from label.own_label w join label.own_revision r on r.own_label_id = w.id where w.product_id = %d) x", product, product))
		if key := asks(t, d, pharm, Keys)[product]; strings.HasSuffix(key, "."+strings.Trim(old, "() \n")) || !strings.Contains(key, ".") {
			t.Errorf("LBL-03/S47 product %d: a device with the labels of before does not ask again: %s", product, key)
		}
	}
}

func TestPhrasesToChoose(t *testing.T) {
	s, d := branched(t)
	for _, one := range [][2]string{{"PHR-1", "คำเดิมสมมติ"}, {"PHR-1", "สมมติ {m} ถึง {n} และ {m}"}, {"PHR-2", "ถูกถอนสมมติ"}, {"PHR-3", "หัวข้อสมมติ"}, {"PHR-4", "หน่วยสมมติ"}, {"PHR-5", "ประกาศสมมติ"}, {"PHR-6", "เก็บสมมติ"}} {
		exec(t, d, addPhrase, one[0], one[1])
	}
	exec(t, d, newestPhrase)
	exec(t, d, "update drugref.content set withdrawn_at = now(), withdrawn_reason = 'สมมติ' where code = 'PHR-2'")
	exec(t, d, `update drugref.phrase p set part = v.part from (values ('PHR-3', 'heading'), ('PHR-4', 'unit'), ('PHR-5', 'notice'), ('PHR-6', 'storage')) v (code, part)
		join drugref.content c using (code) where p.revision_id = c.current_revision_id`)
	got, err := s.phrases(t.Context(), owner)
	if want := `{[{PHR-1 [m n] usage สมมติ {m} ถึง {n} และ {m}} {PHR-6 [] storage เก็บสมมติ}] []}`; err != nil || fmt.Sprint(got) != want {
		t.Errorf("LBL-03/S93 got %v %v, want %s", got, err, want)
	}
}
