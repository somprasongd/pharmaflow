package drugref

import (
	"maps"
	"regexp"
	"slices"
	"strings"
)

// inThai is how the labels of the central data write some of its units of strength.
var inThai = map[string][]string{"mg": {"มก.", "มิลลิกรัม"}, "g": {"ก.", "กรัม"}, "mcg": {"มคก.", "ไมโครกรัม"}, "mL": {"มล."}}

// counts can say how many there are in the pack, so a number of them is no strength. "/dose" is.
var counts = []string{"piece", "dose", "hour", "unit"}

// withoutStrength adds to names what is left of each without a strength at its end, such as "500 mg" or "5 mg/5 mL".
// units are those of the central data. Anything else stays: a name is not cut on a guess.
func withoutStrength(names []string, units map[string]bool) []string {
	var of, per []string
	for _, code := range slices.Sorted(maps.Keys(units)) {
		for _, unit := range append([]string{code}, inThai[code]...) {
			per = append(per, regexp.QuoteMeta(unit))
			if !slices.Contains(counts, code) {
				of = append(of, regexp.QuoteMeta(unit))
			}
		}
	}
	if len(of) == 0 {
		return names
	}
	const number = `[0-9][0-9,]*(?:\.[0-9]+)?\s*`
	end := regexp.MustCompile(`(?i)\s+` + number + `(?:` + strings.Join(of, "|") + `)(?:\s*/\s*(?:` + number + `)?(?:` + strings.Join(per, "|") + `))?$`)
	all := slices.Clone(names)
	for _, name := range names {
		for at := end.FindStringIndex(name); at != nil && at[0] > 0; at = end.FindStringIndex(name) { // "0.1% 15 g" has two
			name = name[:at[0]]
			all = append(all, name)
		}
	}
	return all
}
