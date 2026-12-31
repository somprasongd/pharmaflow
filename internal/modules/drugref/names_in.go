package drugref

import (
	"cmp"
	"context"
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/somprasongd/pharmaflow/internal/modules/drugref/internal/drugrefdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Called is a drug or an ingredient of the central data that goes by a name.
type Called struct {
	Key, Name                string  // Key: the name that it goes by, as Key gives it
	Ingredient, StrengthText *string // nil: nobody knows, or not all that go by this name have the same
	IsTradeName              bool    // and not the name of an ingredient
}

// FindNames finds what the central data has whose whole name is somewhere in a key, wherever words end.
func (*Service) FindNames(ctx context.Context, r db.Reader, key string) ([]Called, error) {
	text, starts := []rune(key), map[string]bool{}
	for from := range text {
		for to := from + 3; to <= min(from+5, len(text)); to++ {
			starts[string(text[from:to])] = true
		}
	}
	rows, err := drugrefdb.New(r).FindNames(ctx, drugrefdb.FindNamesParams{Starts: slices.Collect(maps.Keys(starts)), Within: key})
	all := make([]Called, 0, len(rows))
	for _, one := range rows {
		all = append(all, Called{one.Key, one.Name, orNil(one.Ingredient), orNil(one.StrengthText), one.IsTradeName})
	}
	return all, err
}

// Cleaned is a name in the form of drugref.name_key, and that without the strength at its end.
type Cleaned = drugrefdb.CleanNamesRow

// CleanNames cleans names as those of the central data are, in the same order.
func (*Service) CleanNames(ctx context.Context, r db.Reader, names []string) ([]Cleaned, error) {
	return drugrefdb.New(r).CleanNames(ctx, names)
}

var squeezed = strings.NewReplacer(" ", "", "-", "", "‐", "", "–", "", "๐", "0", "๑", "1", "๒", "2", "๓", "3", "๔", "4", "๕", "5", "๖", "6", "๗", "7", "๘", "8", "๙", "9")

// Key is the same for clean names that differ in spaces, dashes and the form of digits. The query FindNames does the same.
func Key(clean string) string { return squeezed.Replace(clean) }

// Part is a part of a clean name that is the name of a drug. It is between the letters From and To of it.
type Part struct {
	Key, Text string
	From, To  int
}

// PartsOf gives the parts of the clean name of a product whose key is known, the longest first. Inside a longer one another is there
// by chance, and is left out. A part has whole words. Thai has no spaces between those, so there one may also begin and end between
// two letters that can stand apart. In less than three letters, or four in Thai, there is no name.
func PartsOf(clean string, isKnown func(key string) bool) (parts []Part) {
	text, key := []rune(clean), Key(clean)
	var ends []int
	at, letters := make([]int, len(text)+1), make([]int, len(text)+1) // how much of the key comes before each: bytes, and letters
	for i := range len(text) + 1 {
		if i == 0 || i == len(text) || mayEnd(text[i-1], text[i]) {
			ends = append(ends, i)
		}
		if i < len(text) {
			its := Key(string(text[i]))
			at[i+1], letters[i+1] = at[i]+len(its), letters[i]+len([]rune(its))
		}
	}
	for n, from := range ends {
		for _, to := range ends[n+1:] {
			its, n := key[at[from]:at[to]], letters[to]-letters[from]
			if n >= 3 && (n > 3 || !strings.ContainsFunc(its, isThai)) && !unicode.IsSpace(text[from]) && !unicode.IsSpace(text[to-1]) && isKnown(its) {
				parts = append(parts, Part{its, string(text[from:to]), from, to})
			}
		}
	}
	slices.SortStableFunc(parts, func(a, b Part) int { return cmp.Compare(b.To-b.From, a.To-a.From) })
	var kept []Part
	for _, part := range parts {
		if !slices.ContainsFunc(kept, func(k Part) bool { return k.From < part.To && part.From < k.To }) {
			kept = append(kept, part)
		}
	}
	return kept
}

func isThai(c rune) bool { return unicode.Is(unicode.Thai, c) }

// mayEnd: a word may end between these two, also where Thai meets other letters or a number.
func mayEnd(a, b rune) bool {
	if isThai(a) && isThai(b) {
		return !strings.ContainsRune("เแโใไ", a) && !strings.ContainsRune("ะาำๅๆฯ", b) && !unicode.Is(unicode.Mn, b)
	}
	return isThai(a) != isThai(b) || (!unicode.IsLetter(a) || !unicode.IsLetter(b)) && (!unicode.IsDigit(a) || !unicode.IsDigit(b))
}

// The words for what is also in food, cosmetics and things for the house. This is their only list: whole words, and Thai ones that are
// anywhere in a name. Sara am is in two letters, as CleanNames gives it.
var everyday = regexp.MustCompile(`\b(vitamins?|multivitamins?|minerals?|water|salts?|alcohol|ethanol|oils?|glycerin|glycerol|menthol|camphor|zinc|calcium|iron|magnesium|copper|sul(f|ph)ur|glucose|caffeine|ginseng|biotin|others)\b` +
	`|(มัลติ)?วิตามิน|แร่ธาตุ|น\x{0E4D}\x{0E49}า|เกลือ|แอลกอฮอล์|เอทานอล|กลีเซอ|เมนทอล|การบูร|ซิงก์|สังกะสี|แคลเซียม|ธาตุเหล็ก|แมกนีเซียม|ทองแดง|ก\x{0E4D}ามะถัน|กลูโคส|คาเฟอีน|โสม|ขมิ้น|ไบโอติน`)

// What goes with an everyday word and leaves it one. Without such a word these are as good as any other.
var besides = regexp.MustCompile(`\b(oxide|hydroxide|carbonate|chloride|citrate|gluconate|lactate|phosphate|sul(f|ph)ate|acetate|tablets?|capsules?|syrup)\b|เม็ด|แคปซูล|ซีรัพ|รวม`)

var word = regexp.MustCompile(`[\pL\pM]{4}`)

// With one of these in any of its names a product is never taken for an everyday thing.
var injected = regexp.MustCompile(`injection|ฉีด`)

// IsEveryday says that the text of a part of one of the clean names of a product is found in many names of what is no drug: it is
// short, or has an everyday word and no other of four letters.
func IsEveryday(text, names string) bool {
	if injected.MatchString(names) {
		return false
	} else if everyday.MatchString(text) {
		return !word.MatchString(besides.ReplaceAllString(everyday.ReplaceAllString(text, " "), " "))
	}
	n := len([]rune(text))
	return n < 5 || n < 6 && strings.ContainsFunc(text, isThai)
}
