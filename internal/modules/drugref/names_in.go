package drugref

import (
	"cmp"
	"context"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/somprasongd/pharmaflow/internal/modules/drugref/internal/drugrefdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Called is a drug or an ingredient of the central data that goes by a name.
type Called struct {
	Text, Name               string  // Text: as it was looked for
	Ingredient, StrengthText *string // nil: nobody knows, or not all that go by this name have the same
	IsTradeName              bool    // and not the name of an ingredient
}

// FindNames finds which of texts, those of PartsOf, are the whole name of a drug or an ingredient, as IsDrug does.
func (*Service) FindNames(ctx context.Context, r db.Reader, texts []string) ([]Called, error) {
	rows, err := drugrefdb.New(r).FindNames(ctx, texts)
	all := make([]Called, 0, len(rows))
	for _, one := range rows {
		all = append(all, Called{one.Text, one.Name, orNil(one.Ingredient), orNil(one.StrengthText), one.IsTradeName})
	}
	return all, err
}

// Part is a part of a name that may be the name of a drug. It is between the letters From and To of it.
type Part struct {
	Text     string
	From, To int
}

const longestPart = 60 // in letters

var (
	dashes = regexp.MustCompile(`\s*[-‐‑–]\s*`)
	digits = strings.NewReplacer("๐", "0", "๑", "1", "๒", "2", "๓", "3", "๔", "4", "๕", "5", "๖", "6", "๗", "7", "๘", "8", "๙", "9")
)

// PartsOf gives the parts of the name of a product, the longest first, each in the ways that people write it. A part has
// whole words. Thai has no spaces between those, so there one may also begin and end between two letters that can stand
// apart. In less than three letters, or four in Thai, there is no name.
func PartsOf(name string) (parts []Part) {
	text := []rune(digits.Replace(dashes.ReplaceAllString(strings.ToLower(name), "-")))
	var ends []int
	for i := range len(text) + 1 {
		if i == 0 || i == len(text) || mayEnd(text[i-1], text[i]) {
			ends = append(ends, i)
		}
	}
	for n, from := range ends {
		for _, to := range ends[n+1:] {
			part := string(text[from:to])
			if to-from > longestPart {
				break
			} else if to-from < 3 || to-from < 4 && isThai(text[from]) || strings.Trim(part, " -") != part || !strings.ContainsFunc(part, unicode.IsLetter) {
				continue
			}
			ways := []string{part, strings.ReplaceAll(part, " ", "-"), strings.ReplaceAll(part, " ", "")}
			for _, dash := range []string{"", " ", " - "} {
				ways = append(ways, strings.ReplaceAll(part, "-", dash))
			}
			slices.Sort(ways)
			for _, way := range slices.Compact(ways) {
				parts = append(parts, Part{way, from, to})
			}
		}
	}
	slices.SortStableFunc(parts, func(a, b Part) int { return cmp.Compare(b.To-b.From, a.To-a.From) })
	return parts
}

func isThai(c rune) bool { return unicode.Is(unicode.Thai, c) }

// mayEnd: a word may end between these two, also where Thai meets other letters or a number.
func mayEnd(a, b rune) bool {
	if isThai(a) && isThai(b) {
		return !strings.ContainsRune("เแโใไ", a) && !strings.ContainsRune("ะาำๅๆฯ", b) && !unicode.Is(unicode.Mn, b)
	}
	return isThai(a) != isThai(b) || unicode.IsLetter(a) != unicode.IsLetter(b)
}

// The words for what is also in food, cosmetics and things for the house. This is their only list: whole words, and Thai ones that are
// anywhere in a name.
var everyday = regexp.MustCompile(`\b(vitamins?|multivitamins?|minerals?|water|salts?|alcohol|ethanol|oils?|glycerin|glycerol|menthol|camphor|zinc|calcium|iron|magnesium|copper|sul(f|ph)ur|glucose|caffeine|ginseng|biotin|others)\b` +
	`|วิตามิน|แร่ธาตุ|น้ำ|เกลือ|แอลกอฮอล์|เอทานอล|กลีเซอ|เมนทอล|การบูร|ซิงก์|สังกะสี|แคลเซียม|ธาตุเหล็ก|แมกนีเซียม|ทองแดง|กำมะถัน|กลูโคส|คาเฟอีน|โสม|ขมิ้น|ไบโอติน`)

// IsEveryday says that a part is found in many names of what is no drug: it is short, or has an everyday word.
func IsEveryday(part string) bool {
	n := len([]rune(part))
	return n < 5 || n < 6 && strings.ContainsFunc(part, isThai) || everyday.MatchString(part)
}
