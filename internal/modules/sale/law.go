package sale

import (
	"slices"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
)

// Gates 5, 25 and 26, which the server looks at itself in every bill, whatever the bill says that the terminal looked at (docs/design/02-flows-rules.md
// section 1, docs/design/04-legal.md section 6). The rules are those of packages/rules/src/gates/law.ts and limit.ts. test/cases/sale-gates.json holds for
// both, and a test compares the numbers and the forms.

const mostTablets, mostBottles, mostMl = 20, 3, 180

var (
	tablets   = strings.Fields("tablet tablet_mr tablet_ec tablet_chew tablet_odt tablet_eff tablet_disp capsule capsule_mr capsule_ec")
	liquids   = strings.Fields("oral_liquid oral_drops")
	unlimited = strings.Fields("gum sublingual lozenge gargle mouth_paste mouth_spray eye_drops eye_ointment ear nasal inhaler nebuliser vapour cream ointment gel lotion skin_solution skin_spray skin_powder skin_paste shampoo plaster patch vaginal_tablet vaginal_cream suppository enema injection")
)

// unsure is what to say instead of a bill that was sold before the server was restored: what is here of a product may be older than what the terminal had.
var unsure = map[string]string{NoPrescription: PrescriptionUnchecked, TramadolSold: DrugRulesUnchecked, OverLimit: LimitUnchecked, LimitUncountable: LimitUnchecked}

// plenty is more millilitres than any limit, and so little that no sum of all lines is too large.
const plenty = 1_000_000

// limited is how much of a drug with a limit is in a line. ml: 0 of what is no liquid.
type limited struct {
	line      int
	count, ml int64
}

// ofLaw says what is wrong with the lines as they were sold. Where only later data say so, or the unit or the quantity cannot be right, it says as ofGates
// does that nobody looked. of and its paper: as in ofGates. A line whose product was saved since has none: ProductChanged says so.
func ofLaw(b Bill, units []catalog.Unit, of []*catalog.ToPrice, in map[int64]catalog.Contents, paper paper) (all []ask) {
	var ofTablets, coughLiquids, allergyLiquids []limited
	for i, u := range of {
		if u == nil {
			continue
		}
		l, its, base := b.Lines[i], in[b.Lines[i].Product], inBase(b.Lines[i].Qty, b.Lines[i].Factor)
		add := func(is bool, why string) { all = addTo(all, is, i+1, why) }
		add(isClass(*u, "special") && !paper.has(5, i+1), NoPrescription)
		add(its.Has[tramadol] && !its.Since[tramadol], TramadolSold)
		add(its.Since[tramadol], DrugRulesUnchecked)

		isCough := its.Has[catalog.Dextromethorphan]
		isAllergy := slices.ContainsFunc(catalog.Antihistamines, func(code string) bool { return its.Has[code] })
		isSince := its.Since[catalog.Dextromethorphan] || slices.ContainsFunc(catalog.Antihistamines, func(code string) bool { return its.Since[code] })
		isTablet, isLiquid := its.Form != nil && slices.Contains(tablets, *its.Form), its.Form != nil && slices.Contains(liquids, *its.Form)
		canCount := isTablet && (its.BaseUnit == "เม็ด" || its.BaseUnit == "แคปซูล") || isLiquid && its.BaseUnit == "ขวด" && its.BottleMl != nil
		switch {
		case !isCough && !isAllergy || !mayBeControlled(*u) || isClass(*u, "special"):
		case its.Form != nil && slices.Contains(unlimited, *its.Form) || isTablet && !isCough: // the notice does not limit these
		case isSince:
			add(true, LimitUnchecked)
		case !canCount:
			add(true, LimitUncountable)
		case base == nil || !isUnitOf(units, l): // QtyWrong, UnitOther
			add(true, LimitUnchecked)
		default:
			one := limited{line: i + 1, count: int64(*base)}
			if isTablet {
				ofTablets = append(ofTablets, one)
				continue
			}
			one.ml = min(one.count*int64(*its.BottleMl), plenty)
			if isCough {
				coughLiquids = append(coughLiquids, one)
			}
			if isAllergy { // what has both counts in both
				allergyLiquids = append(allergyLiquids, one)
			}
		}
	}
	over := func(these []limited, most int64) {
		var count, ml int64
		for _, one := range these {
			count, ml = count+one.count, ml+one.ml
		}
		for _, one := range these {
			all = addTo(all, (count > most || ml > mostMl) && !slices.Contains(all, ask{one.line, OverLimit}), one.line, OverLimit)
		}
	}
	over(ofTablets, mostTablets)
	over(coughLiquids, mostBottles)
	over(allergyLiquids, mostBottles)
	return all
}
