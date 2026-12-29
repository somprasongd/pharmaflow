package label

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labeldb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const ownWritten, ownAccepted, ownRefused, ownEnded = "label.own_written", "label.own_accepted", "label.own_refused", "label.own_ended"

// ofShop is what the code of a label begins with that a shop wrote. Its number follows.
const ofShop = "OWN-"

// mostPrinted is how many letters the page that prints takes in one field, and likeBarcode is what it does not print (web/src/features/sale).
const mostPrinted = 300

var likeBarcode = regexp.MustCompile(`[0-9]{8}|^[ ()]*([0-9][ ()]*){6,}$`)

// apart tells a code of the central data from the number of a label that a shop wrote.
func apart(code string) (central *string, own *int64) {
	n, isOwn := strings.CutPrefix(code, ofShop)
	if id, err := strconv.ParseInt(n, 10, 64); isOwn && err == nil {
		return nil, &id
	}
	return &code, nil
}

// ownFor is what the legal entity of a transaction wrote for each of these products, with the drafts.
func ownFor(ctx context.Context, r db.Reader, products []int64) (map[int64][]labelapi.OwnLabel, error) {
	q := labeldb.New(r)
	rows, err := q.ListOwn(ctx, products)
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	var revisions, asked []int64
	for _, v := range rows {
		revisions = append(revisions, v.ID)
	}
	lines, err := q.ListOwnLines(ctx, revisions)
	if err != nil {
		return nil, err
	}
	for _, n := range lines {
		if n.PhraseRevisionID != nil {
			asked = append(asked, *n.PhraseRevisionID)
		}
	}
	found, err := drugref.New().Phrases(ctx, r, nil, asked)
	if err != nil {
		return nil, err
	}
	phrases, said, all := map[int64]drugref.Phrase{}, map[int64][]labelapi.OwnLine{}, map[int64][]labelapi.OwnLabel{}
	for _, p := range found {
		phrases[p.Revision] = p
	}
	for _, n := range lines {
		one := labelapi.OwnLine{Field: labelapi.LabelLineField(n.Field), Numbers: map[string]string{}}
		if err := json.Unmarshal(n.Numbers, &one.Numbers); err != nil {
			return nil, err
		}
		if n.TextTh != nil {
			one.Text = *n.TextTh
		} else {
			its := phrases[*n.PhraseRevisionID]
			one.Phrase = &its.Code
			one.Text, _ = its.With(one.Numbers)
		}
		said[n.RevisionID] = append(said[n.RevisionID], one)
	}
	for _, v := range rows { // the last revision of each comes first
		its, code := all[v.ProductID], ofShop+strconv.FormatInt(v.LabelID, 10)
		if len(its) == 0 || its[len(its)-1].Code != code {
			its = append(its, labelapi.OwnLabel{Code: code, Version: v.Version})
		}
		l := &its[len(its)-1]
		l.Revisions = append(l.Revisions, labelapi.OwnRevision{Number: v.Number, DrugKey: v.DrugKey, IsAccepted: v.IsAccepted, Reason: v.Reason, WrittenAt: v.WrittenAt.Time,
			Text: labelapi.OwnText{Name: v.Name, Audience: labelapi.LabelAudience(v.Audience), MinAgeMonths: v.MinAgeMonths, MaxAgeMonths: v.MaxAgeMonths, Lines: said[v.ID]}})
		if v.DecidedAt.Valid {
			l.Revisions[len(l.Revisions)-1].DecidedAt = &v.DecidedAt.Time
		}
		all[v.ProductID] = its
	}
	return all, nil
}

// written is the labels of the shop that are used for a product: of each the last revision that a pharmacist accepted. isOld: one was accepted for the product as it was before.
func (c choices) written(product int64) (used []labelapi.DrugLabel, isOld bool) {
	for _, l := range c.own[product] {
		at := slices.IndexFunc(l.Revisions, func(v labelapi.OwnRevision) bool { return v.IsAccepted != nil && *v.IsAccepted })
		if at < 0 {
			continue
		} else if l.Revisions[at].DrugKey != c.keys[product] {
			isOld = true
			continue
		}
		v := l.Revisions[at]
		one := labelapi.DrugLabel{Code: l.Code, Release: v.Number, IsOwn: true, IsChecked: true, Name: v.Text.Name, Audience: v.Text.Audience, MinAgeMonths: v.Text.MinAgeMonths, MaxAgeMonths: v.Text.MaxAgeMonths,
			DoseSource: labelapi.Prescriber, Lines: []labelapi.LabelLine{}, Sources: []labelapi.LabelSource{}}
		for _, n := range v.Text.Lines {
			one.HasDose = one.HasDose || n.Field == labelapi.Dose
			one.Lines = append(one.Lines, labelapi.LabelLine{Field: n.Field, Text: n.Text})
		}
		used = append(used, one)
	}
	return used, isOld
}

// with adds the labels that the shop wrote for a product to those of the central data that fit it.
func (c choices) with(product int64, fits drugref.Match) drugref.Match {
	used, _ := c.written(product)
	for n, l := range used {
		fits.Exact, fits.Why = slices.Insert(fits.Exact, n, l.Code), ""
	}
	return fits
}

// checked cleans what somebody typed, and gives the lines as they are saved.
func (s *Service) checked(ctx context.Context, r db.Reader, typed labelapi.OwnText) (labelapi.OwnText, []labeldb.AddOwnLineParams, error) {
	var wrong []problem.Field
	no := func(name, message string) {
		wrong = append(wrong, problem.Field{Name: "text." + name, Message: message})
	}
	if name, ok := org.Detail(&typed.Name, 100); !ok || name == nil {
		no("name", "ใส่ชื่อฉลากไม่เกิน 100 ตัวอักษร")
	} else {
		typed.Name = *name
	}
	if !typed.Audience.Valid() {
		no("audience", "เลือกว่าฉลากนี้สำหรับใคร")
	}
	from, below := typed.MinAgeMonths, typed.MaxAgeMonths
	if from != nil && *from < 1 || below != nil && (*below < 1 || from != nil && *from >= *below) {
		no("maxAgeMonths", "ใส่อายุเป็นเดือนตั้งแต่ 1 และอายุที่เริ่มใช้ต้องน้อยกว่าอายุที่เลิกใช้")
	}
	if len(typed.Lines) == 0 || len(typed.Lines) > 20 {
		no("lines", "ใส่ข้อความ 1 ถึง 20 บรรทัด")
	}
	var codes []string
	for _, l := range typed.Lines {
		if l.Phrase != nil {
			codes = append(codes, *l.Phrase)
		}
	}
	found, err := s.drugs.Phrases(ctx, r, codes, nil)
	if err != nil {
		return typed, nil, err
	}
	phrases, fields := map[string]drugref.Phrase{}, map[labelapi.LabelLineField]string{}
	for _, p := range found {
		phrases[p.Code] = p
	}
	lines, all := slices.Clone(typed.Lines), make([]labeldb.AddOwnLineParams, len(typed.Lines))
	for n := range lines {
		l, at := &lines[n], fmt.Sprintf("lines.%d", n)
		if l.Numbers == nil {
			l.Numbers = map[string]string{}
		}
		all[n] = labeldb.AddOwnLineParams{Position: int32(n + 1), Field: string(l.Field)} //nolint:gosec // 20 at most
		if l.Phrase != nil {
			its := phrases[*l.Phrase]
			if text, ok := its.With(l.Numbers); !ok || text != l.Text {
				no(at, "ตัวเลขไม่ครบหรือเกิน หรือข้อความกลางเปลี่ยนไปแล้ว เลือกข้อความและใส่ตัวเลขใหม่")
			}
			all[n].Phrase = &its.Revision
		} else if text, ok := org.Detail(&l.Text, mostPrinted); !ok || text == nil || strings.ContainsAny(l.Text, "{}") || len(l.Numbers) > 0 {
			no(at, "ใส่ข้อความไม่เกิน 300 ตัวอักษร และไม่มีวงเล็บปีกกา")
		} else {
			l.Text, all[n].Text = *text, text
		}
		if all[n].Numbers, err = json.Marshal(l.Numbers); err != nil {
			return typed, nil, err
		}
		fields[l.Field] = strings.TrimSpace(fields[l.Field] + " " + l.Text)
		if whole := fields[l.Field]; !l.Field.Valid() || utf8.RuneCountInString(whole) > mostPrinted || likeBarcode.MatchString(whole) {
			no(at, "ข้อความของช่องนี้รวมกันต้องไม่เกิน 300 ตัวอักษร และไม่มีเลขเหมือน Barcode จึงจะพิมพ์ได้")
		}
	}
	if typed.Lines = lines; len(wrong) > 0 {
		return typed, nil, problem.Wrong(wrong...)
	}
	return typed, all, nil
}

// write saves a new label, or a new revision of one. Of a pharmacist it is accepted at once.
func (s *Service) write(ctx context.Context, who db.Actor, isPharmacist bool, id int64, typed labelapi.OwnLabelWritten) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		rights := []org.Right{org.EditGoods}
		if isPharmacist {
			rights = append(rights, org.Classify)
		}
		if err := org.LockRights(ctx, tx, rights...); err != nil {
			return err
		}
		made, err := s.madeFor(ctx, tx, id)
		if err != nil {
			return err
		}
		text, lines, err := s.checked(ctx, tx, typed.Text)
		if err != nil {
			return err
		}
		var own *int64
		number := int32(1)
		for _, l := range made.own[id] {
			if typed.Code != nil && *typed.Code != l.Code {
				continue
			}
			last := l.Revisions[0]
			if isDone := last.IsAccepted == nil && !isPharmacist || last.IsAccepted != nil && *last.IsAccepted; isDone && last.DrugKey == typed.DrugKey && reflect.DeepEqual(last.Text, text) {
				return nil // the same once more
			} else if typed.Code != nil {
				_, own = apart(l.Code)
				number = last.Number + 1
			}
		}
		if typed.DrugKey != made.keys[id] {
			return errDrugChanged
		} else if typed.Code != nil && own == nil {
			return errChanged
		} else if err := audit.Do(ctx, tx, ownWritten, ""); err != nil {
			return err
		}
		q, of := labeldb.New(tx), int64(0)
		if own != nil {
			of = *own
			err = unlessChanged(q.ChangeOwn(ctx, labeldb.ChangeOwnParams{ID: of, Version: typed.Version, By: who.Staff}))
		} else {
			of, err = q.AddOwn(ctx, id)
		}
		if err != nil {
			return err
		}
		revision, err := q.AddOwnRevision(ctx, labeldb.AddOwnRevisionParams{Label: of, Number: number, DrugKey: typed.DrugKey, Name: text.Name, Audience: string(text.Audience), MinAge: text.MinAgeMonths, MaxAge: text.MaxAgeMonths, By: who.Staff, IsAccepted: isPharmacist})
		for _, n := range lines {
			if n.Revision = revision; err == nil {
				err = q.AddOwnLine(ctx, n)
			}
		}
		return err
	})
}

// decide is what a pharmacist says about the last draft of a label, or that nobody wants the label any more.
func (s *Service) decide(ctx context.Context, who db.Actor, id int64, typed labelapi.OwnLabelDecision) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.Classify); err != nil {
			return err
		}
		action := map[labelapi.OwnLabelDecisionDecision]string{labelapi.Accept: ownAccepted, labelapi.Refuse: ownRefused, labelapi.End: ownEnded}[typed.Decision]
		if action == "" {
			return problem.Wrong(problem.Field{Name: "decision", Message: "เลือกว่ารับ ไม่รับ หรือเลิกใช้"})
		}
		reason, ok := org.Detail(typed.Reason, 200)
		if !ok || (reason != nil) != (action == ownRefused) {
			return problem.Wrong(problem.Field{Name: "reason", Message: "ไม่รับร่างต้องบอกเหตุผลไม่เกิน 200 ตัวอักษร อย่างอื่นไม่ต้องใส่"})
		}
		made, err := s.madeFor(ctx, tx, id)
		if err != nil {
			return err
		}
		at := slices.IndexFunc(made.own[id], func(l labelapi.OwnLabel) bool { return l.Code == typed.Code })
		if at < 0 {
			return errChanged
		}
		last := made.own[id][at].Revisions[0]
		if action != ownEnded && last.IsAccepted != nil {
			return errChanged
		} else if action == ownAccepted && last.DrugKey != made.keys[id] {
			return errDrugChanged
		} else if err := audit.Do(ctx, tx, action, ""); err != nil { // the reason may repeat the text, and the row keeps it
			return err
		}
		q := labeldb.New(tx)
		_, own := apart(typed.Code)
		if err := unlessChanged(q.ChangeOwn(ctx, labeldb.ChangeOwnParams{ID: *own, Version: typed.Version, By: who.Staff, IsEnd: action == ownEnded})); err != nil || action == ownEnded {
			return err
		}
		return q.DecideOwn(ctx, labeldb.DecideOwnParams{Label: *own, Number: last.Number, IsAccepted: action == ownAccepted, Reason: reason, By: who.Staff})
	})
}

// ToDecide is the ids of the products with a draft that waits for a pharmacist of the legal entity.
func ToDecide(ctx context.Context, r db.Reader) (ids []string, err error) {
	rows, err := labeldb.New(r).ListWaiting(ctx)
	for _, id := range rows {
		ids = append(ids, strconv.FormatInt(id, 10))
	}
	return ids, err
}
