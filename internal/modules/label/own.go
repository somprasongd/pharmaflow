package label

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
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

const wrongPhrase = "ตัวเลขไม่ครบหรือเกิน หรือข้อความกลางเปลี่ยนไปแล้ว เลือกข้อความและใส่ตัวเลขใหม่"

var likeBarcode = regexp.MustCompile(`[0-9]{8}|^[ ()]*([0-9][ ()]*){6,}$`)

// thaiKeys is what the keys 0 to 9 write on a Thai keyboard, where a scanner presses them too.
const thaiKeys = "จๅ/-ภถุึคต"

// pressed is a text as the keys were pressed, as far as the digits go (english in web/src/ui/scan.ts).
func pressed(text string) string {
	return strings.Map(func(r rune) rune {
		if n := slices.Index([]rune(thaiKeys), r); n >= 0 {
			return rune("0123456789"[n])
		} else if r == '_' {
			return '3'
		} else if strings.ContainsRune(`+",.()?`, r) || r >= 0x0e00 && r <= 0x0e7f {
			return 'x'
		}
		return ' '
	}, text)
}

// ofShop is what the code of a label begins with that a shop wrote. Its id follows, as in ListChoices.
const ofShop = "OWN-"

// ownOf is the id of the label that a shop wrote, or nil for a code of the central data.
func ownOf(code string) *int64 {
	n, isOwn := strings.CutPrefix(code, ofShop)
	id, err := strconv.ParseInt(n, 10, 64)
	if !isOwn || err != nil {
		return nil
	}
	return &id
}

func isAccepted(v labelapi.OwnRevision) bool { return v.IsAccepted != nil && *v.IsAccepted }

// ownFor is what the legal entity of a transaction wrote for each of these products, with the drafts, or with isEnded what it wrote and nobody wants any more. What may be used is in written.
func ownFor(ctx context.Context, r db.Reader, isEnded bool, products ...int64) (map[int64][]labelapi.OwnLabel, error) {
	q := labeldb.New(r)
	rows, err := q.ListOwn(ctx, labeldb.ListOwnParams{IsEnded: isEnded, Products: products})
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	lines, err := q.ListOwnLines(ctx, labeldb.ListOwnLinesParams{IsEnded: isEnded, Products: products})
	if err != nil {
		return nil, err
	}
	var asked []int64
	for _, n := range lines {
		asked = append(asked, n.Phrase)
	}
	_, phrases, err := drugref.New().Phrases(ctx, r, nil, asked)
	if err != nil {
		return nil, err
	}
	said, lost := map[int64][]labelapi.OwnLine{}, map[int64]bool{}
	for _, n := range lines {
		var numbers map[string]string
		if err := json.Unmarshal(n.Numbers, &numbers); err != nil {
			return nil, err
		}
		one := labelapi.OwnLine{Field: labelapi.LabelLineField(n.Field), Numbers: numbersOf(numbers)}
		if n.TextTh != nil {
			one.Text = *n.TextTh
		} else {
			its := phrases[n.Phrase]
			one.Phrase = &its.Code
			one.Text, _ = its.With(numbers)
			lost[n.RevisionID] = lost[n.RevisionID] || !its.IsInUse
		}
		said[n.RevisionID] = append(said[n.RevisionID], one)
	}
	of := map[int64][]labelapi.OwnLabel{}
	for _, v := range rows { // the last revision of each comes first
		all := of[v.ProductID]
		if len(all) == 0 || all[len(all)-1].Id != v.LabelID {
			all = append(all, labelapi.OwnLabel{Id: v.LabelID, Version: v.Version})
		}
		l := &all[len(all)-1]
		l.Revisions = append(l.Revisions, labelapi.OwnRevision{Number: v.Number, DrugKey: v.DrugKey, IsAccepted: v.IsAccepted, Reason: v.Reason, WrittenAt: v.WrittenAt.Time, IsWithdrawn: lost[v.ID],
			Text: labelapi.OwnText{Name: v.Name, Audience: labelapi.LabelAudience(v.Audience), MinAgeMonths: v.MinAgeMonths, MaxAgeMonths: v.MaxAgeMonths, Lines: said[v.ID]}})
		last := &l.Revisions[len(l.Revisions)-1]
		if v.DecidedAt.Valid {
			last.DecidedAt = &v.DecidedAt.Time
		}
		if v.CopiedFrom != nil {
			last.Copied = &labelapi.OwnCopied{ProductId: *v.CopiedFrom, Version: *v.CopiedVersion}
			if err := json.Unmarshal(v.CopiedDetails, &last.Copied.Details); err != nil {
				return nil, err
			}
		}
		if v.Warned != nil {
			if err := json.Unmarshal(v.Warned, &last.Warned); err != nil {
				return nil, err
			}
		}
		of[v.ProductID] = all
	}
	return of, nil
}

// namePeople says who wrote, decided on and ended these labels of a product. Only for who looks at them: a device never gets it.
func namePeople(ctx context.Context, r db.Reader, product int64, some ...[]labelapi.OwnLabel) error {
	rows, err := labeldb.New(r).ListOwnPeople(ctx, product)
	if err != nil || len(rows) == 0 {
		return err
	}
	var people []int64
	for _, p := range rows {
		people = append(people, p.WrittenBy)
		for _, one := range []*int64{p.DecidedBy, p.EndedBy} {
			if one != nil {
				people = append(people, *one)
			}
		}
	}
	names, err := org.NamesHere(ctx, r, people)
	name := func(id *int64) *string {
		if id == nil {
			return nil
		}
		return known(names[*id])
	}
	for _, p := range rows {
		for _, all := range some {
			for n := range all {
				l := &all[n]
				if l.Id != p.LabelID {
					continue
				} else if l.EndedBy = name(p.EndedBy); p.EndedAt.Valid {
					l.EndedAt = &p.EndedAt.Time
				}
				for m := range l.Revisions {
					if v := &l.Revisions[m]; v.Number == p.Number {
						v.WrittenBy, v.DecidedBy = name(&p.WrittenBy), name(p.DecidedBy)
					}
				}
			}
		}
	}
	return err
}

// written is the labels of the shop that are used for a product: of each the last revision that a pharmacist accepted. isOld: one is not used any more, as the product is another
// one now or a phrase in it was withdrawn.
func (c choices) written(product int64) (used []labelapi.DrugLabel, isOld bool) {
	for _, l := range c.own[product] {
		at := slices.IndexFunc(l.Revisions, isAccepted)
		if at < 0 {
			continue
		}
		v := l.Revisions[at]
		if v.DrugKey != c.keys[product] || v.IsWithdrawn {
			isOld = true
			continue
		}
		one := labelapi.DrugLabel{Code: ofShop + strconv.FormatInt(l.Id, 10), Release: v.Number, IsChecked: true, Name: v.Text.Name, Audience: v.Text.Audience, MinAgeMonths: v.Text.MinAgeMonths, MaxAgeMonths: v.Text.MaxAgeMonths,
			DoseSource: labelapi.Prescriber, Lines: []labelapi.LabelLine{}, Sources: []labelapi.LabelSource{}}
		for _, n := range v.Text.Lines {
			one.HasDose = one.HasDose || n.Field == labelapi.LabelLineFieldDose
			one.Lines = append(one.Lines, labelapi.LabelLine{Field: n.Field, Text: n.Text})
		}
		used = append(used, one)
	}
	return used, isOld
}

// numbersOf is always in the same order, so that the same line is known again.
func numbersOf(line map[string]string) []labelapi.OwnNumber {
	all := []labelapi.OwnNumber{}
	for _, mark := range slices.Sorted(maps.Keys(line)) {
		all = append(all, labelapi.OwnNumber{Mark: mark, Value: line[mark]})
	}
	return all
}

// toChange is a product, the key of what is in it now and what the shop wrote for it, which nobody else changes before the transaction ends.
func (s *Service) toChange(ctx context.Context, tx *db.Tx, product int64) (its catalog.ToLabel, drugKey string, own []labelapi.OwnLabel, err error) {
	its, err = s.goods.WhatToChange(ctx, tx, product)
	if err != nil {
		return its, "", nil, err
	} else if err := labeldb.New(tx).LockOwn(ctx, product); err != nil {
		return its, "", nil, err
	}
	made, err := choicesFor(ctx, tx, its)
	return its, made.keys[product], made.own[product], err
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
		if l.Phrase != nil && !strings.ContainsRune(*l.Phrase, 0) { // the database refuses to look for that
			codes = append(codes, *l.Phrase)
		}
	}
	phrases, _, err := s.drugs.Phrases(ctx, r, codes, nil)
	if err != nil {
		return typed, nil, err
	}
	fields, lines, all := map[labelapi.LabelLineField]string{}, slices.Clone(typed.Lines), make([]labeldb.AddOwnLineParams, len(typed.Lines))
	for n := range lines {
		l, at, numbers := &lines[n], fmt.Sprintf("lines.%d", n), map[string]string{}
		for _, one := range l.Numbers {
			numbers[one.Mark] = one.Value
		}
		l.Numbers = numbersOf(numbers)
		all[n] = labeldb.AddOwnLineParams{Position: int32(n + 1), Field: string(l.Field)}
		if l.Phrase != nil {
			its := phrases[*l.Phrase]
			if text, ok := its.With(numbers); !ok || text != l.Text {
				no(at, wrongPhrase)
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
		if whole := fields[l.Field]; !l.Field.Valid() || utf8.RuneCountInString(whole) > mostPrinted || likeBarcode.MatchString(whole) || likeBarcode.MatchString(pressed(whole)) {
			no(at, "ข้อความของช่องนี้รวมกันต้องไม่เกิน 300 ตัวอักษร และไม่มีเลขเหมือน Barcode จึงจะพิมพ์ได้")
		}
	}
	if typed.Lines = lines; len(wrong) > 0 {
		return typed, nil, problem.Wrong(wrong...)
	}
	return typed, all, nil
}

// copiedFrom is what is kept of the product that the words were copied from: as in an earlier revision that says the same, or as it is now.
func (s *Service) copiedFrom(ctx context.Context, r db.Reader, typed *labelapi.CopiedFrom, before []labelapi.OwnRevision) (from *int64, version *int32, details []byte, err error) {
	if typed == nil {
		return nil, nil, nil, nil
	}
	for _, v := range before {
		if v.Copied != nil && v.Copied.ProductId == typed.ProductId && v.Copied.Version == typed.Version {
			details, err = json.Marshal(v.Copied.Details)
			return &typed.ProductId, &typed.Version, details, err
		}
	}
	now, details, err := s.goods.Described(ctx, r, typed.ProductId)
	if err == nil && now != typed.Version {
		err = errSourceChanged
	}
	return &typed.ProductId, &typed.Version, details, err
}

// write saves a new label, or a new revision of one. Of a pharmacist it is accepted at once.
func (s *Service) write(ctx context.Context, who db.Actor, isPharmacist bool, id int64, typed labelapi.OwnLabelWritten) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		rights := map[bool][]org.Right{false: {org.EditGoods}, true: {org.EditGoods, org.Classify}}
		if err := org.LockRights(ctx, tx, rights[isPharmacist]...); err != nil {
			return err
		}
		its, drugKey, all, err := s.toChange(ctx, tx, id)
		if err != nil {
			return err
		}
		text, lines, err := s.checked(ctx, tx, typed.Text)
		if err != nil {
			return err
		}
		if typed.DrugKey != drugKey || typed.Began != nil && typed.Began.SeenVersion != its.Version {
			return errDrugChanged
		}
		same := func(v labelapi.OwnRevision) bool { return v.DrugKey == drugKey && reflect.DeepEqual(v.Text, text) }
		of, number, version, isOld, before := int64(0), int32(1), typed.Version, false, []labelapi.OwnRevision(nil)
		for _, l := range all {
			last, at, used := l.Revisions[0], slices.IndexFunc(l.Revisions, same), slices.IndexFunc(l.Revisions, isAccepted)
			isWaiting := last.IsAccepted == nil
			switch {
			case typed.Id != nil && *typed.Id != l.Id || typed.Id == nil && at < 0: // another label
			case typed.Id != nil && at == 0 && (isAccepted(last) || isWaiting && !isPharmacist):
				return nil // the same once more
			case typed.Id != nil:
				of, number, before = l.Id, last.Number+1, l.Revisions
			case used >= 0 && same(l.Revisions[used]) || !isPharmacist && l.Revisions[at].IsAccepted == nil:
				return nil // it is used now, or it was a draft and still is one or was replaced
			case at == 0 && isWaiting: // a pharmacist who writes what waits accepts it
				of, number, version, before = l.Id, last.Number+1, l.Version, l.Revisions
			default:
				isOld = true // it was refused or replaced since, so nobody would get these words
			}
		}
		if of == 0 && typed.Id == nil && !isOld {
			ended, err := ownFor(ctx, tx, true, id)
			if err != nil {
				return err
			} else if slices.ContainsFunc(ended[id], func(l labelapi.OwnLabel) bool { return slices.ContainsFunc(l.Revisions, same) }) {
				return errEnded // the same request may come again after that
			}
		}
		if of == 0 && (typed.Id != nil || isOld) {
			return errChanged
		}
		warned, err := s.warned(ctx, tx, its, drugKey, all, &typed)
		if err != nil {
			return err
		}
		source, sourceVersion, details, err := s.copiedFrom(ctx, tx, typed.Copied, before)
		if err != nil {
			return err
		} else if err := audit.Do(ctx, tx, ownWritten, ""); err != nil {
			return err
		}
		q := labeldb.New(tx)
		if of != 0 {
			err = unlessChanged(q.ChangeOwn(ctx, labeldb.ChangeOwnParams{ID: of, Version: version, By: who.Staff}))
		} else {
			of, err = q.AddOwn(ctx, id)
		}
		if err != nil {
			return err
		}
		revision, err := q.AddOwnRevision(ctx, labeldb.AddOwnRevisionParams{Label: of, Number: number, DrugKey: typed.DrugKey, Name: text.Name, Audience: string(text.Audience), MinAge: text.MinAgeMonths, MaxAge: text.MaxAgeMonths, By: who.Staff, IsAccepted: isPharmacist,
			CopiedFrom: source, CopiedVersion: sourceVersion, CopiedDetails: details, Warned: warned})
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
		if err := org.LockRights(ctx, tx, org.EditGoods, org.Classify); err != nil { // whoever may not read the words may not decide on them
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
		its, drugKey, all, err := s.toChange(ctx, tx, id)
		if err != nil {
			return err
		}
		q := labeldb.New(tx)
		wasDone, err := q.WasDecided(ctx, labeldb.WasDecidedParams{ID: typed.Id, Product: id, Version: typed.Version, By: who.Staff, IsEnd: action == ownEnded, IsAccepted: action == ownAccepted, Reason: reason})
		if err != nil || wasDone {
			return err
		}
		at := slices.IndexFunc(all, func(l labelapi.OwnLabel) bool { return l.Id == typed.Id })
		if at < 0 {
			return errChanged
		}
		last := all[at].Revisions[0]
		if action != ownEnded && last.IsAccepted != nil {
			return errChanged
		} else if action == ownAccepted && (last.DrugKey != drugKey || typed.ForVersion != nil && *typed.ForVersion != its.Version) {
			return errDrugChanged
		}
		if action == ownAccepted {
			_, _, err := s.checked(ctx, tx, last.Text)
			if p, isWrong := errors.AsType[*problem.Problem](err); isWrong && slices.ContainsFunc(p.Fields, func(f problem.Field) bool { return f.Message == wrongPhrase }) {
				return errPhraseChanged
			} else if err != nil {
				return err
			}
		}
		if err := audit.Do(ctx, tx, action, ""); err != nil { // the reason may repeat the text, and the row keeps it
			return err
		}
		if err := unlessChanged(q.ChangeOwn(ctx, labeldb.ChangeOwnParams{ID: typed.Id, Version: typed.Version, By: who.Staff, IsEnd: action == ownEnded})); err != nil || action == ownEnded {
			return err
		}
		return q.DecideOwn(ctx, labeldb.DecideOwnParams{Label: typed.Id, Number: last.Number, IsAccepted: action == ownAccepted, Reason: reason, By: who.Staff})
	})
}

// ToDecide is the ids of the products that the shop of the transaction sells with a draft that waits for a pharmacist.
func ToDecide(ctx context.Context, r db.Reader) (ids []string, err error) {
	some, err := labeldb.New(r).ListWaiting(ctx)
	if err != nil {
		return nil, err
	}
	all, err := sold(ctx, r, some)
	for _, its := range all {
		ids = append(ids, strconv.FormatInt(its.ID, 10))
	}
	return ids, err
}
