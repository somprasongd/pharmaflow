package label

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strconv"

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
	ownWritten: "เขียนฉลากของร้าน", ownAccepted: "รับร่างฉลากของร้าน", ownRefused: "ไม่รับร่างฉลากของร้าน", ownEnded: "เลิกใช้ฉลากของร้าน"}

var (
	errDrugChanged  = problem.New(problem.Conflict, "drug_changed", "ข้อมูลของสินค้าที่ใช้เลือกฉลากเปลี่ยนไปแล้ว โหลดใหม่ แล้วเลือกหรือบันทึกฉลากอีกครั้ง")
	errChanged      = problem.New(problem.Conflict, "changed", "มีคนเลือก แก้ หรือเลิกใช้ฉลากนี้ไปก่อน โหลดใหม่แล้วทำอีกครั้ง")
	errLabelChanged = problem.New(problem.Conflict, "label_changed", "ฉลากนี้มีฉบับใหม่กว่าที่เห็น เปิดดูฉลากใหม่แล้วเลือกอีกครั้ง")
)

// DrugChanged is for the module of the products: what was chosen for this one is not used until somebody chooses again, in every legal entity
// of the group and also when the product is changed back.
func DrugChanged(ctx context.Context, tx *db.Tx, product int64) error {
	return labeldb.New(tx).AddDrugChange(ctx, labeldb.AddDrugChangeParams{Product: product, By: tx.Actor().Staff})
}

// choices is what the legal entity of a transaction chose for some products, with the key of what is in each of them now, and of what each of those labels is for now.
type choices struct {
	keys map[int64]string
	aims map[string]string
	made map[int64][]labeldb.ListChoicesRow
	own  map[int64][]labelapi.OwnLabel
}

func choicesFor(ctx context.Context, r db.Reader, goods ...catalog.ToLabel) (choices, error) {
	all, ids, last := choices{map[int64]string{}, nil, map[int64][]labeldb.ListChoicesRow{}, nil}, make([]int64, 0, len(goods)), map[int64]int64{}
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
		plain, err := json.Marshal([]any{its.Form, its.Route, its.IsKit, its.HasNone, its.Ingredients})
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
	}
	all.own, err = ownFor(ctx, r, ids)
	for id := range all.own {
		used, _ := all.written(id)
		for _, l := range used {
			aim, err := json.Marshal([]any{l.Audience, l.MinAgeMonths, l.MaxAgeMonths})
			if all.aims[l.Code] = string(aim); err != nil {
				return all, err
			}
		}
	}
	return all, err
}

// madeFor is the same for one product.
func (s *Service) madeFor(ctx context.Context, r db.Reader, product int64) (choices, error) {
	its, err := s.goods.WhatToLabel(ctx, r, product)
	if err != nil {
		return choices{}, err
	}
	return choicesFor(ctx, r, its)
}

// of tells what was chosen for a product apart: what may be used, and what somebody has to choose again because the product or the label is another one now.
func (c choices) of(product int64, fits drugref.Match) (used, again []labelapi.ChosenLabel) {
	used, again = []labelapi.ChosenLabel{}, []labelapi.ChosenLabel{}
	for _, l := range c.made[product] {
		one := labelapi.ChosenLabel{Code: l.Code, Audience: labelapi.LabelAudience(l.Audience), Symptom: l.Symptom, Version: l.Version}
		if l.DrugKey == c.keys[product] && l.LabelKey == c.aims[l.Code] && isOneOf(fits, l.Code) {
			used = append(used, one)
		} else {
			again = append(again, one)
		}
	}
	return used, again
}

func isOneOf(fits drugref.Match, code string) bool {
	return slices.Contains(fits.Exact, code) || slices.Contains(fits.ToChoose, code)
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
			return problem.Wrong(problem.Field{Name: "symptom", Message: "ใส่ชื่ออาการไม่เกิน 60 ตัวอักษร ถ้าเป็นฉลากประจำที่ไม่แยกอาการ ให้เลือกแบบไม่แยกอาการ"})
		}
		its, err := s.goods.WhatToLabel(ctx, tx, id)
		if err != nil {
			return err
		}
		q := labeldb.New(tx)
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
		} else if typed.DrugKey != made.keys[id] {
			return errDrugChanged
		}
		fits, err := s.drugs.MatchLabels(ctx, tx, formulasOf([]catalog.ToLabel{its}))
		if err != nil {
			return err
		} else if !isOneOf(made.with(id, fits[0]), *typed.Code) {
			return problem.Wrong(problem.Field{Name: "code", Message: "ฉลากนี้ไม่ได้อยู่ในรายการที่เลือกให้สินค้านี้ได้ โหลดใหม่แล้วเลือกอีกครั้ง"})
		}
		found, err := s.drugs.Labels(ctx, tx, false, *typed.Code)
		if err != nil {
			return err
		}
		all, _ := made.written(id)
		for _, l := range found {
			all = append(all, shown(l))
		}
		pick := all[slices.IndexFunc(all, func(l labelapi.DrugLabel) bool { return l.Code == *typed.Code })]
		if typed.Release == nil || *typed.Release != pick.Release {
			return errLabelChanged
		} else if of := pick.Audience; of != typed.Audience && of != labelapi.Any && typed.Audience != labelapi.Any {
			return problem.Wrong(problem.Field{Name: "audience", Message: "ฉลากของผู้ใหญ่ใช้กับเด็กไม่ได้ และฉลากของเด็กใช้กับผู้ใหญ่ไม่ได้"})
		}
		aims, err := s.drugs.LabelAims(ctx, tx, *typed.Code)
		aim := cmp.Or(aims[*typed.Code], made.aims[*typed.Code])
		if err != nil || now.Code == *typed.Code && now.DrugKey == typed.DrugKey && now.LabelKey == aim { // the same once more
			return err
		} else if err := audit.Do(ctx, tx, labelChosen, ""); err != nil {
			return err
		}
		central, own := apart(*typed.Code)
		return unlessChanged(q.Choose(ctx, labeldb.ChooseParams{Product: id, Audience: string(typed.Audience), Symptom: symptom, Code: central, Own: own, DrugKey: typed.DrugKey, LabelKey: aim, Version: typed.Version, By: who.Staff}))
	})
}

func unlessChanged(rows int64, err error) error {
	if err == nil && rows == 0 {
		return errChanged
	}
	return err
}

// ToChooseAgain is the ids of the products that the shop of the transaction sells and for which something was chosen, or written and accepted, that is not used any more.
func ToChooseAgain(ctx context.Context, r db.Reader) (ids []string, err error) {
	drugs := drugref.New()
	goods := catalog.New(nil, drugs, nil) // it only reads with r
	rows, err := labeldb.New(r).ListMarks(ctx)
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	var chosen []int64
	for _, c := range rows {
		chosen = append(chosen, c.ProductID)
	}
	all, err := goods.ListToLabel(ctx, r, true, chosen...)
	if err != nil || len(all) == 0 {
		return nil, err
	}
	made, err := choicesFor(ctx, r, all...)
	if err != nil {
		return nil, err
	}
	fits, err := drugs.MatchLabels(ctx, r, formulasOf(all))
	for n, f := range fits {
		_, again := made.of(all[n].ID, made.with(all[n].ID, f))
		if _, isOld := made.written(all[n].ID); isOld || len(again) > 0 {
			ids = append(ids, strconv.FormatInt(all[n].ID, 10))
		}
	}
	return ids, err
}
