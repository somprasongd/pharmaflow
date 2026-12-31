package drugref

import (
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/drugref/internal/drugrefdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Label is the text for one drug, word for word as the central data has it. Nothing keeps yet that a pharmacist checked one (issue 26).
type Label struct {
	// IsExact: for this form, route, whole mixture and strength. If not, a strength is not known, and a person has to choose it.
	IsExact        bool
	Code           string
	Release        int32 // the one that this text came with
	Name           string
	Audience       string // any, adult or child
	MinAge, MaxAge *int32 // in months: from the one on, and below the other. Nil: the source names no number
	DoseSource     string // document, or prescriber or registered_label: then no line has the dose
	HasUnsourced   bool   // it has words that no document says. Note tells which
	Note           *string
	Lines          []LabelLine // what is printed
	// The whole text, to read.
	UsedFor, HowToUse, Warnings, Notice *string
	Sources                             []Source
}

// NoLabel is why no label is for exactly a drug.
type NoLabel string

const (
	NoLabelAtAll       NoLabel = "no_label"              // not for this form, route and mixture in any strength
	OtherStrength      NoLabel = "other_strength"        // every one is for another strength
	StrengthNotSame    NoLabel = "strength_not_compared" // one may be, but it says no strength, or in a unit that cannot be compared
	StrengthNotAllSaid NoLabel = "strength_unknown"      // one may be, but not every strength of the drug is known
)

// LabelLine is with the code of its phrase and the numbers in it, or without a code when the label has words of its own.
type LabelLine struct {
	Field, Text, Phrase string
	Numbers             map[string]string
}

// Phrase is one revision of a text that many labels use, with a mark such as {n} for each number.
type Phrase struct {
	Revision   int64
	Code, Text string
	IsInUse    bool // false: it was withdrawn. An older revision is still in use
}

var mark = regexp.MustCompile(`^[a-z_]+$`) // as drugref.marks

var number = regexp.MustCompile(`^[0-9¼-¾⅐-⅞]+([./–-][0-9¼-¾⅐-⅞]+)*$`) // as drugref.values_ok

// With is the phrase as it is printed. Not ok: a number is missing or one too many, or it is none.
func (p Phrase) With(numbers map[string]string) (text string, ok bool) {
	text, ok = p.Text, p.Text != ""
	for name, n := range numbers {
		ok = ok && mark.MatchString(name) && number.MatchString(n) && strings.Contains(p.Text, "{"+name+"}")
		text = strings.ReplaceAll(text, "{"+name+"}", n)
	}
	return text, ok && !strings.Contains(text, "{")
}

// Phrases gives those in use with one of these codes by their code, and these revisions, in use or not, by their number.
func (*Service) Phrases(ctx context.Context, r db.Reader, codes []string, revisions []int64) (map[string]Phrase, map[int64]Phrase, error) {
	rows, err := drugrefdb.New(r).ListPhrases(ctx, drugrefdb.ListPhrasesParams{Codes: codes, Revisions: revisions})
	byCode, byRevision := map[string]Phrase{}, map[int64]Phrase{}
	for _, p := range rows {
		one := Phrase{p.RevisionID, p.Code, p.TextTh, p.IsInUse}
		byCode[p.Code], byRevision[p.RevisionID] = one, one
	}
	return byCode, byRevision, err
}

// PhraseToChoose is a phrase in use, with its marks in the order of the text.
type PhraseToChoose struct {
	Code, Part, Text string
	Marks            []string
}

var markIn = regexp.MustCompile(`\{([a-z_]+)\}`)

// PhrasesToChoose gives all that a person may put on a label.
func (*Service) PhrasesToChoose(ctx context.Context, r db.Reader) ([]PhraseToChoose, error) {
	rows, err := drugrefdb.New(r).ListPhrasesToChoose(ctx)
	all := make([]PhraseToChoose, 0, len(rows))
	for _, p := range rows {
		one := PhraseToChoose{p.Code, p.Part, p.TextTh, []string{}}
		for _, m := range markIn.FindAllStringSubmatch(p.TextTh, -1) {
			if !slices.Contains(one.Marks, m[1]) {
				one.Marks = append(one.Marks, m[1])
			}
		}
		all = append(all, one)
	}
	return all, err
}

type Source struct {
	Kind, Title, URL string
	Section          *string
}

// Formula is what decides which label is for a drug: all that is in it, and every ingredient in the register.
type Formula struct {
	Form, Route string
	Ingredients []ItemIngredient
}

// Match is the codes of the labels in use for a drug. A label for another strength, or for one that cannot be compared, is only a reason.
type Match struct {
	Exact, ToChoose []string
	Why             NoLabel // why none is exact, or empty
}

// MatchLabels gives the labels for each of these. It asks the database once, also for thousands.
func (*Service) MatchLabels(ctx context.Context, r db.Reader, formulas []Formula) ([]Match, error) {
	asked := make([][]any, 0, len(formulas))
	for _, f := range formulas {
		parts := make([][]*string, 0, len(f.Ingredients))
		for _, i := range f.Ingredients {
			parts = append(parts, []*string{&i.Code, orNil(i.Strength), i.StrengthUnit, orNil(i.PerAmount), i.PerUnit})
		}
		asked = append(asked, []any{f.Form, f.Route, parts})
	}
	drugs, err := json.Marshal(asked)
	if err != nil {
		return nil, err
	}
	rows, err := drugrefdb.New(r).MatchLabels(ctx, drugs)
	if err != nil {
		return nil, err
	}
	all := slices.Repeat([]Match{{Why: NoLabelAtAll}}, len(formulas))
	for _, l := range rows { // the nearest of each come first
		its := &all[l.N-1]
		if its.Why == NoLabelAtAll {
			its.Why = [...]NoLabel{1: "", 2: StrengthNotSame, 3: StrengthNotSame, 4: OtherStrength}[l.Fit]
			if l.Fit == 2 && slices.ContainsFunc(formulas[l.N-1].Ingredients, func(i ItemIngredient) bool { return i.Strength == "" }) {
				its.Why = StrengthNotAllSaid
			}
		}
		switch l.Fit {
		case 1:
			its.Exact = append(its.Exact, l.Code)
		case 2:
			its.ToChoose = append(its.ToChoose, l.Code)
		}
	}
	return all, nil
}

// ListLabels gives the labels for one drug as MatchLabels finds them, with their text.
func (s *Service) ListLabels(ctx context.Context, r db.Reader, form, route string, ingredients []ItemIngredient) ([]Label, NoLabel, error) {
	fits, err := s.MatchLabels(ctx, r, []Formula{{form, route, ingredients}})
	if err != nil {
		return nil, "", err
	}
	all, err := s.Labels(ctx, r, false, append(fits[0].Exact, fits[0].ToChoose...)...)
	for n := range all {
		all[n].IsExact = slices.Contains(fits[0].Exact, all[n].Code)
	}
	return all, fits[0].Why, err
}

// LabelAim is what a label is, without its words. Aim changes with the drug, the strength and the ages that it is for.
type LabelAim struct {
	Release             int32
	Name, Audience, Aim string
}

// LabelAims gives it for each of these labels that is in use, all of one label from one revision.
func (*Service) LabelAims(ctx context.Context, r db.Reader, codes ...string) (map[string]LabelAim, error) {
	rows, err := drugrefdb.New(r).ListLabelAims(ctx, codes)
	aims := make(map[string]LabelAim, len(rows))
	for _, l := range rows {
		aims[l.Code] = LabelAim{l.Version, l.NameTh, l.Audience, l.Aim}
	}
	return aims, err
}

// Labels gives all of those in use, or only those with one of these codes: none of them for no code. IsExact says nothing in it, as it is not about one drug.
func (*Service) Labels(ctx context.Context, r db.Reader, isAll bool, codes ...string) ([]Label, error) {
	q := drugrefdb.New(r)
	rows, err := q.ListLabels(ctx, drugrefdb.ListLabelsParams{IsAll: isAll, Codes: codes})
	if err != nil {
		return nil, err
	}
	all, revisions, at := make([]Label, 0, len(rows)), make([]int64, 0, len(rows)), map[int64]int{}
	for n, l := range rows {
		revisions, at[l.RevisionID] = append(revisions, l.RevisionID), n
		all = append(all, Label{Code: l.Code, Release: l.Version, Name: l.NameTh, Audience: l.Audience, MinAge: l.MinAgeMonths, MaxAge: l.MaxAgeMonths, DoseSource: l.DoseSource,
			HasUnsourced: l.HasUnsourced, Note: l.NoteTh, UsedFor: l.UsedForTh, HowToUse: l.HowToUseTh, Warnings: l.WarningsTh, Notice: l.NoticeTh})
	}
	lines, err := q.ListLabelLines(ctx, revisions)
	if err != nil {
		return nil, err
	}
	for _, n := range lines {
		numbers := map[string]string{}
		if err := json.Unmarshal(n.Numbers, &numbers); err != nil {
			return nil, err
		}
		text, _ := Phrase{Text: n.TextTh}.With(numbers)
		its := &all[at[n.RevisionID]]
		its.Lines = append(its.Lines, LabelLine{n.Field, text, n.Phrase, numbers})
	}
	sources, err := q.ListLabelSources(ctx, revisions)
	for _, s := range sources {
		its := &all[at[s.RevisionID]]
		its.Sources = append(its.Sources, Source{s.Kind, s.Title, s.Url, s.Section})
	}
	return all, err
}
