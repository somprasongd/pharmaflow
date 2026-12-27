package catalog

import (
	"math/big"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
)

// What somebody typed and what a product says are read in the same way here, so what the screen shows of a product finds it.

// strength is one of them, such as 500 mg, 250 mg per 5 ml, or only 500.
type strength struct {
	number, unit, percent string // percent: such as w/v
	per, perUnit          string
	isBroken              bool // it may be more than one number: 1,5 or 50-100
	isJoined              bool // to the next one: 500/125 mg
	start                 int  // in the text
}

// strengthUnits are those of drugref.strength_unit, and the other ways to write them.
var strengthUnits = map[string]string{
	"mg": "mg", "มก": "mg", "มิลลิกรัม": "mg", "mcg": "mcg", "ug": "mcg", "มคก": "mcg", "ไมโครกรัม": "mcg", "g": "g", "gm": "g", "ก": "g", "กรัม": "g",
	"ml": "ml", "cc": "ml", "มล": "ml", "ซีซี": "ml", "มิลลิลิตร": "ml", "l": "l", "ลิตร": "l", "iu": "iu", "ไอยู": "iu", "u": "unit", "unit": "unit", "units": "unit", "ยูนิต": "unit",
	"meq": "meq", "mmol": "mmol", "%": "%", "dose": "dose", "doses": "dose", "h": "hour", "hr": "hour", "hour": "hour", "hours": "hour", "ชม": "hour", "ชั่วโมง": "hour", "piece": "piece", "pieces": "piece",
}

// sizes are in mcg and ml. Every other unit is a sort of its own.
var sizes = map[string]struct {
	sort string
	size int64
}{"mcg": {"weight", 1}, "mg": {"weight", 1000}, "g": {"weight", 1_000_000}, "ml": {"volume", 1}, "l": {"volume", 1000}}

var (
	pieces    = regexp.MustCompile(`\.?[0-9]+(?:[.,][0-9]+)*|[a-z]+|[\x{0E00}-\x{0E7F}]+|\S`)
	thousands = regexp.MustCompile(`^[1-9][0-9]{0,2}(,[0-9]{3})+$`)
)

// plainly is without brackets, in small letters, with one sign for micro and Thai digits as the others.
func plainly(text string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case r >= '๐' && r <= '๙':
			return '0' + r - '๐'
		case r == 'µ' || r == 'μ':
			return 'u'
		case r == '–':
			return '-'
		case strings.ContainsRune("()[]", r):
			return ' '
		}
		return r
	}, strings.ReplaceAll(strings.ToLower(text), "i.u.", "iu"))
}

// numberOf writes 1,000.0 as 1000 and .5 as 0.5. Not ok: a comma that is not between thousands, so 1,5 is neither 15 nor 1.5.
func numberOf(text string) (string, bool) {
	whole, part, _ := strings.Cut(text, ".")
	if strings.Contains(whole, ",") && !thousands.MatchString(whole) || strings.ContainsAny(part, ".,") {
		return text, false
	}
	if whole = strings.TrimLeft(strings.ReplaceAll(whole, ",", ""), "0"); whole == "" {
		whole = "0"
	}
	return strings.TrimSuffix(whole+"."+strings.TrimRight(part, "0"), "."), true
}

// strengthsIn takes the strengths out of a text of plainly. words are the rest of it, and numbers every number, also in B12.
func strengthsIn(text string) (found []strength, words, numbers []string) {
	all, left, used := pieces.FindAllStringIndex(text, -1), []byte(text), 0 // pieces before used belong to a strength
	at := func(i int) string {
		if i < 0 || i >= len(all) {
			return " "
		}
		return text[all[i][0]:all[i][1]]
	}
	isNumber := func(i int) bool { return strings.ContainsAny(at(i)[len(at(i))-1:], "0123456789") }
	isWord := func(i int) bool { return at(i) == "%" || !isNumber(i) && strings.ContainsFunc(at(i), unicode.IsLetter) }
	isGlued := func(i int) bool { return i > 0 && i < len(all) && all[i-1][1] == all[i][0] }
	afterUnit := func(i int) int { // and its dot
		if at(i+1) == "." && isGlued(i+1) {
			return i + 2
		}
		return i + 1
	}
	for i := 0; i < len(all); i++ {
		if !isNumber(i) {
			continue
		}
		number, isPlain := numberOf(at(i))
		numbers = append(numbers, number)
		next := i + 1
		for at(next) == "-" && isNumber(next+1) {
			number, isPlain, next = number+"-"+at(next+1), false, next+2
		}
		s := strength{number: number, isBroken: !isPlain, unit: strengthUnits[at(next)], start: all[i][0]}
		if number == "0" || s.unit == "" && (isWord(next) && isGlued(next) || i > used && isGlued(i) && at(i - 1)[0] >= 'a' && at(i - 1)[0] <= 'z') {
			continue // nothing has a strength of 0, and 3D and B12 are names
		}
		if s.unit != "" {
			next = afterUnit(next)
		}
		if s.unit == "%" && (at(next) == "w" || at(next) == "v") && at(next+1) == "/" {
			if next += 2; at(next) == "w" || at(next) == "v" {
				s.percent, next = at(next-2)+"/"+at(next), next+1
			}
		}
		if s.unit != "" && at(next) == "/" {
			per, isPer, word := "1", true, next+1
			if isNumber(word) {
				per, isPer = numberOf(at(word))
				word++
			}
			unit, isKnown := strengthUnits[at(word)]
			// Another strength follows in 500 mg/125 mg.
			isNextOne := word > next+1 && isKnown && !slices.Contains([]string{"ml", "l", "dose", "hour", "piece"}, unit) && (unit != "g" || s.unit == "g")
			if isWord(word) && !isNextOne {
				if s.per, s.perUnit, s.isBroken = per, unit, s.isBroken || !isPer; !isKnown {
					s.perUnit = at(word)
				}
				next = afterUnit(word)
			}
		}
		s.isJoined = (at(next) == "/" || at(next) == "+") && isNumber(next+1)
		copy(left[all[i][0]:all[next-1][1]], strings.Repeat(" ", len(text)))
		found, used, i = append(found, s), next, next-1
	}
	for i := len(found) - 2; i >= 0; i-- {
		if s, after := &found[i], found[i+1]; s.isJoined && s.unit == "" {
			s.unit, s.percent, s.per, s.perUnit = after.unit, after.percent, after.per, after.perUnit
		}
	}
	for word := range strings.FieldsSeq(string(left)) {
		if word = strings.Trim(word, ",;+/"); strings.ContainsFunc(word, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) && !slices.Contains(words, word) {
			words = append(words, word)
		}
	}
	return found, words, numbers
}

// verdict is what a strength of a product is to one that was typed. When a product has several, the last of these counts.
type verdict int

const (
	unclear verdict = iota // nobody can compare them
	different
	alike // the same in other words, such as 0.5 g and 500 mg, or one of them says less
	same
)

func (s strength) is(p strength) verdict {
	isNumber := s.number == p.number
	isPer := s.perUnit == "" || s.per == p.per && s.perUnit == p.perUnit
	switch {
	case s.unit == "" && (isNumber || s.number == p.per), s.perUnit == "" && s.unit == p.perUnit && s.number == p.per,
		isNumber && s.unit == p.unit && isPer && (s.percent == "" || p.percent == "" || s.percent == p.percent):
		return same
	case isNumber && p.unit == "":
		return alike
	case s.isBroken || p.isBroken || p.unit == "" && s.unit != "":
		return unclear
	case s.unit == "":
		return different
	}
	sort, size := sizeOf(s.number, s.unit)
	pSort, wanted := sizeOf(p.number, p.unit)
	perSort, per := sizeOf(s.per, s.perUnit)
	pPerSort, pPer := sizeOf(p.per, p.perUnit)
	switch {
	case sort == pSort && perSort == pPerSort:
		size.Quo(size, per)
		wanted.Quo(wanted, pPer)
	case sort == pSort: // one of them does not say per what
	case sort == "%" && pSort == "weight" && pPerSort != "":
		wanted.Quo(wanted, pPer)
		size.Mul(size, percentOf(pPerSort))
	case pSort == "%" && sort == "weight" && perSort != "":
		size.Quo(size, per)
		wanted.Mul(wanted, percentOf(perSort))
	case sort == "%" && pSort == "weight", pSort == "%" && sort == "weight":
		return different
	case sort == "weight" && pSort == "volume", sort == "volume" && pSort == "weight":
		return different
	default:
		return unclear
	}
	if size.Cmp(wanted) == 0 {
		return alike
	}
	return different
}

func sizeOf(number, unit string) (sort string, size *big.Rat) {
	size, ok := new(big.Rat).SetString(number)
	if !ok || size.Sign() == 0 {
		size = big.NewRat(1, 1)
	}
	if s, ok := sizes[unit]; ok {
		return s.sort, size.Mul(size, big.NewRat(s.size, 1))
	}
	return unit, size
}

// percentOf is 1 % in mcg per ml, which is taken as a gram, or per mcg.
func percentOf(sort string) *big.Rat {
	if sort == "volume" {
		return big.NewRat(10_000, 1)
	}
	return big.NewRat(1, 100)
}

// compare says whether a product has all strengths that were typed, or whether nobody can tell. words were typed too.
func compare(typed []strength, words []string, p catalogdb.FindByStrengthRow) (isSame, isMaybe bool) {
	text, names := "", plainly(p.Names)
	if p.StrengthText != nil {
		text = plainly(*p.StrengthText)
	}
	strengths, _, inText := strengthsIn(text)
	for i, word := range words {
		if !slices.Contains(p.Found, int64(i+1)) && !strings.Contains(names, word) && !isIn(word, text, inText) {
			return false, false
		}
	}
	named, _, numbers := strengthsIn(names)
	isDrug := p.Kind == nil || *p.Kind == "drug" || *p.Kind == "herbal"
	isSame = true
	for _, one := range typed {
		best := unclear
		for _, s := range strengths {
			best = max(best, one.is(s))
		}
		if one.unit == "" && slices.Contains(numbers, one.number) || slices.ContainsFunc(named, func(s strength) bool { return one.is(s) == same }) {
			best = same
		}
		// Without a name everything would be shown. A number alone may be a part of the name, so then only what may be a drug is.
		if best == different || best != same && len(words) == 0 || best == unclear && one.unit == "" && !isDrug {
			return false, false
		}
		isSame = isSame && best == same
	}
	return isSame, !isSame
}

// isIn says whether every part of a word is in the strength of a product: numbers as they are, and others from their beginning.
func isIn(word, text string, numbers []string) bool {
	parts := pieces.FindAllString(text, -1)
	for _, one := range pieces.FindAllString(word, -1) {
		if number, _ := numberOf(one); slices.Contains(numbers, number) || !strings.ContainsFunc(one, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) {
			continue
		}
		if !slices.ContainsFunc(parts, func(part string) bool {
			return strings.HasPrefix(part, one) && one[0] > '9' || one[0] >= 0x80 && strings.Contains(part, one)
		}) {
			return false
		}
	}
	return true
}
