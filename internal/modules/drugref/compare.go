package drugref

import (
	"errors"
	"fmt"
	"maps"
	"slices"
)

// Content is one item that a pharmacist accepts as a whole: one label text, or one rule with its
// pairs. The fields go by name, so an item that gets a new field later is compared the same way.
type Content struct {
	Fields map[string]string // empty or absent means unknown
	Source string            // where it comes from; not a reason to ask again
	// Pairs a rule covers, in any order. Within a pair the caller puts the two drugs in a fixed
	// order first: "A+B" and "B+A" are two different pairs here.
	Pairs []string
}

// Change says that a release withdrew an item or marked it urgent, and why. The list keeps every
// version, so nothing is missed by a shop that skips some.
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

// ErrDecidedLater means that the pharmacist decided on a later version than the database has, as after
// going back to an earlier one. Nothing is missing or damaged then, but nothing can be compared either.
var ErrDecidedLater = errors.New("ตัดสินจากรุ่นที่ใหม่กว่าฐานกลาง")

// Decision is what a pharmacist of the shop decided about one item.
type Decision struct {
	ID      string
	Version int      // of the release the pharmacist looked at
	Base    Content  // the project's text at that moment, whole
	InUse   *Content // what the shop uses: Base, or its own edit of it. nil when it chose not to
}

// Ask is what a new version means for one decision (docs/design/02-flows-rules.md section 7).
// None of them says that the content is right.
type Ask string

// The rows of the table in the document.
const (
	AskNothing       Ask = "nothing"        // unchanged, only the source changed, or changed the way the shop did
	AskOldAndNew     Ask = "old and new"    // accepted as it was, and the project changed it
	AskMerged        Ask = "merged"         // the shop and the project changed different fields
	AskThreeVersions Ask = "three versions" // both changed the same field
	AskNewPairs      Ask = "new pairs"      // a rule covers more pairs
	AskAgain         Ask = "again"          // not in use, and the project changed it
	TellWithdrawn    Ask = "withdrawn"      // the shop may go on using it
)

// Review is the outcome of Compare. It proposes; only a pharmacist changes what the shop uses.
type Review struct {
	Ask Ask
	// Urgent means that a version after the one the pharmacist looked at marked the item, whatever
	// Ask is: also with AskNothing because the text is back to what it was, and with TellWithdrawn.
	// What the shop does with the two together is for the caller.
	Urgent    bool
	InUse     *Content // always as it was
	Merged    *Content // for AskMerged; without NewPairs
	Conflicts []string // for AskThreeVersions: names of fields, or "pairs"
	NewPairs  []string // wait for the pharmacist, while the pairs in use go on warning
	Reasons   []string // why it was withdrawn or urgent
}

// Compare puts three versions of one item side by side: the one the pharmacist saw, the one the
// shop uses, and the newest of the project at this version, nil when it was withdrawn. It never looks
// at the versions in between: what was withdrawn or urgent there comes from the list of changes.
func Compare(d Decision, newest *Content, version int, changes []Change) (Review, error) {
	if d.Version > version {
		return Review{}, fmt.Errorf("ตรวจไม่ได้: %s %w (รุ่น %d ฐานกลางรุ่น %d)", d.ID, ErrDecidedLater, d.Version, version)
	}
	r := Review{InUse: d.InUse}
	withdrawn, later := false, false
	for _, c := range changes {
		if c.ID != d.ID {
			continue
		}
		withdrawn = withdrawn || c.Kind == Withdrawn
		if c.Version > d.Version {
			r.Urgent = r.Urgent || c.Kind == Urgent
			later = later || c.Kind == Withdrawn
			r.Reasons = append(r.Reasons, c.Reason)
		}
	}
	if withdrawn == (newest != nil) {
		return Review{}, fmt.Errorf("ตรวจไม่ได้: %s หายไปโดยไม่ประกาศ หรือประกาศว่าถอนแต่ยังมีอยู่", d.ID)
	}
	if withdrawn {
		r.Ask = AskNothing // the pharmacist decided knowing that
		if later {
			r.Ask = TellWithdrawn
		}
		return r, nil
	}

	changed := changedFields(d.Base, *newest)
	gone := minus(d.Base.Pairs, newest.Pairs)
	r.NewPairs = minus(newest.Pairs, d.Base.Pairs)
	if d.InUse == nil {
		r.Ask = AskNothing
		if len(changed)+len(gone)+len(r.NewPairs) > 0 {
			r.Ask = AskAgain
		}
		return r, nil
	}
	shop := *d.InUse
	r.NewPairs = minus(r.NewPairs, shop.Pairs)
	edited := len(changedFields(d.Base, shop)) > 0 || !samePairs(d.Base.Pairs, shop.Pairs)

	merged := Content{Fields: maps.Clone(shop.Fields), Source: newest.Source, Pairs: minus(shop.Pairs, gone)}
	for _, f := range changed {
		switch shop.Fields[f] {
		case newest.Fields[f]: // the shop was there first
		case d.Base.Fields[f]:
			if merged.Fields == nil {
				merged.Fields = map[string]string{}
			}
			merged.Fields[f] = newest.Fields[f]
		default:
			r.Conflicts = append(r.Conflicts, f)
		}
	}
	if len(merged.Pairs) != len(shop.Pairs) && !samePairs(d.Base.Pairs, shop.Pairs) {
		r.Conflicts = append(r.Conflicts, "pairs")
	}
	differs := len(changedFields(shop, merged)) > 0 || !samePairs(shop.Pairs, merged.Pairs)
	switch {
	case len(r.Conflicts) > 0:
		r.Ask = AskThreeVersions
	case differs && edited:
		r.Ask, r.Merged = AskMerged, &merged
	case differs:
		r.Ask = AskOldAndNew
	case len(r.NewPairs) > 0:
		r.Ask = AskNewPairs
	default:
		r.Ask = AskNothing
	}
	return r, nil
}

// changedFields lists, in order, the fields that differ. The source is not one of them.
func changedFields(a, b Content) (names []string) {
	all := maps.Clone(b.Fields)
	if all == nil {
		all = map[string]string{}
	}
	maps.Copy(all, a.Fields)
	for _, f := range slices.Sorted(maps.Keys(all)) {
		if a.Fields[f] != b.Fields[f] {
			names = append(names, f)
		}
	}
	return names
}

// minus gives the pairs of a that are not in b, as a new list.
func minus(a, b []string) (rest []string) {
	for _, p := range a {
		if !slices.Contains(b, p) {
			rest = append(rest, p)
		}
	}
	return rest
}

func samePairs(a, b []string) bool { return len(minus(a, b)) == 0 && len(minus(b, a)) == 0 }
