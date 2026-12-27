package catalog

import (
	"regexp"
	"strings"
)

// A strength that somebody typed: a number, its unit, and what it is per or together with, such as 500, 500mg,
// 250 mg/5 ml or 500/125 mg. The units are those of drugref.strength_unit, most also while they are half typed.
const (
	typedNumber = `([0-9][0-9,]*(?:\.[0-9]*)?|\.[0-9]+)`
	typedUnit   = `(m(?:g|l|cg?|eq?|m(?:ol?)?)?|gm?|l|iu?|u(?:n(?:it?)?)?s?|dose|hour|piece|%(?: *[wv](?:/[wv]?)?)?)\.?`
)

var (
	typedStrength = regexp.MustCompile(` ` + typedNumber + `(?: *` + typedUnit + `)?(?: *[/+] *` + typedNumber + `?(?: *` + typedUnit + `)?)* `)
	strengthPart  = regexp.MustCompile(`([/+]?) *` + typedNumber + `?(?: *` + typedUnit + `)?`)
)

// strengths takes the strengths out of what somebody typed. Each is a pattern for PostgreSQL, which finds it in whatever
// way it is written but not inside another number: 5 mg is not in 25 mg or 1.5 mg. names is the rest.
func strengths(typed string) (patterns []string, names string) {
	patterns = []string{}
	// Every space twice, so that one strength can begin where another ends.
	names = typedStrength.ReplaceAllStringFunc(" "+strings.ReplaceAll(strings.ToLower(typed), " ", "  ")+" ", func(one string) string {
		pattern, hasUnit := `(?<![0-9]|[0-9][.,])`, true
		for _, part := range strengthPart.FindAllStringSubmatch(strings.TrimSpace(one), -1) {
			with, number, unit := part[1], part[2], strings.TrimSuffix(part[3], "s")
			if strings.HasPrefix(unit, "%") {
				unit = "%" // with or without w/v, and most do not write it
			}
			switch {
			case number == "" && unit == "":
				continue // "250 mg/", and the rest is not typed yet
			case with != "" && !hasUnit:
				pattern += ` *[a-z%]* *[/+] *` // 500/125 mg is also written 500 mg + 125 mg
			case with != "":
				pattern += ` *[` + with + `] *`
			}
			if with == "/" && unit != "" && (number == "" || number == "1") {
				pattern += `(1 *)?` // mg/ml is mg/1 ml
			} else if number != "" {
				pattern += numberPattern(number) + ` *`
			}
			pattern += unit
			hasUnit = unit != ""
		}
		patterns = append(patterns, pattern)
		return " "
	})
	return patterns, strings.Join(strings.Fields(names), " ")
}

// numberPattern finds 1000 also as 1,000 and 1000.0, and .5 as 0.50.
func numberPattern(number string) string {
	whole, part, _ := strings.Cut(strings.ReplaceAll(number, ",", ""), ".")
	part = strings.TrimRight(part, "0")
	grouped := ""
	for i, digit := range whole {
		if left := len(whole) - i; i > 0 && left%3 == 0 {
			grouped += ",?"
		}
		grouped += string(digit)
	}
	const ends = `(?![0-9]|[.,][0-9])`
	switch {
	case part == "":
		return grouped + `(\.0+)?` + ends
	case whole == "" || whole == "0":
		return `0?\.` + part + `0*` + ends
	default:
		return grouped + `\.` + part + `0*` + ends
	}
}
