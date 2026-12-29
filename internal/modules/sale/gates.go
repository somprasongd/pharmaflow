package sale

import (
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
)

// The gates before payment that nobody can release (docs/design/02-flows-rules.md section 1), looked at again. What a product is
// comes with catalog.ToPrice.CannotSell, and a bill without a total has NoTotal, so what is left are the gates that have no
// rules yet. What somebody approved is in approvals.go. Who was on duty is in duty.go. No bill says whether a shift was open, when who sold gave a PIN, or what the
// patient was asked, so nothing is said of those: every bill would wait for people. They need the proofs of issue 353. test/cases/sale-gates.json
// holds for the terminal and for this.

// gatesWithoutRules are for the same products, and people get one word for them.
type gatesWithoutRules struct {
	gates []int
	about func(catalog.ToPrice) bool
	why   string
}

// notBuilt is the list of packages/rules/src/gates/not-built.ts. Whoever builds one there takes its number away here too, once
// this side looks for it or people agreed that it cannot: a test fails when only one of the two changes.
var notBuilt = []gatesWithoutRules{
	{[]int{5}, mayBeSpecial, PrescriptionUnchecked},
	{[]int{6, 7, 8}, mayHaveIngredient, HistoryUnchecked},
	{[]int{26}, mayBeControlled, LimitUnchecked},
	{[]int{10, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 27}, catalog.ToPrice.AsDrug, DrugRulesUnchecked},
}

// onCredit is in that list too. No bill can say that it is on credit: one that nobody paid has NotPaid.
const onCredit = 13

// ofGates says which lines are of a product that a gate without rules may be about. of: what each was when it was sold, or nil
// when nobody knows: then another reason says why on that line, and it may have been a drug for the others. Without a drug or
// a herbal the terminal only tells it and goes on, so here it is nothing.
func ofGates(of []*catalog.ToPrice) (all []ask) {
	if !slices.ContainsFunc(of, func(u *catalog.ToPrice) bool { return u == nil || isDrugOrHerbal(*u) }) {
		return nil
	}
	for _, row := range notBuilt {
		for i, u := range of {
			all = addTo(all, u != nil && row.about(*u), i+1, row.why)
		}
	}
	return all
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
