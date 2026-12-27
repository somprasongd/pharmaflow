package drugref

import (
	"context"
	"slices"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/drugref/internal/drugrefdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// ForDevice is the central data that a device checks drugs with. It is the same in every shop, and every ingredient in it
// is a main one. It is not known which ingredients are of one group: see AllergyTopic.
type ForDevice struct {
	Version     int32 // of the newest release
	Ingredients []RegisterEntry
	Allergies   []AllergyTopic
	Conditions  []Condition
	MainOf      map[int64]int64 // of every ingredient, also of a main one
	forms       map[string]drugrefdb.ListAreasRow
}

type RegisterEntry struct {
	ID         int64
	Merged     []int64 // into it. The next fields are of all of them together
	Name       string
	NameTh     *string
	Others     []string
	IsGroup    bool // such as insulin: two of it at once are not the same drug twice
	HasSources bool // false: no document was read to find warnings about it, so none cannot be told from not known
}

// AllergyTopic says what somebody who is allergic to it should not get. It does not say that those are members of one
// group, or that somebody who is allergic to one of them is allergic to the topic.
type AllergyTopic struct {
	Code, NameTh string
	Warnings     []AllergyWarning
	NotCovered   []int64 // ingredients of which a document speaks here, with a recorded gap. Not every form without a warning: see Warned.Areas
}

// AllergyWarning is a draft that no pharmacist has checked: nothing keeps yet that one did (issue 26).
type AllergyWarning struct {
	Code, Drugs, Severity, Message, Advice string
	Against                                []Warned
}

type Warned struct {
	Ingredient int64
	Areas      []string // where the drug has to work. Another area is not checked, never nothing found
	IsNamed    bool     // false: the documents are about another drug like it
}

// Condition is one that somebody has, or was found in a test of genes.
type Condition struct {
	Code, NameTh string
	IsGene       bool
}

func ReadForDevice(ctx context.Context, r db.Reader) (all ForDevice, err error) {
	q := drugrefdb.New(r)
	if all.Version, err = q.ReadNewestRelease(ctx); err != nil {
		return all, err
	}
	register, err := q.ListIngredientsForDevice(ctx)
	if err != nil {
		return all, err
	}
	all.MainOf, all.forms = map[int64]int64{}, map[string]drugrefdb.ListAreasRow{}
	at := map[int64]int{}
	for _, i := range register { // the main ones come first
		if all.MainOf[i.ID] = i.MainID; i.ID == i.MainID {
			at[i.ID] = len(all.Ingredients)
			all.Ingredients = append(all.Ingredients, RegisterEntry{ID: i.ID, Merged: []int64{}, Name: i.NameEn, NameTh: i.NameTh, Others: i.Aliases, IsGroup: i.IsGroup, HasSources: i.HasSources})
			continue
		}
		main := &all.Ingredients[at[i.MainID]]
		main.Merged, main.IsGroup, main.HasSources = append(main.Merged, i.ID), main.IsGroup || i.IsGroup, main.HasSources || i.HasSources
		main.Others = append(main.Others, i.NameEn)
		if i.NameTh != nil {
			main.Others = append(main.Others, *i.NameTh)
		}
		main.Others = append(main.Others, i.Aliases...)
	}
	for at := range all.Ingredients {
		i := &all.Ingredients[at]
		seen := map[string]bool{strings.ToLower(i.Name): true}
		if i.NameTh != nil {
			seen[strings.ToLower(*i.NameTh)] = true
		}
		i.Others = slices.DeleteFunc(i.Others, func(name string) bool {
			was := seen[strings.ToLower(name)]
			seen[strings.ToLower(name)] = true
			return was
		})
	}

	rows, err := q.ListAllergyWarnings(ctx)
	if err != nil {
		return all, err
	}
	warnings := map[string][]AllergyWarning{}
	for _, w := range rows {
		its := warnings[w.Topic]
		if len(its) == 0 || its[len(its)-1].Code != w.Code {
			its = append(its, AllergyWarning{Code: w.Code, Drugs: w.DrugGroupTh, Severity: w.Severity, Message: w.MessageTh, Advice: w.AdviceTh})
		}
		last := &its[len(its)-1]
		last.Against = append(last.Against, Warned{w.MainID, w.Areas, w.NamedInSource})
		warnings[w.Topic] = its
	}
	topics, err := q.ListTopicsForDevice(ctx)
	if err != nil {
		return all, err
	}
	for _, t := range topics {
		if t.Kind == "allergy" {
			all.Allergies = append(all.Allergies, AllergyTopic{t.Code, t.NameTh, warnings[t.Code], t.Gaps})
		} else {
			all.Conditions = append(all.Conditions, Condition{t.Code, t.NameTh, t.Kind == "gene"})
		}
	}
	forms, err := q.ListAreas(ctx)
	for _, f := range forms {
		all.forms[f.Code] = f
	}
	return all, err
}

// AreaOf says where a drug of this form works when it is used as usual. Nil: not known, also when nobody said how it is used.
func (d ForDevice) AreaOf(form, route *string) *string {
	if form == nil || route == nil {
		return nil
	}
	its, isKnown := d.forms[*form]
	if !isKnown || *route != its.Route {
		return nil
	}
	return &its.Area
}
