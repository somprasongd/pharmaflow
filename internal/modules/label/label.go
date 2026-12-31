// Package label looks after what is printed on the label of a drug: the labels of the central data that are for a product, and which of
// them a pharmacist chose for it. What a shop writes itself is kept with its drafts, and used once a pharmacist accepted it. What was printed comes later (issue 63).
//
// It never chooses one of several, and never gives a mixture the label of one of its drugs. Nobody has to have checked a text, and
// the screen says so (ADR 0037).
package label

import (
	"context"
	"slices"
	"sync"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

type Service struct {
	db    *db.DB
	goods *catalog.Service
	drugs *drugref.Service

	asking sync.Map // the devices for which a set of labels is being made
}

func New(d *db.DB, goods *catalog.Service, drugs *drugref.Service) *Service {
	return &Service{db: d, goods: goods, drugs: drugs}
}

func (s *Service) ofProduct(ctx context.Context, who db.Actor, id int64) (all labelapi.ProductLabels, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		all = labelapi.ProductLabels{Labels: []labelapi.DrugLabel{}, ToChoose: []labelapi.DrugLabel{}, Chosen: []labelapi.ChosenLabel{}, ToChooseAgain: []labelapi.ChosenLabel{}, Own: []labelapi.OwnLabel{}, Ended: []labelapi.OwnLabel{}} // it may run again
		its, err := s.goods.WhatToLabel(ctx, r, id)
		if err != nil {
			return err
		}
		made, err := choicesFor(ctx, r, its)
		if err != nil {
			return err
		}
		used, _ := made.written(id)
		all.ForVersion, all.DrugKey, all.Own, all.Labels = its.Version, made.keys[id], append(all.Own, made.own[id]...), append(all.Labels, used...)
		why, found, fits := cannotLook(its), []drugref.Label(nil), drugref.Match{}
		if why == "" {
			var none drugref.NoLabel
			found, none, err = s.drugs.ListLabels(ctx, r, *its.Form, *its.Route, its.Ingredients)
			why = labelapi.NoLabel(none)
		}
		for _, l := range found {
			if l.IsExact {
				all.Labels, fits.Exact = append(all.Labels, shown(l, true)), append(fits.Exact, l.Code)
			} else {
				all.ToChoose, fits.ToChoose = append(all.ToChoose, shown(l, true)), append(fits.ToChoose, l.Code)
			}
		}
		all.Chosen, all.ToChooseAgain = made.of(id, fits)
		if why != "" && len(all.Labels) == 0 {
			all.NoneBecause = &why
		}
		if err != nil {
			return err
		}
		if all.Choices, err = made.toShow(ctx, r, id, all.ToChooseAgain); err != nil {
			return err
		}
		ended, err := ownFor(ctx, r, true, id)
		if err != nil {
			return err
		}
		all.Ended = append(all.Ended, ended[id]...)
		return namePeople(ctx, r, id, all.Own, all.Ended)
	})
	return all, err
}

func (s *Service) phrases(ctx context.Context, who db.Actor) (out labelapi.LabelPhrases, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) (err error) {
		out, err = s.phrasesOf(ctx, r, func(labelapi.LabelPhrasePart) bool { return true })
		return err
	})
	return out, err
}

// phrasesOf is what somebody can put on a label: the phrases of the central data of some parts, and the warnings of the legal entity.
func (s *Service) phrasesOf(ctx context.Context, r db.Reader, isWanted func(labelapi.LabelPhrasePart) bool) (out labelapi.LabelPhrases, err error) {
	all, err := s.drugs.PhrasesToChoose(ctx, r)
	if err != nil {
		return out, err
	}
	out.Phrases = make([]labelapi.LabelPhrase, 0, len(all))
	for _, p := range all {
		if part := labelapi.LabelPhrasePart(p.Part); isWanted(part) {
			out.Phrases = append(out.Phrases, labelapi.LabelPhrase{Code: p.Code, Part: part, Text: p.Text, Marks: p.Marks})
		}
	}
	out.Warnings, err = warnings(ctx, r)
	return out, err
}

// cannotLook is why no label can be looked for, or "". A label is for a whole drug, so what is known in part finds none.
func cannotLook(its catalog.ToLabel) labelapi.NoLabel {
	switch {
	case its.Kind != nil && *its.Kind != "drug":
		return labelapi.NoLabelNotDrug
	case its.IsKit:
		return labelapi.NoLabelKit
	case its.HasNone:
		return labelapi.NoLabelNoIngredient
	case len(its.Ingredients) == 0 || slices.ContainsFunc(its.Ingredients, func(i drugref.ItemIngredient) bool { return i.Code == "" }):
		return labelapi.NoLabelIngredientsUnknown
	case its.Form == nil || its.Route == nil || *its.Route == "other":
		return labelapi.NoLabelFormUnknown
	}
	return ""
}

// shown is a label of the central data. withPhrases: for who may copy it. What a device keeps goes without, and stays as it is.
func shown(l drugref.Label, withPhrases bool) labelapi.DrugLabel {
	its := labelapi.DrugLabel{Code: l.Code, Release: l.Release, IsChecked: false, Name: l.Name, Audience: labelapi.LabelAudience(l.Audience), MinAgeMonths: l.MinAge, MaxAgeMonths: l.MaxAge,
		DoseSource: labelapi.LabelDoseSource(l.DoseSource), HasUnsourced: l.HasUnsourced, Note: l.Note, Lines: []labelapi.LabelLine{}, UsedFor: l.UsedFor, HowToUse: l.HowToUse, Warnings: l.Warnings, Notice: l.Notice, Sources: []labelapi.LabelSource{}}
	for _, n := range l.Lines {
		its.HasDose = its.HasDose || n.Field == "dose"
		one := labelapi.LabelLine{Field: labelapi.LabelLineField(n.Field), Text: n.Text}
		if withPhrases && n.Phrase != "" {
			numbers := numbersOf(n.Numbers)
			one.Phrase, one.Numbers = &n.Phrase, &numbers
		}
		its.Lines = append(its.Lines, one)
	}
	for _, s := range l.Sources {
		its.Sources = append(its.Sources, labelapi.LabelSource{Kind: s.Kind, Title: s.Title, Url: s.URL, Section: s.Section})
	}
	return its
}
