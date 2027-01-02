package sale

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// The gates before payment that nobody can release (docs/design/02-flows-rules.md section 1), looked at again. What a product is
// comes with catalog.ToPrice.CannotSell, a bill without a total has NoTotal, and what breaks gates 5, 25 and 26 is in law.go. So what is left are the gates that have no
// rules yet, and where those three could not be looked at. What somebody approved is in approvals.go. Who was on duty is in duty.go. No bill says whether a shift was open or when who sold gave a PIN, so nothing
// is said of those: every bill would wait for people. They need the proofs of issue 353. Of some of the others a bill says that the terminal looked,
// and then nobody has to (Checked). That the patient was not asked is no reason either (docs/adr/0040-block-warn-or-review-later.md): who opens the
// bill reads it. test/cases/sale-gates.json holds for the terminal and for this.

// gatesWithoutRules are for the same products, and people get one word for them. instead: what ofLaw says of a line when it is known to be wrong.
type gatesWithoutRules struct {
	gates   []int
	about   func(catalog.ToPrice) bool
	why     string
	instead []string
}

// notBuilt is the list of packages/rules/src/gates/not-built.ts. Whoever builds one there takes its number away here too, once
// this side looks for it or people agreed that it cannot: a test fails when only one of the two changes.
var notBuilt = []gatesWithoutRules{
	{[]int{5}, mayBeSpecial, PrescriptionUnchecked, []string{NoPrescription}},
	{[]int{6, 7, 8}, mayHaveIngredient, HistoryUnchecked, nil},
	{[]int{26}, mayBeControlled, LimitUnchecked, []string{OverLimit, LimitUncountable}},
	{[]int{10, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 27}, catalog.ToPrice.AsDrug, DrugRulesUnchecked, nil},
}

// onCredit is in that list too. No bill can say that it is on credit: one that nobody paid has NotPaid.
const onCredit = 13

// claimable are those of them that the rules of rulesVersion look at on the terminal: gates of packages/rules/src/gates/looked.ts. A test compares the two. Of gate 10 the
// terminal looks at what the prescription lacks. Whether a pharmacist saw it the server finds out itself (seenBy), so there a bill may say it and nothing hangs on it.
var claimable = []int{5, 6, 7, 8, 10, 25, 26}

const (
	allAsked  = "all"
	someAsked = "some"
	noneAsked = "none"
)

// readChecked reads what a bill says of the gates, each time that it says it. What is not all right may hide what somebody answered, so nothing of it is left.
func readChecked(said []json.RawMessage) (c Checked) {
	if len(said) != 1 || !says(said[0], &c) || c.Lines == nil || !slices.Contains([]string{allAsked, someAsked, noneAsked}, c.Asked) {
		return Checked{}
	}
	for _, l := range c.Lines {
		if l == nil {
			continue
		}
		if l.Gates == nil || l.Known < 0 || l.Known > 99 {
			return Checked{}
		}
		for i, gate := range l.Gates {
			if gate < 1 || gate > 99 || slices.Contains(l.Gates[:i], gate) {
				return Checked{}
			}
		}
	}
	return c
}

// isBelieved: the bill says which gates the terminal looked at, by the rules that the server knows, and only of those that they have.
func (b Bill) isBelieved() bool {
	return b.Checked != nil && b.Checked.Asked != "" && b.RulesVersion == rulesVersion && len(b.Checked.Lines) == len(b.Lines) &&
		!slices.ContainsFunc(b.Checked.Lines, func(l *CheckedLine) bool {
			return l != nil && slices.ContainsFunc(l.Gates, func(gate int) bool { return !slices.Contains(claimable, gate) })
		})
}

// The two drugs with gates of their own, by the code in the central data (packages/rules/src/gates/law.ts).
const (
	tramadol = "ING-00752"
	warfarin = "ING-00788"
)

// mayBeAbout says whether a gate of a row that is about u, which the terminal did not look at, may be about it alone. It is asked only of a bill that
// isBelieved: of any other all of the row counts. known: how many ingredients the terminal knew.
func mayBeAbout(gate int, u catalog.ToPrice, in catalog.Contents, known int) bool {
	drug := tramadol
	switch gate {
	case 6, 7, 8, 25: // of a general drug or a herbal that the shop does not know either there is nothing to look at, and the page of the bill tells
		return mayBeControlled(u) || in.IsAllKnown || in.Count > known
	case 10:
		return mayBeSpecial(u)
	case 24:
		drug = warfarin
	case 16, 17, 18, 19, 20, 21, 22, 23, 27:
	default:
		return true
	}
	return in.Has[drug] || !in.IsAllKnown && mayBeControlled(u) // neither is in a general drug (POS-07/S6)
}

// ofGates says which lines are of a product that a gate without rules may be about. of: what each was when it was sold, or nil
// when nobody knows: then another reason says why on that line, and it may have been a drug for the others. Without a drug or
// a herbal the terminal only tells it and goes on, so here it is nothing but what ofLaw finds, which comes first. at: when it was sold. paper: of its prescription.
func ofGates(ctx context.Context, r db.Reader, at time.Time, b Bill, units []catalog.Unit, of []*catalog.ToPrice, paper paper) (all []ask, err error) {
	var in map[int64]catalog.Contents
	if slices.ContainsFunc(of, func(u *catalog.ToPrice) bool { return u != nil && mayHaveIngredient(*u) }) {
		products := make([]int64, len(b.Lines))
		for i, l := range b.Lines {
			products[i] = l.Product
		}
		if in, err = catalog.WhatIsIn(ctx, r, at, products, slices.Concat([]string{tramadol, warfarin, catalog.Dextromethorphan}, catalog.Antihistamines)...); err != nil {
			return nil, err
		}
	}
	all = ofLaw(b, units, of, in, paper)
	if !slices.ContainsFunc(of, func(u *catalog.ToPrice) bool { return u == nil || isDrugOrHerbal(*u) }) {
		return all, nil
	}
	isSaid := func(row gatesWithoutRules, line int) bool {
		return slices.ContainsFunc(all, func(a ask) bool { return a.line == line && (a.why == row.why || slices.Contains(row.instead, a.why)) })
	}
	isLeft := func(row gatesWithoutRules, u catalog.ToPrice, line int) bool {
		isTold, has := b.isBelieved() && b.Checked.Lines[line] != nil, in[b.Lines[line].Product] // not told: for the terminal it was something else
		return slices.ContainsFunc(row.gates, func(gate int) bool {
			if paper.has(gate, line+1) {
				return false
			}
			// With a prescription that is not for the line, or does not say who prescribed, nobody looked at it as the law wants, whatever the terminal says.
			if !isTold || gate == 5 && b.Prescribed != nil {
				return true
			}
			its := b.Checked.Lines[line]
			isLooked := gate != 10 && slices.Contains(its.Gates, gate) && (gate == 5 || has.Count <= its.Known) // more was in it when it was sold than what the terminal looked at
			return !isLooked && mayBeAbout(gate, u, has, its.Known)
		})
	}
	for _, row := range notBuilt {
		for i, u := range of {
			all = addTo(all, u != nil && row.about(*u) && !isSaid(row, i+1) && isLeft(row, *u, i), i+1, row.why)
		}
	}
	return all, nil
}

// These are those of packages/rules/src/gates/kind.ts.

func isDrugOrHerbal(u catalog.ToPrice) bool { return u.AsDrug() || *u.Kind == "herbal" }

// mayHaveIngredient: allergies and interactions are about what is in a product, whatever its kind.
func mayHaveIngredient(u catalog.ToPrice) bool {
	if isDrugOrHerbal(u) {
		return true
	}
	return u.HasIngredient == nil && *u.Kind == "supplement" || u.HasIngredient != nil && *u.HasIngredient
}

// isPlain: surely nothing of it is a drug or an ingredient of one, as isSurelyNone in seal.ts. Nil: nobody knows what it was.
func isPlain(u *catalog.ToPrice) bool {
	return u != nil && !isDrugOrHerbal(*u) && u.HasIngredient != nil && !*u.HasIngredient
}

// isControlled: surely a dangerous or specially controlled drug.
func isControlled(u catalog.ToPrice) bool {
	return u.Kind != nil && u.LegalClass != nil && mayBeControlled(u) && !u.NeedsPharmacist && !u.NamedLikeDrug
}

// mayBeControlled: a dangerous or specially controlled drug, or what may be one.
func mayBeControlled(u catalog.ToPrice) bool { return u.AsDrug() && !isClass(u, "general") }

func mayBeSpecial(u catalog.ToPrice) bool { return mayBeControlled(u) && !isClass(u, "dangerous") }

// isClass: a class cannot be relied on while a pharmacist still has to look.
func isClass(u catalog.ToPrice, class string) bool {
	return !u.NeedsPharmacist && !u.NamedLikeDrug && u.LegalClass != nil && *u.LegalClass == class
}
