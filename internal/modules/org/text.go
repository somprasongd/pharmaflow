package org

import (
	"regexp"
	"strings"

	"golang.org/x/text/unicode/norm"
)

var (
	// Shows nothing, or turns the direction of what follows. The same list is in org.plain_text in the database.
	invisible = regexp.MustCompile(`[\x{00AD}\x{034F}\x{061C}\x{115F}\x{1160}\x{17B4}\x{17B5}\x{180B}-\x{180F}\x{200B}-\x{200F}\x{202A}-\x{202E}\x{2060}-\x{206F}\x{2800}\x{3164}\x{FE00}-\x{FE0F}\x{FEFF}\x{FFA0}\x{FFF0}-\x{FFFB}\x{1BCA0}-\x{1BCA3}\x{1D173}-\x{1D17A}\x{E0000}-\x{E0FFF}]`)
	// The vowel am, whole or in two parts, with tone marks between or after them.
	am = regexp.MustCompile(`(?:\x{0E4D}([\x{0E48}-\x{0E4B}]*)\x{0E32}|\x{0E33})([\x{0E48}-\x{0E4B}]*)`)
	// Tone marks or the mark of silence before what is written closer to the consonant.
	early = regexp.MustCompile(`([\x{0E48}-\x{0E4C}]+)([\x{0E31}\x{0E34}-\x{0E3A}\x{0E47}\x{0E4D}]+)`)
)

// plain cleans what a person typed on one line before anything else looks at it: NFC, one space between words, and
// nothing that the eye cannot see. NFC leaves alone what people type in two ways in Thai. It gets the order of the
// Unicode Standard 17.0, section 16.1: consonant, vowel, tone mark, but the tone mark before the vowel am.
// The database compares names and licence numbers by the same rule (org.plain_text), also when this was forgotten.
func plain(typed string) string {
	s := norm.NFC.String(invisible.ReplaceAllString(typed, ""))
	s = strings.ReplaceAll(early.ReplaceAllString(am.ReplaceAllString(s, "${1}${2}\u0E33"), "$2$1"), "\u0E40\u0E40", "\u0E41")
	return strings.Join(strings.Fields(s), " ")
}
