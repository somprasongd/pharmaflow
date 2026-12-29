package label

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"reflect"
	"regexp"
	"slices"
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

// mostPrinted is how many letters the page that prints takes in one field, and likeBarcode is what it does not print (web/src/features/sale).
const mostPrinted = 300

var likeBarcode = regexp.MustCompile(`[0-9]{8}|^[ ()]*([0-9][ ()]*){6,}$`)

// ownFor is what the legal entity of a transaction wrote for a product, with the drafts. It is for whoever writes or decides, and never for a device.
func ownFor(ctx context.Context, r db.Reader, product int64) (all []labelapi.OwnLabel, err error) {
	q := labeldb.New(r)
	rows, err := q.ListOwn(ctx, product)
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	lines, err := q.ListOwnLines(ctx, product)
	if err != nil {
		return nil, err
	}
	var asked []int64
	for _, n := range lines {
		if n.PhraseRevisionID != nil {
			asked = append(asked, *n.PhraseRevisionID)
		}
	}
	found, err := drugref.New().Phrases(ctx, r, nil, asked)
	if err != nil {
		return nil, err
	}
	phrases, said := map[int64]drugref.Phrase{}, map[int64][]labelapi.OwnLine{}
	for _, p := range found {
		phrases[p.Revision] = p
	}
	for _, n := range lines {
		var numbers map[string]string
		if err := json.Unmarshal(n.Numbers, &numbers); err != nil {
			return nil, err
		}
		one := labelapi.OwnLine{Field: labelapi.LabelLineField(n.Field), Numbers: numbersOf(numbers)}
		if n.TextTh != nil {
			one.Text = *n.TextTh
		} else {
			its := phrases[*n.PhraseRevisionID]
			one.Phrase = &its.Code
			one.Text, _ = its.With(numbers)
		}
		said[n.RevisionID] = append(said[n.RevisionID], one)
	}
	for _, v := range rows { // the last revision of each comes first
		if len(all) == 0 || all[len(all)-1].Id != v.LabelID {
			all = append(all, labelapi.OwnLabel{Id: v.LabelID, Version: v.Version})
		}
		l := &all[len(all)-1]
		l.Revisions = append(l.Revisions, labelapi.OwnRevision{Number: v.Number, DrugKey: v.DrugKey, IsAccepted: v.IsAccepted, Reason: v.Reason, WrittenAt: v.WrittenAt.Time,
			Text: labelapi.OwnText{Name: v.Name, Audience: labelapi.LabelAudience(v.Audience), MinAgeMonths: v.MinAgeMonths, MaxAgeMonths: v.MaxAgeMonths, Lines: said[v.ID]}})
		if v.DecidedAt.Valid {
			l.Revisions[len(l.Revisions)-1].DecidedAt = &v.DecidedAt.Time
		}
	}
	return all, nil
}

// numbersOf is always in the same order, so that the same line is known again.
func numbersOf(line map[string]string) []labelapi.OwnNumber {
	all := []labelapi.OwnNumber{}
	for _, mark := range slices.Sorted(maps.Keys(line)) {
		all = append(all, labelapi.OwnNumber{Mark: mark, Value: line[mark]})
	}
	return all
}

// toChange is the key of what is in a product now and what the shop wrote for it, which nobody else changes before the transaction ends.
func (s *Service) toChange(ctx context.Context, tx *db.Tx, product int64) (drugKey string, own []labelapi.OwnLabel, err error) {
	its, err := s.goods.WhatToLabel(ctx, tx, product)
	if err != nil {
		return "", nil, err
	} else if err := labeldb.New(tx).LockOwn(ctx, product); err != nil {
		return "", nil, err
	}
	made, err := choicesFor(ctx, tx, its)
	if err != nil {
		return "", nil, err
	}
	own, err = ownFor(ctx, tx, product)
	return made.keys[product], own, err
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
	if from, below := typed.MinAgeMonths, typed.MaxAgeMonths; from != nil && *from < 1 || below != nil && (*below < 1 || from != nil && *from >= *below) {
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
		l, at, numbers := &lines[n], fmt.Sprintf("lines.%d", n), map[string]string{}
		for _, one := range l.Numbers {
			numbers[one.Mark] = one.Value
		}
		l.Numbers = numbersOf(numbers)
		all[n] = labeldb.AddOwnLineParams{Position: int32(n + 1), Field: string(l.Field)} //nolint:gosec // 20 at most
		if l.Phrase != nil {
			its := phrases[*l.Phrase]
			if text, ok := its.With(numbers); !ok || text != l.Text {
				no(at, "ตัวเลขไม่ครบหรือเกิน หรือข้อความกลางเปลี่ยนไปแล้ว เลือกข้อความและใส่ตัวเลขใหม่")
			}
			all[n].Phrase = &its.Revision
		} else if text, ok := org.Detail(&l.Text, mostPrinted); !ok || text == nil || strings.ContainsAny(l.Text, "{}") || len(l.Numbers) > 0 {
			no(at, "ใส่ข้อความไม่เกิน 300 ตัวอักษร และไม่มีวงเล็บปีกกา")
		} else {
			l.Text, all[n].Text = *text, text
		}
		if all[n].Numbers, err = json.Marshal(numbers); err != nil {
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
		rights := map[bool][]org.Right{false: {org.EditGoods}, true: {org.EditGoods, org.Classify}}
		if err := org.LockRights(ctx, tx, rights[isPharmacist]...); err != nil {
			return err
		}
		drugKey, all, err := s.toChange(ctx, tx, id)
		if err != nil {
			return err
		}
		text, lines, err := s.checked(ctx, tx, typed.Text)
		if err != nil {
			return err
		}
		of, number := int64(0), int32(1)
		for _, l := range all {
			if typed.Id != nil && *typed.Id != l.Id {
				continue
			}
			last := l.Revisions[0]
			if isDone := last.IsAccepted == nil && !isPharmacist || last.IsAccepted != nil && *last.IsAccepted; isDone && last.DrugKey == typed.DrugKey && reflect.DeepEqual(last.Text, text) {
				return nil // the same once more
			} else if typed.Id != nil {
				of, number = l.Id, last.Number+1
			}
		}
		if typed.DrugKey != drugKey {
			return errDrugChanged
		} else if typed.Id != nil && of == 0 {
			return errChanged
		} else if err := audit.Do(ctx, tx, ownWritten, ""); err != nil {
			return err
		}
		q := labeldb.New(tx)
		if of != 0 {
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
		drugKey, all, err := s.toChange(ctx, tx, id)
		if err != nil {
			return err
		}
		at := slices.IndexFunc(all, func(l labelapi.OwnLabel) bool { return l.Id == typed.Id })
		if at < 0 {
			return errChanged
		}
		last := all[at].Revisions[0]
		if action != ownEnded && last.IsAccepted != nil {
			return errChanged
		} else if action == ownAccepted && last.DrugKey != drugKey {
			return errDrugChanged
		} else if err := audit.Do(ctx, tx, action, ""); err != nil { // the reason may repeat the text, and the row keeps it
			return err
		}
		q := labeldb.New(tx)
		if err := unlessChanged(q.ChangeOwn(ctx, labeldb.ChangeOwnParams{ID: typed.Id, Version: typed.Version, By: who.Staff, IsEnd: action == ownEnded})); err != nil || action == ownEnded {
			return err
		}
		return q.DecideOwn(ctx, labeldb.DecideOwnParams{Label: typed.Id, Number: last.Number, IsAccepted: action == ownAccepted, Reason: reason, By: who.Staff})
	})
}

// ToDecide is the ids of the products with a draft that waits for a pharmacist of the legal entity.
func ToDecide(ctx context.Context, r db.Reader) ([]string, error) {
	return labeldb.New(r).ListWaiting(ctx)
}
