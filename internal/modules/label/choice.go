package label

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strconv"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labeldb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const labelChosen, labelNotInUse = "label.chosen", "label.choice_ended"

// Sentences say in Thai what each action in the audit log means, for the page that shows it.
var Sentences = map[string]string{labelChosen: "เลือกฉลากประจำสินค้า", labelNotInUse: "เลิกใช้ฉลากที่เลือกไว้ให้สินค้า",
	ownWritten: "เขียนฉลากของร้าน", ownAccepted: "รับร่างฉลากของร้าน", ownRefused: "ไม่รับร่างฉลากของร้าน", ownEnded: "เลิกใช้ฉลากของร้าน",
	warningAdded: "เพิ่มคำเตือนของร้าน", warningEnded: "เลิกใช้คำเตือนของร้าน"}

var (
	errDrugChanged   = problem.New(problem.Conflict, "drug_changed", "ข้อมูลของสินค้าที่ใช้เลือกฉลากเปลี่ยนไปแล้ว โหลดใหม่ แล้วเลือกหรือบันทึกฉลากอีกครั้ง")
	errChanged       = problem.New(problem.Conflict, "changed", "มีคนเลือก แก้ หรือเลิกใช้ฉลากนี้ไปก่อน โหลดใหม่แล้วทำอีกครั้ง")
	errPhraseChanged = problem.New(problem.Conflict, "phrase_changed", "ข้อความกลางในร่างนี้เปลี่ยนไปหรือถูกถอนแล้ว จึงรับไม่ได้ แก้ร่างด้วยข้อความใหม่ก่อน")
	errSourceChanged = problem.New(problem.Conflict, "source_changed", "ยาต้นทางที่คัดลอกฉลากมาถูกแก้ไปก่อน โหลดใหม่ ดูความต่างอีกครั้ง แล้วบันทึก")
	errEnded         = problem.New(problem.Conflict, "changed", "ฉลากที่มีชื่อและข้อความนี้ถูกเลิกใช้ไปแล้ว โหลดใหม่ ถ้าจะใช้อีกให้ตั้งชื่อฉลากใหม่")
	errLabelChanged  = problem.New(problem.Conflict, "label_changed", "ฉลากนี้มีฉบับใหม่กว่าที่เห็น เปิดดูฉลากใหม่แล้วเลือกอีกครั้ง")
)

// DrugChanged is for the module of the products: what was chosen for this one is not used until somebody chooses again, in every legal entity
// of the group and also when the product is changed back.
func DrugChanged(ctx context.Context, tx *db.Tx, product int64) error {
	return labeldb.New(tx).AddDrugChange(ctx, labeldb.AddDrugChangeParams{Product: product, By: tx.Actor().Staff})
}

// choices is what the legal entity of a transaction chose for some products and wrote for them, with the key of what is in each of them now, and of what each of those labels is for now.
type choices struct {
	keys map[int64]string
	aims map[string]drugref.LabelAim
	made map[int64][]labeldb.ListChoicesRow
	own  map[int64][]labelapi.OwnLabel
}

func choicesFor(ctx context.Context, r db.Reader, goods ...catalog.ToLabel) (choices, error) {
	all, ids, last := choices{keys: map[int64]string{}, made: map[int64][]labeldb.ListChoicesRow{}}, make([]int64, 0, len(goods)), map[int64]int64{}
	for _, its := range goods {
		ids = append(ids, its.ID)
	}
	q := labeldb.New(r)
	changes, err := q.ListDrugChanges(ctx, ids)
	if err != nil {
		return all, err
	}
	for _, c := range changes {
		last[c.ProductID] = c.Last
	}
	for _, its := range goods {
		what := []any{its.Form, its.Route, its.IsKit, its.HasNone, its.Ingredients}
		if its.Said != nil {
			what = append(what, its.Said)
		}
		plain, err := json.Marshal(what)
		if err != nil {
			return all, err
		}
		sum := sha256.Sum256(plain)
		all.keys[its.ID] = fmt.Sprintf("%s.%d", base64.RawURLEncoding.EncodeToString(sum[:12]), last[its.ID])
	}
	rows, err := q.ListChoices(ctx, ids)
	if err != nil {
		return all, err
	}
	codes := []string{}
	for _, c := range rows {
		all.made[c.ProductID], codes = append(all.made[c.ProductID], c), append(codes, c.Code)
	}
	if all.aims, err = drugref.New().LabelAims(ctx, r, codes...); err != nil {
		return all, err
	} else if all.own, err = ownFor(ctx, r, false, ids...); err != nil {
		return all, err
	}
	for id := range all.own {
		used, _ := all.written(id)
		for _, l := range used {
			aim, err := json.Marshal([]any{l.Audience, l.MinAgeMonths, l.MaxAgeMonths})
			if err != nil {
				return all, err
			}
			all.aims[l.Code] = drugref.LabelAim{Release: l.Release, Name: l.Name, Audience: string(l.Audience), Aim: string(aim)}
		}
	}
	return all, nil
}

// of tells what was chosen for a product apart: what may be used, and what somebody has to choose again because the product or the label is another one now.
func (c choices) of(product int64, fits drugref.Match) (used, again []labelapi.ChosenLabel) {
	used, again = []labelapi.ChosenLabel{}, []labelapi.ChosenLabel{}
	for _, l := range c.made[product] {
		one := labelapi.ChosenLabel{Code: l.Code, Audience: labelapi.LabelAudience(l.Audience), Symptom: l.Symptom, Version: l.Version}
		if l.DrugKey == c.keys[product] && l.LabelKey == c.aims[l.Code].Aim && c.isOneOf(fits, l.Code) {
			used = append(used, one)
		} else {
			again = append(again, one)
		}
	}
	return used, again
}

// whyStopped is for a choice that is not used any more. A label of the shop with a withdrawn phrase has no aim.
func (c choices) whyStopped(product int64, l labeldb.ListChoicesRow) labelapi.ChoiceStopped {
	if l.DrugKey != c.keys[product] {
		return labelapi.DrugChanged
	} else if aim := c.aims[l.Code].Aim; aim != "" && aim != l.LabelKey {
		return labelapi.LabelChanged
	}
	for _, o := range c.own[product] {
		at := slices.IndexFunc(o.Revisions, isAccepted)
		if own := ownOf(l.Code); own != nil && *own == o.Id && at >= 0 && o.Revisions[at].IsWithdrawn {
			return labelapi.PhraseWithdrawn
		}
	}
	return labelapi.LabelGone
}

// toShow is what a person sees of what of gave: the name of the label, who chose it and when, and why it is not used any more. A device never gets it.
func (c choices) toShow(ctx context.Context, r db.Reader, product int64, again []labelapi.ChosenLabel) ([]labelapi.MadeChoice, error) {
	var people []int64
	for _, l := range c.made[product] {
		people = append(people, l.ChosenBy)
	}
	names, err := org.NamesHere(ctx, r, people)
	used, stopped := []labelapi.MadeChoice{}, []labelapi.MadeChoice(nil)
	for _, l := range c.made[product] {
		one := labelapi.MadeChoice{Code: l.Code, Audience: labelapi.LabelAudience(l.Audience), Symptom: l.Symptom, Version: l.Version, ChosenAt: l.ChosenAt.Time, ChosenBy: known(names[l.ChosenBy])}
		if aim := c.aims[l.Code]; aim.Aim == l.LabelKey { // else it is the name of another label than the one that was chosen
			one.Name = known(aim.Name)
		}
		if slices.ContainsFunc(again, func(a labelapi.ChosenLabel) bool {
			return a.Audience == one.Audience && reflect.DeepEqual(a.Symptom, one.Symptom)
		}) {
			why := c.whyStopped(product, l)
			one.Stopped = &why
			stopped = append(stopped, one)
		} else {
			used = append(used, one)
		}
	}
	return append(used, stopped...), err
}

// known is nil for a text that nobody knows.
func known(text string) *string {
	if text == "" {
		return nil
	}
	return &text
}

// isOneOf is whether a label may be chosen for the product that fits is of. One that the shop wrote is of one product only.
func (c choices) isOneOf(fits drugref.Match, code string) bool {
	return slices.Contains(fits.Exact, code) || slices.Contains(fits.ToChoose, code) || strings.HasPrefix(code, ofShop) && c.aims[code].Aim != ""
}

// formulasOf is what the labels are looked for with. An empty one finds nothing.
func formulasOf(goods []catalog.ToLabel) []drugref.Formula {
	all := make([]drugref.Formula, len(goods))
	for n, its := range goods {
		if cannotLook(its) == "" {
			all[n] = drugref.Formula{Form: *its.Form, Route: *its.Route, Ingredients: its.Ingredients}
		}
	}
	return all
}

func (s *Service) choose(ctx context.Context, who db.Actor, id int64, typed labelapi.LabelChoice) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.Classify); err != nil {
			return err
		}
		symptom, ok := org.Detail(typed.Symptom, 60)
		if !typed.Audience.Valid() {
			return problem.Wrong(problem.Field{Name: "audience", Message: "เลือกว่าฉลากนี้สำหรับใคร"})
		} else if !ok || symptom == nil && typed.Symptom != nil {
			return problem.Wrong(problem.Field{Name: "symptom", Message: "ใส่ชื่ออาการไม่เกิน 60 ตัวอักษร หรือลบให้ว่างถ้าเป็นฉลากประจำที่ไม่แยกอาการ"})
		}
		its, err := s.goods.WhatToChange(ctx, tx, id)
		if err != nil {
			return err
		}
		q := labeldb.New(tx)
		if err := q.LockOwn(ctx, id); err != nil { // nobody accepts or ends one of the shop meanwhile
			return err
		}
		made, err := choicesFor(ctx, tx, its)
		if err != nil {
			return err
		}
		var now labeldb.ListChoicesRow // nothing is chosen
		for _, c := range made.made[id] {
			if c.Audience == string(typed.Audience) && reflect.DeepEqual(c.Symptom, symptom) {
				now = c
			}
		}
		if typed.Code == nil {
			if now.Version == 0 {
				return nil
			} else if err := audit.Do(ctx, tx, labelNotInUse, ""); err != nil {
				return err
			}
			return unlessChanged(q.StopChoosing(ctx, labeldb.StopChoosingParams{Product: id, Audience: string(typed.Audience), Symptom: symptom, Version: typed.Version, By: who.Staff}))
		} else if typed.DrugKey != made.keys[id] || typed.ForVersion != nil && *typed.ForVersion != its.Version {
			return errDrugChanged
		}
		fits, err := s.drugs.MatchLabels(ctx, tx, formulasOf([]catalog.ToLabel{its}))
		if err != nil {
			return err
		} else if !made.isOneOf(fits[0], *typed.Code) {
			return problem.Wrong(problem.Field{Name: "code", Message: "ฉลากนี้ไม่ได้อยู่ในรายการที่เลือกให้สินค้านี้ได้ โหลดใหม่แล้วเลือกอีกครั้ง"})
		}
		if typed.Release == nil {
			return problem.Wrong(problem.Field{Name: "release", Message: "บอกด้วยว่าเห็นฉลากฉบับใด โหลดใหม่แล้วเลือกอีกครั้ง"})
		}
		all, own := made.aims, ownOf(*typed.Code)
		if own == nil {
			all, err = s.drugs.LabelAims(ctx, tx, *typed.Code) // what is checked and what is kept are of one revision
		}
		seen, isInUse := all[*typed.Code]
		if err != nil {
			return err
		} else if !isInUse || *typed.Release != seen.Release {
			return errLabelChanged
		} else if of := labelapi.LabelAudience(seen.Audience); of != typed.Audience && of != labelapi.Any && typed.Audience != labelapi.Any {
			return problem.Wrong(problem.Field{Name: "audience", Message: "ฉลากของผู้ใหญ่ใช้กับเด็กไม่ได้ และฉลากของเด็กใช้กับผู้ใหญ่ไม่ได้"})
		}
		if now.Code == *typed.Code && now.DrugKey == typed.DrugKey && now.LabelKey == seen.Aim { // the same once more
			return nil
		} else if err := audit.Do(ctx, tx, labelChosen, ""); err != nil {
			return err
		}
		central := typed.Code
		if own != nil {
			central = nil
		}
		return unlessChanged(q.Choose(ctx, labeldb.ChooseParams{Product: id, Audience: string(typed.Audience), Symptom: symptom, Code: central, Own: own, DrugKey: typed.DrugKey, LabelKey: seen.Aim, Version: typed.Version, By: who.Staff}))
	})
}

func unlessChanged(rows int64, err error) error {
	if err == nil && rows == 0 {
		return errChanged
	}
	return err
}

// ToChooseAgain is the ids of the products that the shop of the transaction sells and for which something was chosen or written that is not used any more.
func ToChooseAgain(ctx context.Context, r db.Reader) (ids []string, err error) {
	rows, err := labeldb.New(r).ListMarks(ctx)
	if err != nil {
		return nil, err
	}
	var some []int64
	for _, m := range rows {
		some = append(some, m.ProductID)
	}
	all, err := sold(ctx, r, some)
	if err != nil || len(all) == 0 {
		return nil, err
	}
	made, err := choicesFor(ctx, r, all...)
	if err != nil {
		return nil, err
	}
	fits, err := drugref.New().MatchLabels(ctx, r, formulasOf(all))
	for n, f := range fits {
		_, again := made.of(all[n].ID, f)
		if _, isOld := made.written(all[n].ID); isOld || len(again) > 0 {
			ids = append(ids, strconv.FormatInt(all[n].ID, 10))
		}
	}
	return ids, err
}

// sold is those of these products that the shop of the transaction sells and has not suspended.
func sold(ctx context.Context, r db.Reader, some []int64) ([]catalog.ToLabel, error) {
	if len(some) == 0 { // no id would be all of them
		return nil, nil
	}
	return catalog.New(nil, drugref.New(), nil).ListToLabel(ctx, r, true, some...) // it only reads with r
}
