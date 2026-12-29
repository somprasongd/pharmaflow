package drugref

import (
	"context"
	"encoding/json"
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

type LabelLine struct{ Field, Text string }

type Source struct {
	Kind, Title, URL string
	Section          *string
}

// ListLabels finds the labels in use for a drug of which every ingredient is in the list and in the register.
func (*Service) ListLabels(ctx context.Context, r db.Reader, form, route string, ingredients []ItemIngredient) ([]Label, error) {
	parts := make([][]*string, 0, len(ingredients))
	for _, i := range ingredients {
		parts = append(parts, []*string{&i.Code, orNil(i.Strength), i.StrengthUnit, orNil(i.PerAmount), i.PerUnit})
	}
	said, err := json.Marshal(parts)
	if err != nil {
		return nil, err
	}
	q := drugrefdb.New(r)
	rows, err := q.ListLabels(ctx, drugrefdb.ListLabelsParams{Parts: said, Form: form, Route: route})
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	all, revisions := make([]Label, 0, len(rows)), make([]int64, 0, len(rows))
	for _, l := range rows {
		revisions = append(revisions, l.RevisionID)
		all = append(all, Label{IsExact: l.IsExact, Code: l.Code, Release: l.Version, Name: l.NameTh, Audience: l.Audience, MinAge: l.MinAgeMonths, MaxAge: l.MaxAgeMonths, DoseSource: l.DoseSource,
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
		text := n.TextTh
		for mark, number := range numbers {
			text = strings.ReplaceAll(text, "{"+mark+"}", number)
		}
		its := &all[slices.Index(revisions, n.RevisionID)]
		its.Lines = append(its.Lines, LabelLine{n.Field, text})
	}
	sources, err := q.ListLabelSources(ctx, revisions)
	for _, s := range sources {
		its := &all[slices.Index(revisions, s.RevisionID)]
		its.Sources = append(its.Sources, Source{s.Kind, s.Title, s.Url, s.Section})
	}
	return all, err
}
