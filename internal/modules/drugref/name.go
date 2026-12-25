package drugref

import (
	"cmp"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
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
	out.Grow(len(name)) // enough: what is compared never takes more bytes
	space := false
	for _, r := range name {
		if r == ' ' {
			space = out.Len() > 0
			continue
		}
		if space {
			out.WriteByte(' ')
			space = false
		}
		out.WriteString(compared[r])
	}
	return out.String()
}

var amApart = regexp.MustCompile(`\x{0E4D}[\x{0E48}-\x{0E4B}]*[าๅ]`)

// inOrder reads one Thai syllable at a time: a consonant, maybe after a vowel that is written before
// it, and then sara am, a ring, or one vowel and one sign above or below. In any other order it looks
// the same, or almost, and is another text for a computer.
func inOrder(text string) bool {
	between := func(r, from, to rune) bool { return r >= from && r <= to }
	var now rune
	next := func() { // 0 at the end
		_, size := utf8.DecodeRuneInString(text)
		text = text[size:]
		now, _ = utf8.DecodeRuneInString(text)
		if text == "" {
			now = 0
		}
	}
	now, _ = utf8.DecodeRuneInString(text)
	for text != "" {
		before := between(now, 'เ', 'ไ')
		if before {
			next()
		}
		if !between(now, 'ก', 'ฮ') {
			if before || now == 'ำ' || strings.ContainsRune(thaiMarks, now) {
				return false
			}
			next()
			continue
		}
		next()
		switch vowel := now == '\u0E31' || between(now, '\u0E34', '\u0E3A') || now == '\u0E47'; {
		case now == '\u0E4D', now == 'ำ':
			next()
		case vowel:
			next()
			if between(now, '\u0E48', '\u0E4C') {
				next()
			}
		case between(now, '\u0E48', '\u0E4C'):
			tone := now != '\u0E4C'
			next()
			if tone && now == 'ำ' {
				next()
			}
		}
	}
	return true
}

func isName(column, text string) error {
	err := isWritten(column, text) // first, because it says which character it is
	if err == nil {
		err = isText(column, text, maxName)
	}
	return errors.Join(err, noCode(column, text), notFromTMT(column, text))
}

// isWritten says which character is wrong and what to do about it.
func isWritten(column, text string) error {
	for _, r := range text {
		if compared[r] == "" {
			return fmt.Errorf("%s: ใช้อักขระ %q (U+%04X) ในชื่อไม่ได้ · %s", column, r, r, instead(r))
		}
	}
	switch {
	case text != "" && !strings.ContainsFunc(text, saysSomething):
		return fmt.Errorf("%s: ต้องมีพยัญชนะไทย อักษรละตินหรือกรีก หรือเลขที่ไม่ใช่ 0 อย่างน้อยหนึ่งตัว · %s", column, leaveEmpty)
	case isPlaceholder(text):
		return fmt.Errorf("%s: เป็นคำที่แปลว่าไม่ทราบหรือไม่มีข้อมูล ไม่ใช่ชื่อ · %s", column, leaveEmpty)
	case strings.Contains(text, "เเ"):
		return fmt.Errorf("%s: มีสระเอติดกันสองตัว ให้พิมพ์สระแอ (แ) เป็นตัวเดียว", column)
	case strings.Contains(text, "\u0E4D") && amApart.MatchString(text):
		return fmt.Errorf("%s: มีนิคหิตกับสระอาแยกกัน ให้พิมพ์สระอำ (ำ) เป็นตัวเดียว หลังวรรณยุกต์", column)
	case !inOrder(text):
		return fmt.Errorf("%s: สระหรือวรรณยุกต์ไทยผิดลำดับหรือซ้ำ ให้พิมพ์พยัญชนะ สระบนหรือล่างหนึ่งตัว แล้วจึงวรรณยุกต์หนึ่งตัว หรือวรรณยุกต์แล้วสระอำ", column)
	}
	return nil
}

const leaveEmpty = "ถ้าไม่ทราบชื่อให้เว้นว่าง ถ้าเป็นชื่อเรียกอื่นไม่ต้องใส่แถวนั้น"

// inItsColumn finds names in each other's column, which cannot be put right once they were given out.
func inItsColumn(en, th string) error {
	thai := func(r rune) bool { return unicode.Is(unicode.Thai, r) }
	switch {
	case strings.ContainsFunc(en, thai):
		return errors.New("name_en: มีอักษรไทย ชื่อไทยให้ใส่ใน name_th")
	case th != "" && !strings.ContainsFunc(th, thai):
		return errors.New("name_th: ไม่มีอักษรไทย ชื่ออังกฤษให้ใส่ใน name_en ถ้าไม่ทราบชื่อไทยให้เว้นว่าง")
	}
	return nil
}

// saysSomething is false for what says nothing without anything else: signs, zero, and Thai vowels
// and marks.
func saysSomething(r rune) bool {
	return unicode.IsLetter(r) && !strings.ContainsRune(thaiVowels, r) || unicode.IsDigit(r) && !strings.ContainsRune("0๐０", r)
}

// saysNothing is for a source or a reason, which must be there.
func saysNothing(text string) bool {
	return !strings.ContainsFunc(text, saysSomething) || isPlaceholder(text)
}

// placeholders are words for something unknown, without spaces. Only those that cannot be a name: NA is
// not here, because it compares the same as Na. A person who reviews still has to look.
var placeholders = map[string]bool{
	"n/a": true, "n.a": true, "none": true, "null": true, "unknown": true, "notknown": true, "notavailable": true,
	"ไม่ทราบ": true, "ไม่ทราบชื่อ": true, "ไม่รู้": true, "ไม่รู้ชื่อ": true, "ไม่มี": true, "ไม่มีชื่อ": true, "ไม่มีข้อมูล": true, "ไม่ระบุ": true, "ไม่ระบุชื่อ": true,
}

func isPlaceholder(text string) bool {
	if len(text) > 100 { // longer than any of them, also with spaces and signs: saves memory on large files
		return false
	}
	word := strings.TrimFunc(fold(text), func(r rune) bool { return !unicode.In(r, unicode.L, unicode.M, unicode.N) })
	return placeholders[strings.ReplaceAll(word, " ", "")]
}

// Said when a sign can mean more than one thing, or cannot be written. The program does not know
// which substance is meant, and a name that was given out cannot be changed.
const seeSource = "ห้ามละหรือแทนด้วยเครื่องหมายอื่นเอง เพราะอาจกลายเป็นสารอื่น ให้ดูต้นฉบับ"

// Another way to type the same is only told where it does not change which substance is meant.
var replacements = []struct{ signs, advice string }{
	{"‐‑‒–—―−⁃﹘﹣－˗", "ให้พิมพ์ -"},
	{"’‘‛′ʹʻʼʽˈ＇", "ให้พิมพ์ '"},
	{"´`", "ถ้าเป็นไพรม์หรืออะพอสทรอฟีให้พิมพ์ ' ถ้าเป็นเครื่องหมายกำกับเสียงให้พิมพ์รวมกับตัวอักษรเป็นตัวเดียว · ให้ดูต้นฉบับ"},
	{"″ʺ", "ให้พิมพ์ '' (อะพอสทรอฟีสองตัว)"},
	{"‴", "ให้พิมพ์ ''' (อะพอสทรอฟีสามตัว)"},
	{"\"“”„‟", "ให้พิมพ์ '' (อะพอสทรอฟีสองตัว) ถ้าบอกตำแหน่งในชื่อเคมี ถ้าเป็นเครื่องหมายคำพูดไม่ต้องใส่ · ให้ดูต้นฉบับ"},
	{"⁄∕", "ให้พิมพ์ /"},
	{"·•‧∙⋅・", "ถ้าคั่นส่วนของเกลือหรือน้ำผลึกให้พิมพ์ . ถ้ามีความหมายอื่น" + seeSource},
	{"×", "ให้พิมพ์ x ตัวเล็ก เว้นวรรคหน้าและหลัง"},
	{"ฅ", "ให้พิมพ์ ค"},
	{"ฃ", "ให้พิมพ์ ข"},
	{"µ", "ให้พิมพ์ μ (อักษรกรีก)"},
	{"∆", "ให้พิมพ์ Δ (อักษรกรีก)"},
	{"ϵ", "ให้พิมพ์ ε (อักษรกรีก)"}, // other forms of a letter that is allowed
	{"ϑ", "ให้พิมพ์ θ (อักษรกรีก)"},
	{"ϕ", "ให้พิมพ์ φ (อักษรกรีก)"},
	{"ϐ", "ให้พิมพ์ β (อักษรกรีก)"},
	{"ϖ", "ให้พิมพ์ π (อักษรกรีก)"},
	{"ϰ", "ให้พิมพ์ κ (อักษรกรีก)"},
	{"ς", "ให้พิมพ์ σ (อักษรกรีก)"},
	{"ßẞ", "ถ้าหมายถึงเบตาให้พิมพ์ β ถ้าเป็นอักษรเยอรมันให้พิมพ์ ss · ให้ดูต้นฉบับ"},
	{"ᴅ", "ให้พิมพ์ D ตัวใหญ่"}, // small capitals: D- and d- say different things about a molecule
	{"ʟ", "ให้พิมพ์ L ตัวใหญ่"},
	// Word makes these of (R) and (C), which can be part of a chemical name: without it, that is another substance.
	{"®", "อาจเป็น (R) หรือ (r) ที่ Word เปลี่ยนให้ ถ้าใช่ให้พิมพ์กลับ ถ้าเป็นเครื่องหมายการค้าจึงไม่ต้องใส่ · ให้ดูต้นฉบับ"},
	{"©", "อาจเป็น (C) หรือ (c) ที่ Word เปลี่ยนให้ ถ้าใช่ให้พิมพ์กลับ ถ้าเป็นเครื่องหมายลิขสิทธิ์จึงไม่ต้องใส่ · ให้ดูต้นฉบับ"},
	{"™℠", "ไม่ต้องใส่"},
}

// instead is help for a person, and does not have to know every character.
func instead(r rune) string {
	for _, row := range replacements {
		if strings.ContainsRune(row.signs, r) {
			return row.advice
		}
	}
	switch {
	case r >= '๐' && r <= '๙':
		return fmt.Sprintf("ให้พิมพ์ %d", r-'๐')
	case r >= '！' && r <= '～': // full width
		usual := r - '！' + '!'
		if compared[usual] == "" {
			return instead(usual)
		}
		return fmt.Sprintf("ให้พิมพ์ %c", usual)
	case isHidden(r):
		return "มองไม่เห็นหรือแสดงไม่ได้ ให้ลบ แล้วพิมพ์ส่วนนี้ใหม่ตามต้นฉบับ"
	case unicode.Is(unicode.Zs, r):
		return "ให้พิมพ์ช่องว่างธรรมดา"
	case unicode.Is(unicode.M, r):
		return "ถ้าเป็นเครื่องหมายกำกับเสียง ให้พิมพ์ตัวอักษรกับเครื่องหมายเป็นตัวเดียว หรือพิมพ์แค่ตัวอักษร ถ้ามีความหมายอื่น" + seeSource
	case unicode.Is(unicode.No, r):
		return "ให้พิมพ์เลขธรรมดาโดยความหมายไม่เปลี่ยน ระวังเลขยกกำลังและเศษส่วน ให้ดูต้นฉบับ"
	case unicode.Is(unicode.Greek, r):
		return "ถ้าเป็นอักษรกรีกให้สะกดชื่ออักษรเป็นคำ ถ้าเป็นอักษรละตินที่หน้าตาเหมือนกันให้พิมพ์อักษรละติน · ให้ดูต้นฉบับ"
	case unicode.Is(unicode.Latin, r):
		return "ถ้าเป็นตัวอักษรที่มีเครื่องหมายกำกับเสียงให้พิมพ์ตัวธรรมดา ถ้าเป็นตัวพิเศษให้ดูต้นฉบับว่าหมายถึงตัวใด"
	case unicode.IsLetter(r):
		return "ใช้ได้เฉพาะอักษรไทย ละติน และกรีกบางตัว ให้ดูต้นฉบับว่าหมายถึงตัวใด"
	}
	return seeSource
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
