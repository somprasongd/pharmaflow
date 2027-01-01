package label

import (
	"context"
	"encoding/json"
	"reflect"
	"slices"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// revisionOf is the revision of a label of the shop, or nil.
func revisionOf(all []labelapi.OwnLabel, id int64, number int32) *labelapi.OwnRevision {
	for _, l := range all {
		for n := range l.Revisions {
			if l.Id == id && l.Revisions[n].Number == number {
				return &l.Revisions[n]
			}
		}
	}
	return nil
}

// warned is what there is to warn of in the words that somebody saves, in JSON: of what they began with, and what was known of that. The page says only where they began.
// Nothing: it does not say that either, so nobody knows. all: what the shop wrote for the product. typed gets of which drug the words are, when it leaves that out and the revision that they began with had it.
func (s *Service) warned(ctx context.Context, tx *db.Tx, its catalog.ToLabel, drugKey string, all []labelapi.OwnLabel, typed *labelapi.OwnLabelWritten) ([]byte, error) {
	began := typed.Began
	if began == nil {
		return nil, nil
	}
	is := labelapi.OwnWarned{IsOfOldDrug: began.DrugKey != drugKey, Here: []labelapi.ProductDetails{}, IsUnknown: (began.Code == nil) != (began.Release == nil)}
	if began.Code != nil && began.Release != nil {
		ended, err := ownFor(ctx, tx, true, its.ID)
		if err != nil {
			return nil, err
		}
		own := ownOf(*began.Code)
		if own == nil {
			err = s.warnedOfCentral(ctx, tx, its, typed, &is)
		} else if v := revisionOf(slices.Concat(all, ended[its.ID]), *own, *began.Release); v != nil {
			goOn(*v, drugKey, typed, &is)
		} else if typed.Copied != nil {
			var there map[int64][]labelapi.OwnLabel
			there, err = ownFor(ctx, tx, false, typed.Copied.ProductId)
			v := revisionOf(there[typed.Copied.ProductId], *own, *began.Release)
			is.IsUnknown = v == nil || !isAccepted(*v)
		} else {
			is.IsUnknown = true
		}
		if err != nil {
			return nil, err
		}
	}
	if typed.Copied != nil {
		_, here, err := s.goods.Described(ctx, tx, its.ID)
		if err != nil {
			return nil, err
		}
		var now labelapi.ProductDetails
		if err := json.Unmarshal(here, &now); err != nil {
			return nil, err
		}
		if !slices.ContainsFunc(is.Here, func(then labelapi.ProductDetails) bool { return reflect.DeepEqual(then, now) }) {
			is.Here = append(is.Here, now)
		}
		// Somebody changed the product meanwhile. How it differed from the other one before is not here any more.
		is.IsUnknown = is.IsUnknown || began.Version != its.Version
	}
	return json.Marshal(is)
}

// goOn adds what there is to warn of in a revision of this product. Once a pharmacist accepted it, only whether the drug changed since.
func goOn(v labelapi.OwnRevision, drugKey string, typed *labelapi.OwnLabelWritten, is *labelapi.OwnWarned) {
	is.IsOfOldDrug = is.IsOfOldDrug || v.DrugKey != drugKey
	if isAccepted(v) {
		return
	}
	if v.Copied != nil && typed.Copied == nil {
		typed.Copied = &labelapi.CopiedFrom{ProductId: v.Copied.ProductId, Version: v.Copied.Version}
	}
	if is.IsUnknown = v.Warned == nil; !is.IsUnknown {
		is.IsOfOldDrug, is.IsUnknown = is.IsOfOldDrug || v.Warned.IsOfOldDrug, v.Warned.IsUnknown
		is.Refused, is.Label = v.Warned.Refused, v.Warned.Label
		if c := v.Copied; c != nil && c.ProductId == typed.Copied.ProductId && c.Version == typed.Copied.Version {
			is.Here = append(is.Here, v.Warned.Here...)
		} else if c != nil { // they were not compared with that one
			is.IsUnknown = true
		}
	}
	if v.IsAccepted != nil {
		is.Refused = &labelapi.OwnRefused{Number: v.Number, Reason: v.Reason}
	}
}

// warnedOfCentral adds what the page says of a label of the central data, for the product that the words are of. When that one changed since the page was loaded, nobody knows whether its strength was sure then.
func (s *Service) warnedOfCentral(ctx context.Context, r db.Reader, its catalog.ToLabel, typed *labelapi.OwnLabelWritten, is *labelapi.OwnWarned) (err error) {
	code, isMoved := *typed.Began.Code, is.IsOfOldDrug
	if typed.Copied != nil {
		if its, err = s.goods.WhatToLabel(ctx, r, typed.Copied.ProductId); err != nil {
			return err
		}
		isMoved = its.Version != typed.Copied.Version
	}
	if is.IsUnknown = strings.ContainsRune(code, 0); is.IsUnknown { // the database refuses to look for that
		return nil
	}
	found, err := s.drugs.Labels(ctx, r, false, code)
	if is.IsUnknown = len(found) == 0 || found[0].Release != *typed.Began.Release; err != nil || is.IsUnknown {
		return err
	}
	l, isExact := found[0], false
	if !isMoved && cannotLook(its) == "" {
		fits, err := s.drugs.MatchLabels(ctx, r, []drugref.Formula{{Form: *its.Form, Route: *its.Route, Ingredients: its.Ingredients}})
		if err != nil {
			return err
		}
		isExact = slices.Contains(fits[0].Exact, code)
	}
	if !isExact || l.HasUnsourced || l.Note != nil {
		is.Label = &labelapi.BegunLabel{Code: l.Code, Name: l.Name, IsStrengthUnsure: !isExact, HasUnsourced: l.HasUnsourced, Note: l.Note}
	}
	return nil
}
