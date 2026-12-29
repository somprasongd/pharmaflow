package drugref

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/drugref/internal/drugrefdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// ForDevice is the central data that a device checks drugs with. It is the same in every shop, and every ingredient in it
// is a main one. It is not known which ingredients are of one group: see Topic.
type ForDevice struct {
	Version     int32 // of the newest release
	Ingredients []RegisterEntry
	Topics      []Topic // not those of the kind general: they are advice on a label, and nobody is asked about them
	// A document about interactions was read for an ingredient that is in a gap, or in a pair that IsNamed, and for no other. HasSources is about warnings.
	Interactions    []Interaction
	InteractionGaps []InteractionGap
	MainOf          map[int64]int64 // of every ingredient, also of a main one
	forms           map[string]drugrefdb.ListAreasRow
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

// Topic says what somebody who is, has or is allergic to it should not get. It does not say that those are members of one
// group, or that somebody who is allergic to one of them is allergic to the topic.
type Topic struct {
	Code, NameTh, Kind string // state, age, disease, allergy or gene
	Warnings           []Warning
	NotCovered         []int64 // ingredients of which a document speaks here, with a recorded gap. Not every form without a warning: see Warned.Areas
}

// Warning is a draft that no pharmacist has checked: nothing keeps yet that one did (issue 26).
type Warning struct {
	Code, Drugs, Severity, Message, Advice string
	MinAge, MaxAge                         *int32  // in months: from the one on, and below the other
	Trimesters                             []int32 // nil: all of them
	IsForFertile                           bool    // also for somebody who may become pregnant
	Against                                []Warned
}

type Warned struct {
	Ingredient int64
	Areas      []string // where the drug has to work. Another area is not checked, never nothing found
	IsNamed    bool     // false: the documents are about another drug like it
}

// Interaction is a draft too, as Warning is.
type Interaction struct {
	Code, Severity, Effect, Management string
	Cases                              []InteractionCase
}

// InteractionCase is the pairs of which all of this is the same. Severity, Effect and Management: nil as in the interaction.
type InteractionCase struct {
	Pairs                        [][]int64 // two each. AreasA is of the first one, and AreasB of the second
	AreasA, AreasB               []string  // as in Warned
	Applies                      *string   // to which forms, in words. Nil: the data say nothing of it
	IsNamed                      bool      // false: the documents name the group only, or are about another drug of it
	Severity, Effect, Management *string
}

// InteractionGap is what documents say of these ingredients together with something, and is not, or not all, in the interactions.
type InteractionGap struct {
	Said        string
	Ingredients []int64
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

	rows, err := q.ListWarningsForDevice(ctx)
	if err != nil {
		return all, err
	}
	warnings := map[string][]Warning{}
	for _, w := range rows {
		its := warnings[w.Topic]
		if len(its) == 0 || its[len(its)-1].Code != w.Code {
			its = append(its, Warning{Code: w.Code, Drugs: w.DrugGroupTh, Severity: w.Severity, Message: w.MessageTh, Advice: w.AdviceTh,
				MinAge: w.MinAgeMonths, MaxAge: w.MaxAgeMonths, Trimesters: w.Trimesters, IsForFertile: w.Fertile})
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
		all.Topics = append(all.Topics, Topic{t.Code, t.NameTh, t.Kind, warnings[t.Code], t.Gaps})
	}
	pairs, err := q.ListInteractions(ctx)
	if err != nil {
		return all, err
	}
	sent := map[string]bool{} // two that were merged can make one pair twice, also with its sides the other way round
	for _, p := range pairs {
		if last := len(all.Interactions) - 1; last < 0 || all.Interactions[last].Code != p.Code {
			all.Interactions = append(all.Interactions, Interaction{Code: p.Code, Severity: p.Severity, Effect: p.EffectTh, Management: p.ManagementTh})
		}
		its := &all.Interactions[len(all.Interactions)-1]
		one := InteractionCase{AreasA: p.AreasA, AreasB: p.AreasB, Applies: p.AppliesTh, IsNamed: p.NamedInSource, Severity: p.OwnSeverity, Effect: p.OwnEffect, Management: p.OwnManagement}
		same, _ := json.Marshal([]any{p.Code, p.AppliesTh, p.NamedInSource, p.OwnSeverity, p.OwnEffect, p.OwnManagement})
		for n, a := range p.MainA {
			sides := []string{fmt.Sprint(a, slices.Sorted(slices.Values(p.AreasA))), fmt.Sprint(p.MainB[n], slices.Sorted(slices.Values(p.AreasB)))}
			slices.Sort(sides)
			if key := fmt.Sprint(string(same), sides); !sent[key] {
				sent[key] = true
				one.Pairs = append(one.Pairs, []int64{a, p.MainB[n]})
			}
		}
		if len(one.Pairs) > 0 {
			its.Cases = append(its.Cases, one)
		}
	}
	gaps, err := q.ListInteractionGaps(ctx)
	if err != nil {
		return all, err
	}
	for _, g := range gaps {
		all.InteractionGaps = append(all.InteractionGaps, InteractionGap{g.SaidTh, g.MainIds})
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
