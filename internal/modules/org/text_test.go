package org

import (
	"fmt"
	"strings"
	"testing"
	"unicode"

	"github.com/jackc/pgx/v5"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Different ways to type one name that look the same.
var sameName = map[string]string{
	"two spaces":                     "สมมติ  น้ำแดง",
	"a space of another width":       "สมมติ\u00A0น้ำแดง",
	"a tab, and spaces around":       "\tสมมติ\tน้ำแดง ",
	"a character that shows nothing": "สมมติ น้ำ\u200Bแดง",
	"the end of a line of text":      "สมมติ น้ำแดง\uFEFF",
	"another direction":              "\u202Eสมมติ น้ำแดง\u202C",
	"am in two parts":                "สมมติ น\u0E49\u0E4D\u0E32แดง",
	"am before the tone mark":        "สมมติ น\u0E4D\u0E49\u0E32แดง",
	"am whole before the tone mark":  "สมมติ น\u0E33\u0E49แดง",
	"ae as two e":                    "สมมติ น้ำ\u0E40\u0E40ดง",
}

func TestNamesThatLookTheSame(t *testing.T) {
	s, owner := setup(t)
	const name = "สมมติ น้ำแดง"
	first, err := s.addStaff(t.Context(), at(1, boss), newcomer(func(f *staffForm) { f.name = "สมมติ  น\u0E4D\u0E49\u0E32\u200B\u0E40\u0E40ดง " }))
	if err != nil {
		t.Fatal(err)
	}
	if got := form(t, s, at(1, boss), first).name; got != name {
		t.Errorf("SYS-02/S23 kept as %+q, want %+q", got, name)
	}
	for how, typed := range sameName {
		if got := plain(typed); got != name {
			t.Errorf("SYS-02/S23 %s: %+q", how, got)
		}
		if _, err := s.addStaff(t.Context(), at(1, boss), newcomer(func(f *staffForm) { f.name = typed })); said(err) != "invalid name" {
			t.Errorf("SYS-02/S23 %s: %v", how, err)
		}
		// Without the program.
		if _, err := owner.Exec(t.Context(), "update org.staff set name = btrim($1) where id = 3", typed); db.Violated(err) != "staff_name_once" {
			t.Errorf("SYS-02/S23 the database, %s: %v", how, err)
		}
	}
	for _, nothing := range []string{"\u200B", "\u2800", "\u3164 \u200B", "- .", "a\uFFFDb"} {
		if _, err := s.addStaff(t.Context(), at(1, boss), newcomer(func(f *staffForm) { f.name = nothing })); said(err) != "invalid name" {
			t.Errorf("SYS-02/S23 %+q is a name: %v", nothing, err)
		}
	}
	if _, err := owner.Exec(t.Context(), "update org.staff set name = $1 where id = 3", "\u200B"); db.Violated(err) != "staff_name_check" {
		t.Errorf("SYS-02/S23 the database, a name that shows nothing: %v", err)
	}
	if got := plain("สมมติ เก๋ Ünal 山田"); got != "สมมติ เก๋ Ünal 山田" || plain("U\u0308nal") != "Ünal" {
		t.Errorf("SYS-02/S23 a name that was fine: %+q", got)
	}
}

// Marks above and below one consonant in every order that people type.
func TestOrderOfThaiMarks(t *testing.T) {
	s, owner := setup(t)
	for _, vowel := range "\u0E31\u0E34\u0E35\u0E36\u0E37\u0E38\u0E39\u0E3A\u0E47\u0E4D" {
		for _, tone := range "\u0E48\u0E49\u0E4A\u0E4B\u0E4C" {
			right, early := "ก"+string(vowel)+string(tone)+"น", "ก"+string(tone)+string(vowel)+"น"
			if plain(right) != right || plain(early) != right {
				t.Errorf("SYS-02/S23 %+q becomes %+q, and %+q %+q", right, plain(right), early, plain(early))
			}
		}
	}
	add := func(name string) error {
		_, err := s.addStaff(t.Context(), at(1, boss), newcomer(func(f *staffForm) { f.name = name }))
		return err
	}
	for right, early := range map[string]string{"สมมติ ที่หนึ่ง": "สมมติ ท\u0E48\u0E35หน\u0E48\u0E36ง", "สมมติ พันธุ์": "สมมติ พันธ\u0E4C\u0E38"} {
		if err := add(right); err != nil {
			t.Fatal(err)
		}
		if err := add(early); said(err) != "invalid name" {
			t.Errorf("SYS-02/S23 %+q is another name: %v", early, err)
		}
		if _, err := owner.Exec(t.Context(), "update org.staff set name = $1 where id = 3", early); db.Violated(err) != "staff_name_once" {
			t.Errorf("SYS-02/S23 the database, %+q: %v", early, err)
		}
	}
	// As people type it already.
	for _, name := range []string{"น้ำ", "อำนวย", "ก้ำกึ่ง", "ที่", "ผึ้ง", "เสื้อ", "ปู่", "ก็", "เก๋", "จุ๋ม", "เจี๊ยบ", "แป๋ว", "โอ๊ต", "ณัฏฐ์ชญา", "พันธุ์ทิพย์", "สิทธิ์", "ศักดิ์สิทธิ์", "เสน่ห์", "จันทร์เพ็ญ",
		"ฤๅษี", "ใบเตย", "ไพลิน", "ม.ร.ว.", "ณ อยุธยา", "สัมพันธ์", "เบญจวรรณ", "ภัคธีมา", "วิญญู", "พุทฺธ", "สํฆ"} {
		if err := add("สมมติ " + name); err != nil {
			t.Errorf("SYS-02/S23 %s: %v", name, err)
		}
		if got := rows(t, owner, "select name from org.staff order by id desc limit 1"); got != "สมมติ "+name {
			t.Errorf("SYS-02/S23 typed %+q, kept %+q", name, got)
		}
	}
}

func TestLicenceNumbersThatAreTheSame(t *testing.T) {
	s, owner := setup(t)
	number := func(id int64, no string) error { return change(t, s, at(1, both), id, licence(&no)) }
	if err := number(boss, "ภ. 00000"); err != nil { // made up
		t.Fatal(err)
	}
	for no, how := range map[string]string{
		"made-up-2": "case", "MADE UP 2": "spaces", "MADE\u200B-UP-2": "nothing to see", "ＭＡＤＥ-UP-２": "full width", "MADE/UP.๒": "marks and Thai digits",
		"00000": "without the letter", "ภ.๐๐๐๐๐": "Thai digits", "ภ00000": "no mark", "ภ.0 0000": "a space",
	} {
		if err := number(books, no); said(err) != "invalid licenseNo" {
			t.Errorf("SYS-02/S23 %s: %v", how, err)
		}
		if _, err := owner.Exec(t.Context(), "update org.staff set license_no = $1 where id = 3", no); db.Violated(err) != "staff_license_no_once" {
			t.Errorf("SYS-02/S23 the database, %s: %v", how, err)
		}
	}
	for _, no := range []string{"ภ. 00001", "0000", "ก.00000", "ภภ.00000", "MADE-UP-2/1", "x", "ภ."} { // nobody knows every form
		if err := number(books, no); err != nil {
			t.Errorf("SYS-02/S23 %q is another number: %v", no, err)
		} else if l := form(t, s, at(1, boss), books); *l.licenseNo != no {
			t.Errorf("SYS-02/S23 kept as %q, typed as %q", *l.licenseNo, no)
		}
	}
	for _, no := range []string{"-", "\u200B", "...", "\u17E0"} { // the last is a digit that the database does not count
		if err := number(books, no); said(err) != "invalid licenseNo" {
			t.Errorf("SYS-02/S23 %+q is a number: %v", no, err)
		}
	}
}

// What the program cleans and what the database compares must agree on every character, or one of them lets through
// what the other refuses.
func TestEveryCharacterIsCleanedTheSameWay(t *testing.T) {
	_, owner := setup(t)
	var typed, cleaned []string
	for r := rune(1); r < 0xF0000; r++ { // after that everybody may choose what they are
		if r >= 0xD800 && r <= 0xDFFF || r >= 0x40000 && r < 0xE0000 { // no characters
			continue
		}
		for _, one := range []string{"ก" + string(r) + "ข", string(r) + "ก\u0E4D" + string(r) + "า"} {
			typed, cleaned = append(typed, one), append(cleaned, plain(one))
		}
		if unicode.In(r, unicode.Other_Default_Ignorable_Code_Point, unicode.Variation_Selector, unicode.Bidi_Control) && plain("ก"+string(r)+"ข") != "กข" {
			t.Errorf("SYS-02/S23 U+%04X shows nothing and stays", r)
		}
	}
	// Up to three characters after a consonant, of all that the rules for Thai speak of. No consonant has two vowels
	// above it, or two marks above those.
	vowels, tones := "\u0E31\u0E33\u0E38\u0E3A\u0E47\u0E4D", "\u0E48\u0E49\u0E4C"
	marks := strings.Split(vowels+tones+"\u0E32\u0E40ก", "")
	for _, a := range marks {
		for _, b := range marks {
			for _, c := range marks {
				one := a + b + c
				if in(one, vowels) < 2 && in(one, tones) < 2 {
					typed, cleaned = append(typed, "ก"+one+"ข"), append(cleaned, plain("ก"+one+"ข"))
				}
			}
		}
	}
	found, err := owner.Query(t.Context(), `select t.typed, t.cleaned from unnest($1::text[], $2::text[]) t (typed, cleaned)
		where org.plain_text(t.typed) is distinct from org.plain_text(t.cleaned) limit 20`, typed, cleaned)
	if err != nil {
		t.Fatal(err)
	}
	wrong, err := pgx.CollectRows(found, func(r pgx.CollectableRow) (string, error) {
		var a, b string
		err := r.Scan(&a, &b)
		return fmt.Sprintf("%+q and %+q", a, b), err
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, w := range wrong {
		t.Errorf("SYS-02/S23 the database tells apart %s", w)
	}
}

// in counts the characters of text that are in set.
func in(text, set string) (n int) {
	for _, r := range text {
		if strings.ContainsRune(set, r) {
			n++
		}
	}
	return n
}
