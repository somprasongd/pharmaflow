package drugref

import (
	"fmt"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// These checks look at every letter of a pack, and a small file can hold a lot of text. So they
// search for plain words, one step per letter: patterns here took ten times as long.

var address = regexp.MustCompile(`https?://\S+`)

// noCode finds a code that was pasted by mistake: TMT codes and barcodes are longer than a year. It
// does not find one that is hidden on purpose. What may be long is taken out first, in the text as it
// was written, because it may be written in one way only.
func noCode(column, text string) error {
	if !hasCode(fold(text)) {
		return nil
	}
	instead := "หลายเลขให้เว้นวรรคหลังจุลภาค จำนวนให้เขียนแบบ 20,000 หรือ 1 ล้าน 234,567 บทความให้เขียนแบบ PMID 123 หรือใส่ที่อยู่เว็บในช่อง source"
	if strings.HasPrefix(column, "name") {
		instead = "ถ้าเลขเป็นส่วนของชื่อจริง ยังเขียนไม่ได้ ให้แจ้งก่อนแจกรุ่นแรก"
	}
	return fmt.Errorf("%s: มีเลขยาวที่เหมือนรหัส TMT หรือบาร์โค้ด (ADR 0019) · %s", column, instead)
}

// Names that the project knows only from TMT stay out until its owner answers (ADR 0025).
func notFromTMT(column, text string) error {
	if isFromTMT(fold(text)) {
		return fmt.Errorf("%s: อ้าง TMT ซึ่งยังแจกไม่ได้ (ADR 0025)", column)
	}
	return nil
}

// fold gives one form to what looks the same, for searching only: small letters, usual width, one
// kind of space and of dash, and the digits 0 to 9.
func fold(text string) string {
	return strings.Map(func(r rune) rune {
		if r >= '！' && r <= '～' { // full width
			r += '!' - '！'
		}
		switch {
		case r >= 'A' && r <= 'Z':
			return r + 'a' - 'A'
		case r <= unicode.MaxASCII:
			return r
		case r >= '๐' && r <= '๙':
			return r - '๐' + '0'
		case unicode.Is(unicode.Nd, r):
			return '1' // enough to count them, though not to see a quantity
		case unicode.Is(unicode.Zs, r):
			return ' '
		case unicode.Is(unicode.Dash, r):
			return '-'
		}
		return r
	}, text)
}

func isDigit(c byte) bool { return c >= '0' && c <= '9' }

// hasCode finds five digits in a row, and a number of seven digits or more with commas before every
// three, which is what a spreadsheet makes of a code. One that ends in 000 is a quantity. Numbers with
// spaces, dashes, dots or slashes between them are most often pages, dates or doses, and are let through.
func hasCode(folded string) bool {
	for i := 0; i < len(folded); i++ {
		if !isDigit(folded[i]) {
			continue
		}
		digits, byThree := 0, true
		for {
			start := i
			for i < len(folded) && isDigit(folded[i]) {
				i++
			}
			n := i - start
			if n >= 5 {
				return true
			}
			byThree = byThree && (n == 3 || digits == 0 && n < 3)
			digits += n
			if i+1 >= len(folded) || folded[i] != ',' || !isDigit(folded[i+1]) {
				break
			}
			i++
		}
		if byThree && digits >= 7 && folded[i-3:i] != "000" {
			return true
		}
	}
	return false
}

// withoutReferences takes out the long numbers that are not codes: the project's own, and the number
// of an article in PubMed, written in one way only. Everything else that is long needs the address of the article.
func withoutReferences(text string) string {
	var out strings.Builder
	kept := 0 // up to here text is in out
	for i := 0; i+4 < len(text); i++ {
		word := text[i : i+4]
		if word != "ING-" && word != "ALI-" && word != "PMID" {
			continue
		}
		start := i + 4
		if word == "PMID" {
			if text[start] != ' ' {
				continue
			}
			start++
		}
		end := start
		for end < len(text) && isDigit(text[end]) {
			end++
		}
		n := end - start
		if word == "PMID" && (n < 1 || n > 8 || text[start] == '0') || word != "PMID" && n != 5 {
			continue
		}
		before, _ := utf8.DecodeLastRuneInString(text[:i])
		after, _ := utf8.DecodeRuneInString(text[end:])
		if i > 0 && goesOn(before) || end < len(text) && goesOn(after) {
			continue
		}
		out.WriteString(text[kept:i])
		out.WriteByte('#') // what is on both sides stays apart
		kept = end
		i = end - 1
	}
	if kept == 0 {
		return text
	}
	out.WriteString(text[kept:])
	return out.String()
}

// goesOn says that a word or number does not end next to r.
func goesOn(r rune) bool {
	return r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || unicode.IsDigit(r)
}

// fromTMT are names of TMT and of who makes it. Thai has no spaces between words, so they may be
// part of a longer one.
var fromTMT = []string{
	"thai medicine terminology", "thai medicines terminology", "thai health information standards",
	"สมสท", "รหัสยามาตรฐานไทย", "รหัสยามาตรฐานของไทย", "รหัสมาตรฐานยาไทย", "รหัสมาตรฐานยาของไทย", "มาตรฐานระบบข้อมูลสุขภาพ",
}

func isFromTMT(folded string) bool {
	if strings.Contains(folded, "thai ") {
		folded = strings.Join(strings.Fields(folded), " ")
	}
	for _, name := range fromTMT {
		if strings.Contains(folded, name) {
			return true
		}
	}
	letter := func(c byte) bool { return c >= 'a' && c <= 'z' }
	for i := range len(folded) {
		rest := folded[i:]
		// Only a Latin letter before it makes TMT part of another word. Letters after it do not: files
		// and columns of TMT have such names. Written with something in between, both do.
		if rest[0] == 't' && (i == 0 || !letter(folded[i-1])) {
			if strings.HasPrefix(rest, "tmt") {
				return true
			}
			if end := spelled(rest, "tmt", " .-"); end > 0 && (end == len(rest) || !letter(rest[end])) {
				return true
			}
			if strings.HasPrefix(rest, "this.or.th") && (i == 0 || !isDigit(folded[i-1]) && folded[i-1] != '-') {
				return true
			}
		}
		if strings.HasPrefix(rest, "ส") {
			if end := spelled(rest, "สมสท", " ."); end > 0 {
				if after, _ := utf8.DecodeRuneInString(rest[end:]); end == len(rest) || after < 'ก' || after > '\u0E4E' {
					return true
				}
			}
		}
	}
	return false
}

// spelled gives where a word ends that text begins with, with at most two signs between its letters,
// and 0 when text begins otherwise.
func spelled(text, word, signs string) int {
	at := 0
	for n, letter := range word {
		for skipped := 0; n > 0 && skipped < 2 && at < len(text) && strings.IndexByte(signs, text[at]) >= 0; skipped++ {
			at++
		}
		if !strings.HasPrefix(text[at:], string(letter)) {
			return 0
		}
		at += utf8.RuneLen(letter)
	}
	return at
}
