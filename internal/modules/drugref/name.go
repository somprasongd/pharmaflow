package drugref

import (
	"cmp"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
)

// The characters a name may hold. A list of what is allowed, and not of what is forbidden: Unicode has
// many characters that look the same, that nobody sees or that stand for a whole sentence, and gets
// more of them. drug-content/README.md says the same to the people who write names. One that is
// missing needs a new pack format, so the list also has what only a few names need.
const (
	digits      = "0123456789"
	punctuation = " -(),.'/+[]{}%&±"
	greek       = "αβγδεζηθικλμπσφψωΔ"

	thaiConsonants = "กขคฆงจฉชซฌญฎฏฐฑฒณดตถทธนบปผฝพฟภมยรฤลฦวศษสหฬอฮ" // without two that are not used any more
	thaiVowels     = "ะาๅำเแโใไๆฯ"
	thaiMarks      = "\u0E31\u0E34\u0E35\u0E36\u0E37\u0E38\u0E39\u0E3A\u0E47\u0E48\u0E49\u0E4A\u0E4B\u0E4C\u0E4D"
)

// latin has every small letter with the ways to write marks on it. The capitals are allowed too.
var latin = []string{
	"aàáâãäåāăąǎ", "b", "cçćĉċč", "dďđ", "eèéêëēĕėęě", "f", "gĝğġģ", "hĥ", "iìíîïĩīĭįǐ", "jĵ", "kķ", "lĺļľł", "m",
	"nñńņňǹ", "oòóôõöøōŏőǒ", "p", "q", "rŕŗř", "sśŝşšș", "tţťț", "uùúûüũūŭůűųǔǖǘǚǜ", "v", "wŵ", "x", "yýÿŷ", "zźżž",
}

// compared has every allowed character with what stands for it when two names are compared: one
// character, or two for a double letter. So a name never becomes more than twice as long.
var compared = func() map[rune]string {
	to := map[rune]string{}
	for _, r := range digits + punctuation + greek + thaiConsonants + thaiVowels + thaiMarks {
		to[r] = string(r)
	}
	for _, letter := range latin {
		for _, r := range letter {
			to[r] = letter[:1]
		}
	}
	to['æ'], to['œ'] = "ae", "oe"
	for r, as := range to {
		if unicode.Is(unicode.Latin, r) {
			to[unicode.ToUpper(r)] = as
		}
	}
	// What looks like another letter that is allowed.
	to['α'], to['γ'], to['η'], to['ι'], to['κ'], to['μ'], to['σ'], to['ω'] = "a", "y", "n", "i", "k", "u", "o", "w"
	to['Δ'] = "δ"
	to['ๅ'] = "า"
	return to
}()

// canonical gives the same text for names that count as one. It is only for comparing: a name is
// stored and given out as it was written. Letters and digits that differ in most typefaces stay
// different, such as l, I and 1, because there are names that differ in nothing else.
func canonical(name string) string {
	var out strings.Builder
	for _, r := range strings.Join(strings.Fields(name), " ") {
		out.WriteString(compared[r])
	}
	return out.String()
}

var (
	// One syllable at a time: a consonant, maybe after a vowel that is written before it, and then
	// sara am, a ring, or one vowel and one sign above or below. In any other order it looks the
	// same, or almost, and is another text for a computer.
	syllable = regexp.MustCompile(`[เ-ไ]?[ก-ฮ]([\x{0E48}-\x{0E4B}]?ำ|\x{0E4D}|[\x{0E31}\x{0E34}-\x{0E3A}\x{0E47}]?[\x{0E48}-\x{0E4C}]?)`)
	leftOver = regexp.MustCompile(`[เ-ไำ` + thaiMarks + `]`)
	amApart  = regexp.MustCompile(`\x{0E4D}[\x{0E48}-\x{0E4B}]*[าๅ]`)
)

func isName(column, text string) error {
	err := isWritten(column, text) // first, because it says which character it is
	if err == nil {
		err = isText(column, text, maxName)
	}
	return errors.Join(err, noCode(column, text), notFromTMT(column, text))
}

// isWritten says which character is wrong and what to write.
func isWritten(column, text string) error {
	for _, r := range text {
		if compared[r] == "" {
			return fmt.Errorf("%s: ใช้อักขระ %q (U+%04X) ในชื่อไม่ได้ · %s", column, r, r, instead(r))
		}
	}
	switch {
	case strings.Contains(text, "เเ"):
		return fmt.Errorf("%s: มีสระเอติดกันสองตัว ให้พิมพ์สระแอ (แ) เป็นตัวเดียว", column)
	case amApart.MatchString(text):
		return fmt.Errorf("%s: มีนิคหิตกับสระอาแยกกัน ให้พิมพ์สระอำ (ำ) เป็นตัวเดียว หลังวรรณยุกต์", column)
	case leftOver.MatchString(syllable.ReplaceAllString(text, " ")):
		return fmt.Errorf("%s: สระหรือวรรณยุกต์ไทยผิดลำดับหรือซ้ำ ให้พิมพ์พยัญชนะ สระบนหรือล่างหนึ่งตัว แล้วจึงวรรณยุกต์หนึ่งตัว หรือวรรณยุกต์แล้วสระอำ", column)
	}
	return nil
}

// Every kind of dash and quote that a word processor or a PDF puts in a name.
var replacements = strings.Fields(`
	- ‐‑‒–—―−⁃﹘﹣－˗ ' ’‘‚‛′‵´` + "`" + `ʹʻʼʽˈ＇"“”„‟″ / ⁄∕／ . ·•‧∙⋅・ x × ค ฅ ข ฃ μ µ ss ß Δ ∆ b ƀ`)

// instead is help for a person, and does not have to know every character.
func instead(r rune) string {
	for i := 0; i < len(replacements); i += 2 {
		if strings.ContainsRune(replacements[i+1], r) {
			return "ให้พิมพ์ " + replacements[i]
		}
	}
	switch {
	case r >= '๐' && r <= '๙':
		return fmt.Sprintf("ให้พิมพ์ %d", r-'๐')
	case r >= '！' && r <= '～': // full width
		return fmt.Sprintf("ให้พิมพ์ %c", r-'！'+'!')
	case unicode.Is(unicode.Zs, r):
		return "ให้พิมพ์ช่องว่างธรรมดา"
	case unicode.Is(unicode.M, r):
		return "ให้พิมพ์ตัวอักษรกับเครื่องหมายเป็นตัวเดียว หรือไม่ใส่เครื่องหมาย"
	case unicode.Is(unicode.No, r):
		return "ให้พิมพ์เลขธรรมดา"
	case unicode.Is(unicode.Greek, r):
		return "ให้สะกดชื่ออักษรนี้เป็นคำ"
	case unicode.Is(unicode.Latin, r):
		return "ให้พิมพ์อักษรละตินที่ไม่มีเครื่องหมาย"
	case unicode.IsLetter(r):
		return "ใช้ได้เฉพาะอักษรไทย ละติน และกรีกบางตัว"
	}
	return "ดูอักขระที่ใช้ได้ใน drug-content/README.md"
}

// owned is a name as it was written, and the main number it belongs to.
type owned struct{ name, by string }

// names gives every name by its canonical form, or an error when one belongs to two ingredients.
func (p *Pack) names() (map[string]owned, error) {
	mergedInto := map[string]string{}
	for _, i := range p.Ingredients {
		mergedInto[i.ID] = i.MergedInto
	}
	all := map[string]owned{}
	take := func(name, id string) error {
		if name == "" {
			return nil
		}
		form, now := canonical(name), owned{name, cmp.Or(mergedInto[id], id)}
		if other, ok := all[form]; !ok {
			all[form] = now
		} else if other.by != now.by {
			return fmt.Errorf("ชื่อเดียวกันเป็นของทั้ง %s และ %s", other.by, now.by)
		}
		return nil
	}
	for _, i := range p.Ingredients {
		if err := errors.Join(take(i.NameEN, i.ID), take(i.NameTH, i.ID)); err != nil {
			return nil, err
		}
	}
	for _, a := range p.Aliases {
		if err := take(a.Name, a.IngredientID); err != nil {
			return nil, err
		}
	}
	return all, nil
}
