package drugref

import (
	"bytes"
	"cmp"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// Format is the newest format this program reads and the one it writes. A new column or a new
// file needs a new number, and a program that knows it, before a pack may use it (ADR 0024).
const Format = 1

// Limits against files made to do harm. The whole content of the project is far below them.
const (
	MaxPackSize = 8 << 20  // of the zip; whoever receives a file stops reading here
	maxExpanded = 32 << 20 // of all files in it together
	maxAbout    = 16 << 10 // of manifest.json and latest.json
	maxRows     = 100_000  // of one file: there are no more numbers
	maxLine     = 32 << 10 // bytes; the longest row that is allowed takes less than half of it
	maxName     = 300      // letters in a cell
	maxText     = 2000

	// A limit on the number itself, not on how far it may jump: a shop that was away for years
	// must still be able to take the newest pack. The builder stops here too, so no genuine pack
	// is ever above it. With a pack every week it lasts 190 years.
	maxVersion = 9_999
)

// Pack is the whole content of one version. Label texts, warnings, interactions and drug classes
// are not in it yet: the documents do not say which columns they have.
type Pack struct {
	Release
	Ingredients []Ingredient
	Aliases     []Alias
	Changes     []Change
}

// Release is what latest.json says about a pack.
type Release struct {
	Version int    `json:"version"`
	Format  int    `json:"format"`
	File    string `json:"file"`
	SHA256  string `json:"sha256"`
}

// Ingredient is one number of the project's register (ADR 0025). An empty name means unknown.
// MergedInto is the main number when this one turned out to be a duplicate.
type Ingredient struct{ ID, NameEN, NameTH, MergedInto, Source string }

// Alias is another name of an ingredient.
type Alias struct{ ID, IngredientID, Name, Source string }

// Change is one line of the list of changes. Lines stay in every later version, so a shop that
// skips versions still learns what was withdrawn or urgent in between.
type Change struct {
	Version  int
	ID, Kind string
	Reason   string
}

// The kinds of Change. One number can have both, in the same version or not: what a shop does with
// something that is withdrawn and urgent is not decided here.
const (
	Withdrawn = "withdrawn"
	Urgent    = "urgent"
)

const (
	ingredientsFile = "ingredients.csv"
	aliasesFile     = "aliases.csv"
	changesFile     = "changes.csv"
)

// columns of every file in a pack, in order.
var columns = map[string][]string{
	ingredientsFile: {"id", "name_en", "name_th", "merged_into", "source"},
	aliasesFile:     {"id", "ingredient_id", "name", "source"},
	changesFile:     {"version", "id", "change", "reason"},
}

var (
	ingredientID = regexp.MustCompile(`^ING-\d{5}$`)
	aliasID      = regexp.MustCompile(`^ALI-\d{5}$`)
	anyID        = regexp.MustCompile(`^(ING|ALI)-\d{5}$`)
	number       = regexp.MustCompile(`^[1-9]\d{0,3}$`) // up to maxVersion
)

func isVersion(v int) bool { return v >= 1 && v <= maxVersion }

// parse reads the CSV files of a pack or of drug-content/ and checks every row by itself.
func parse(files map[string][]byte) (*Pack, error) {
	p := &Pack{}
	err := errors.Join( // in this order, so that the same mistake is always reported the same way
		rows(files, ingredientsFile, func(c []string) error {
			p.Ingredients = append(p.Ingredients, Ingredient{c[0], c[1], c[2], c[3], c[4]})
			err := errors.Join(isID(ingredientID, "id", c[0]), isName("name_en", c[1]), isName("name_th", c[2]), isSource(c[4]))
			if c[3] != "" {
				err = errors.Join(err, isID(ingredientID, "merged_into", c[3]))
			}
			return err
		}),
		rows(files, aliasesFile, func(c []string) error {
			p.Aliases = append(p.Aliases, Alias{c[0], c[1], c[2], c[3]})
			err := errors.Join(isID(aliasID, "id", c[0]), isID(ingredientID, "ingredient_id", c[1]), isName("name", c[2]), isSource(c[3]))
			if c[2] == "" {
				err = errors.Join(err, errors.New("name: ว่างไม่ได้"))
			}
			return err
		}),
		rows(files, changesFile, func(c []string) error {
			if !number.MatchString(c[0]) {
				return errors.New("version: ต้องเป็นเลขรุ่น")
			}
			version, err := strconv.Atoi(c[0])
			if err != nil {
				return errors.New("version: ต้องเป็นเลขรุ่น")
			}
			p.Changes = append(p.Changes, Change{version, c[1], c[2], c[3]})
			if c[2] != Withdrawn && c[2] != Urgent {
				return fmt.Errorf("change: ต้องเป็น %s หรือ %s", Withdrawn, Urgent)
			}
			if c[3] == "" {
				return errors.New("reason: ต้องบอกเหตุผล")
			}
			return errors.Join(isID(anyID, "id", c[1]), isText("reason", c[3], maxText), noCode("reason", withoutReferences(c[3])))
		}),
	)
	if err != nil {
		return nil, err
	}
	return p, nil
}

// rows gives every row below the header to row, and stops at the first that is wrong.
func rows(files map[string][]byte, name string, row func([]string) error) error {
	data, ok := files[name]
	switch {
	case !ok:
		return fmt.Errorf("ไม่มีไฟล์ %s", name)
	case bytes.HasPrefix(data, []byte("\ufeff")):
		return fmt.Errorf("%s: ขึ้นต้นด้วย BOM ให้บันทึกเป็น UTF-8 แบบไม่มี BOM", name)
	case !utf8.Valid(data):
		return fmt.Errorf("%s: ไม่ใช่ UTF-8", name)
	}
	if err := linesAreRows(data); err != nil {
		return fmt.Errorf("%s %w", name, err)
	}
	r := csv.NewReader(bytes.NewReader(data))
	r.FieldsPerRecord = len(columns[name])
	header, err := r.Read()
	if err != nil || !slices.Equal(header, columns[name]) {
		return fmt.Errorf("%s: หัวตารางต้องเป็น %s", name, strings.Join(columns[name], ","))
	}
	for n := 1; ; n++ {
		cells, err := r.Read()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		if n > maxRows {
			return fmt.Errorf("%s: เกิน %d แถว", name, maxRows)
		}
		if err := row(cells); err != nil {
			line, _ := r.FieldPos(0)
			return fmt.Errorf("%s บรรทัด %d: %w", name, line, err)
		}
	}
}

// linesAreRows comes before the CSV reader, which makes all cells of a row before anybody can count
// them: a line of commas would take a hundred times its size in memory. An odd number of quotes means
// a cell that goes on in the next line, and then the length of a line would limit nothing.
func linesAreRows(data []byte) error {
	n := 0
	for line := range bytes.Lines(data) {
		n++
		if len(line) > maxLine {
			return fmt.Errorf("บรรทัด %d: ยาวผิดปกติ", n)
		}
		if bytes.Count(line, []byte(`"`))%2 != 0 {
			return fmt.Errorf("บรรทัด %d: ขึ้นบรรทัดใหม่ในช่อง หรือเครื่องหมายคำพูดไม่ครบคู่", n)
		}
	}
	return nil
}

func isID(pattern *regexp.Regexp, column, id string) error {
	if !pattern.MatchString(id) || strings.HasSuffix(id, "-00000") {
		return fmt.Errorf("%s: รูปแบบเลขไม่ถูก", column)
	}
	return nil
}

func isName(column, text string) error {
	return errors.Join(isText(column, text, maxName), noCode(column, text), notFromTMT(column, text))
}

// A source is where the project's own reading comes from.
func isSource(text string) error {
	if text == "" {
		return errors.New("source: ต้องบอกที่มา")
	}
	// Addresses of articles hold long numbers.
	return errors.Join(isText("source", text, maxText), noCode("source", withoutReferences(address.ReplaceAllString(text, " "))), notFromTMT("source", text))
}

func isText(column, text string, limit int) error {
	switch {
	case utf8.RuneCountInString(text) > limit:
		return fmt.Errorf("%s: ยาวเกิน %d ตัวอักษร", column, limit)
	case strings.ContainsFunc(text, isHidden):
		return fmt.Errorf("%s: มีอักขระที่มองไม่เห็นหรือขึ้นบรรทัดใหม่", column)
	case strings.HasPrefix(text, "=") || strings.HasPrefix(text, "@"):
		// Not + and -, which stand for the form of a molecule in chemistry.
		return fmt.Errorf("%s: ขึ้นต้นด้วย = หรือ @ ซึ่งโปรแกรมตารางอ่านเป็นสูตร", column)
	case strings.TrimSpace(text) != text:
		return fmt.Errorf("%s: มีช่องว่างหน้าหรือท้าย", column)
	}
	return nil
}

// isHidden finds what takes no room or looks like a space, and what ends a line.
func isHidden(r rune) bool {
	return unicode.In(r, unicode.C, unicode.Zl, unicode.Zp, unicode.Other_Default_Ignorable_Code_Point, unicode.Variation_Selector) ||
		r == '\u2800' // a Braille letter without dots
}

var (
	address   = regexp.MustCompile(`https?://\S+`)
	reference = regexp.MustCompile(`(^|[^0-9A-Za-z])((ING|ALI)-\d{5}|PMID:? ?\d{1,8})\b`)
	longCode  = regexp.MustCompile(`\p{Nd}{5}`) // TMT codes and barcodes are longer than a year
	// Thai has no spaces between words, so only a Latin letter next to it makes TMT part of another word.
	tmt = regexp.MustCompile(`(?i)(^|[^a-z])t[ .-]{0,2}m[ .-]{0,2}t(ids?|codes?)?($|[^a-z])|thai\s+medicines?\s+terminology|ส[ .]{0,2}ม[ .]{0,2}ส[ .]{0,2}ท([^ก-๎]|$)|สมสท|รหัสยามาตรฐาน(ของ)?ไทย`)
)

// withoutReferences takes out the long numbers that are not codes: the project's own, and the number
// of an article in PubMed. Everything else that is long needs the address of the article.
func withoutReferences(text string) string { return reference.ReplaceAllString(text, "$1 ") }

// noCode finds a code that was pasted by mistake. It does not find one that is hidden on purpose.
func noCode(column, text string) error {
	if longCode.MatchString(text) {
		return fmt.Errorf("%s: มีเลขยาวที่เหมือนรหัส TMT หรือบาร์โค้ด (ADR 0019)", column)
	}
	return nil
}

// Names that the project knows only from TMT stay out until its owner answers (ADR 0025).
func notFromTMT(column, text string) error {
	if tmt.MatchString(text) {
		return fmt.Errorf("%s: อ้าง TMT ซึ่งยังแจกไม่ได้ (ADR 0025)", column)
	}
	return nil
}

// check looks at the rows together: every number once, and every reference leads somewhere.
func (p *Pack) check() error {
	seen := map[string]bool{}
	once := func(id string) error {
		if seen[id] {
			return fmt.Errorf("เลข %s ใช้ซ้ำ", id)
		}
		seen[id] = true
		return nil
	}
	ingredients := map[string]Ingredient{}
	for _, i := range p.Ingredients {
		if err := once(i.ID); err != nil {
			return err
		}
		if i.NameEN == "" && i.NameTH == "" {
			return fmt.Errorf("%s ไม่มีชื่อ", i.ID)
		}
		ingredients[i.ID] = i
	}
	for _, i := range p.Ingredients {
		if i.MergedInto == "" {
			continue
		}
		if main, ok := ingredients[i.MergedInto]; !ok {
			return fmt.Errorf("%s ชี้ไปเลข %s ซึ่งไม่มี", i.ID, i.MergedInto)
		} else if main.MergedInto != "" {
			return fmt.Errorf("%s ชี้ไป %s ซึ่งไม่ใช่เลขหลัก", i.ID, i.MergedInto)
		}
	}
	for _, a := range p.Aliases {
		if err := once(a.ID); err != nil {
			return err
		}
		if _, ok := ingredients[a.IngredientID]; !ok {
			return fmt.Errorf("%s อ้างเลข %s ซึ่งไม่มี", a.ID, a.IngredientID)
		}
	}
	if err := p.checkNames(ingredients); err != nil {
		return err
	}
	return p.checkChanges(seen)
}

var (
	amThenTone = regexp.MustCompile(`(\x{0E4D}[\x{0E48}-\x{0E4B}]*)\x{0E32}([\x{0E48}-\x{0E4B}]+)`)
	thaiMarks  = regexp.MustCompile(`[\x{0E31}\x{0E34}-\x{0E3A}\x{0E47}-\x{0E4E}]{2,}`)
	lookAlike  = strings.NewReplacer("\u0E40\u0E40", "\u0E41", "\u0E45", "\u0E32") // two sara e are sara ae; the long sign is sara aa
)

// canonical gives equal texts for names that look the same but were typed or copied in another way.
// It is only for comparing: a name is stored and given out as it was written.
func canonical(name string) string {
	name = strings.ToLower(norm.NFKC.String(name)) // also takes sara am apart
	name = lookAlike.Replace(strings.Join(strings.Fields(name), " "))
	name = amThenTone.ReplaceAllString(name, "${1}${2}\u0E32")
	return thaiMarks.ReplaceAllStringFunc(name, func(marks string) string {
		m := []rune(marks)
		slices.Sort(m)
		m = slices.Compact(m)
		if slices.Contains(m, '\u0E34') && slices.Contains(m, '\u0E4D') { // sara i with a ring is sara ue
			m = slices.DeleteFunc(m, func(r rune) bool { return r == '\u0E34' || r == '\u0E4D' })
			m = slices.Insert(m, 0, '\u0E36')
		}
		return string(m)
	})
}

// The shop's TMT is matched by name, so one name may not lead to two ingredients.
func (p *Pack) checkNames(ingredients map[string]Ingredient) error {
	main := func(id string) string { return cmp.Or(ingredients[id].MergedInto, id) }
	owner := map[string]string{}
	take := func(name, id string) error {
		name = canonical(name)
		if other, ok := owner[name]; ok && other != main(id) {
			return fmt.Errorf("ชื่อเดียวกันเป็นของทั้ง %s และ %s", other, main(id))
		}
		if name != "" {
			owner[name] = main(id)
		}
		return nil
	}
	for _, i := range p.Ingredients {
		if err := errors.Join(take(i.NameEN, i.ID), take(i.NameTH, i.ID)); err != nil {
			return err
		}
	}
	for _, a := range p.Aliases {
		if err := take(a.Name, a.IngredientID); err != nil {
			return err
		}
	}
	return nil
}

func (p *Pack) checkChanges(present map[string]bool) error {
	declared := map[Change]bool{}
	withdrawn := map[string]bool{}
	for _, c := range p.Changes {
		if c.Version > p.Version {
			return fmt.Errorf("%s ประกาศในรุ่น %d ซึ่งยังไม่มี", c.ID, c.Version)
		}
		key := Change{Version: c.Version, ID: c.ID, Kind: c.Kind}
		if declared[key] || c.Kind == Withdrawn && withdrawn[c.ID] {
			return fmt.Errorf("%s ประกาศซ้ำ", c.ID)
		}
		declared[key] = true
		if c.Kind == Withdrawn {
			if present[c.ID] {
				return fmt.Errorf("%s ประกาศว่าถอนแล้วแต่ยังมีอยู่ เลขที่ถอนแล้วใช้ใหม่ไม่ได้", c.ID)
			}
			withdrawn[c.ID] = true
		}
	}
	for _, c := range p.Changes {
		if !present[c.ID] && !withdrawn[c.ID] {
			return fmt.Errorf("รายการเปลี่ยนอ้างเลข %s ซึ่งไม่มี", c.ID)
		}
	}
	return nil
}

// complete refuses a pack without content: it would look like an update that empties the shop's register.
func (p *Pack) complete() error {
	if len(p.Ingredients) == 0 {
		return errors.New("ไม่มีตัวยาเลย")
	}
	return nil
}
