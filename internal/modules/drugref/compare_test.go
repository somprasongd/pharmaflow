package drugref

import (
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// Made-up fields. Which fields a label or a warning has is not decided yet, and Compare does not care.
func content(level, text, source string, pairs ...string) *Content {
	return &Content{Fields: map[string]string{"level": level, "text": text}, Source: source, Pairs: pairs}
}

const id = "XXX-00001"

func packAt(version int, changes ...Change) *Pack {
	return &Pack{Release: Release{Version: version, Format: Format}, Changes: changes}
}

func TestCompare(t *testing.T) {
	gone := Change{2, id, Withdrawn, "เหตุผลสมมติ"}
	for _, c := range []struct {
		name          string
		inUse, newest *Content
		changes       []Change
		want          Review // InUse is checked for every case
	}{
		{"not changed", content("1", "a", "s", "p"), content("1", "a", "s", "p"), nil, Review{Ask: AskNothing}},
		{"only the source", content("1", "a", "s", "p"), content("1", "a", "t", "p"), nil, Review{Ask: AskNothing}},
		{"only the source, shop edited", content("2", "a", "s", "p"), content("1", "a", "t", "p"), nil, Review{Ask: AskNothing}},
		{"only the source, not used", nil, content("1", "a", "t", "p"), nil, Review{Ask: AskNothing}},
		{"changed the way the shop did", content("2", "a", "s", "p"), content("2", "a", "s", "p"), nil, Review{Ask: AskNothing}},

		{"accepted as it was", content("1", "a", "s", "p"), content("2", "a", "s", "p"), nil, Review{Ask: AskOldAndNew}},
		{"unknown becomes known", content("1", "a", "s", "p"), &Content{Fields: map[string]string{"level": "1", "text": "a", "new": "x"}, Source: "s", Pairs: []string{"p"}}, nil, Review{Ask: AskOldAndNew}},
		{"known becomes unknown", content("1", "a", "s", "p"), content("", "a", "s", "p"), nil, Review{Ask: AskOldAndNew}},
		{"a pair is gone", content("1", "a", "s", "p"), content("1", "a", "s"), nil, Review{Ask: AskOldAndNew}},

		{"different fields", content("1", "shop", "s", "p"), content("2", "a", "t", "p"), nil, Review{Ask: AskMerged, Merged: content("2", "shop", "t", "p")}},
		{"shop edited, a pair is gone", content("1", "shop", "s", "p"), content("1", "a", "s"), nil, Review{Ask: AskMerged, Merged: content("1", "shop", "s")}},
		{"one the same way and one other", content("2", "a", "s", "p"), content("2", "b", "s", "p"), nil, Review{Ask: AskMerged, Merged: content("2", "b", "s", "p")}},

		{"same field", content("1", "shop", "s", "p"), content("1", "b", "s", "p"), nil, Review{Ask: AskThreeVersions, Conflicts: []string{"text"}}},
		{"same field and another", content("1", "shop", "s", "p"), content("2", "b", "s", "p"), nil, Review{Ask: AskThreeVersions, Conflicts: []string{"text"}}},
		{"both changed the pairs", content("1", "a", "s", "p", "shop"), content("1", "a", "s"), nil, Review{Ask: AskThreeVersions, Conflicts: []string{"pairs"}}},

		{"new pair", content("1", "a", "s", "p"), content("1", "a", "s", "p", "q"), nil, Review{Ask: AskNewPairs, NewPairs: []string{"q"}}},
		{"new pair, shop edited", content("1", "shop", "s", "p"), content("1", "a", "s", "q", "p"), nil, Review{Ask: AskNewPairs, NewPairs: []string{"q"}}},
		{"new pair the shop has already", content("1", "a", "s", "p", "q"), content("1", "a", "s", "p", "q"), nil, Review{Ask: AskNothing}},
		{"new pair and new text", content("1", "a", "s", "p"), content("1", "b", "s", "p", "q"), nil, Review{Ask: AskOldAndNew, NewPairs: []string{"q"}}},
		{"new pair, shop edited, another field", content("1", "shop", "s", "p"), content("2", "a", "s", "p", "q"), nil, Review{Ask: AskMerged, Merged: content("2", "shop", "s", "p"), NewPairs: []string{"q"}}},

		{"not used, changed", nil, content("2", "a", "s", "p"), nil, Review{Ask: AskAgain}},
		{"not used, new pair", nil, content("1", "a", "s", "p", "q"), nil, Review{Ask: AskAgain, NewPairs: []string{"q"}}},

		{"withdrawn", content("1", "a", "s", "p"), nil, []Change{gone}, Review{Ask: TellWithdrawn, Reasons: []string{"เหตุผลสมมติ"}}},
		{"withdrawn, shop edited", content("1", "shop", "s", "p"), nil, []Change{gone}, Review{Ask: TellWithdrawn, Reasons: []string{"เหตุผลสมมติ"}}},

		{"withdrawn urgently", content("1", "a", "s", "p"), nil, []Change{{2, id, Urgent, "ด่วนสมมติ"}, gone}, Review{Ask: TellWithdrawn, Urgent: true, Reasons: []string{"ด่วนสมมติ", "เหตุผลสมมติ"}}},
		{"withdrawn, and urgent after the pharmacist knew", content("1", "a", "s", "p"), nil, []Change{{1, id, Withdrawn, "เหตุผลสมมติ"}, {2, id, Urgent, "ด่วนสมมติ"}}, Review{Ask: AskNothing, Urgent: true, Reasons: []string{"ด่วนสมมติ"}}},
		{"withdrawn before the pharmacist decided", content("1", "a", "s", "p"), nil, []Change{{1, id, Withdrawn, "เหตุผลสมมติ"}}, Review{Ask: AskNothing}},

		{"urgent", content("1", "a", "s", "p"), content("2", "a", "s", "p"), []Change{{2, id, Urgent, "ด่วนสมมติ"}}, Review{Ask: AskOldAndNew, Urgent: true, Reasons: []string{"ด่วนสมมติ"}}},
		{"urgent before the pharmacist saw it", content("1", "a", "s", "p"), content("2", "a", "s", "p"), []Change{{1, id, Urgent, "ด่วนสมมติ"}}, Review{Ask: AskOldAndNew}},
		{"urgent for something else", content("1", "a", "s", "p"), content("2", "a", "s", "p"), []Change{{2, "XXX-00002", Urgent, "ด่วนสมมติ"}}, Review{Ask: AskOldAndNew}},
		{"urgent and back to what was accepted", content("1", "a", "s", "p"), content("1", "a", "s", "p"), []Change{{2, id, Urgent, "ด่วนสมมติ"}}, Review{Ask: AskNothing, Urgent: true, Reasons: []string{"ด่วนสมมติ"}}},
	} {
		t.Run("OPS-06/S11 "+c.name, func(t *testing.T) {
			base := *content("1", "a", "s", "p")
			d := Decision{ID: id, Version: 1, Base: base, InUse: c.inUse}
			var before *Content
			if c.inUse != nil {
				before = content(c.inUse.Fields["level"], c.inUse.Fields["text"], c.inUse.Source, slices.Clone(c.inUse.Pairs)...)
			}
			got, err := Compare(d, c.newest, packAt(3, c.changes...))
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got.InUse, before) || !reflect.DeepEqual(c.inUse, before) || !reflect.DeepEqual(base, *content("1", "a", "s", "p")) {
				t.Errorf("what the shop uses changed: %+v", got.InUse)
			}
			got.InUse = nil
			if !reflect.DeepEqual(got, c.want) {
				t.Errorf("got  %+v\nwant %+v", got, c.want)
			}
		})
	}
	t.Run("OPS-06/S11 the proposal is a copy", func(t *testing.T) {
		shop := content("1", "shop", "s", "p")
		got, err := Compare(Decision{ID: id, Version: 1, Base: *content("1", "a", "s", "p"), InUse: shop}, content("2", "a", "s", "p"), packAt(2))
		if err != nil {
			t.Fatal(err)
		}
		got.Merged.Fields["text"], got.Merged.Pairs[0] = "x", "x"
		if !reflect.DeepEqual(shop, content("1", "shop", "s", "p")) {
			t.Errorf("the shop's content became %+v", shop)
		}
	})
}

func TestSkipVersions(t *testing.T) {
	// The list of changes comes from real packs. The content is made up next to it: no table for it exists yet.
	first := build(t, nil, source("1", "", "", ""))
	lines := strings.SplitAfter(aliases, "\n")
	urgent := noChanges + "2,ALI-00001,urgent,ด่วนสมมติ\n2,ALI-00002,urgent,ด่วนสมมติ 2\n"
	second := build(t, first, source("2", "", "", urgent))
	third := build(t, second, source("3", "", lines[0]+lines[1], urgent+"3,ALI-00002,withdrawn,เหตุผลสมมติ\n"))
	last := build(t, third, source("4", "", lines[0]+lines[1], urgent+"3,ALI-00002,withdrawn,เหตุผลสมมติ\n"))

	t.Run("OPS-06/S12 same pack from any version", func(t *testing.T) {
		for _, installed := range [][]byte{first, second, third, last} {
			p, _, err := ReadPack(last, read(t, installed), nil)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(p, read(t, last)) {
				t.Errorf("got %+v", p)
			}
		}
	})

	before, now := content("1", "a", "s", "p"), content("2", "b", "t", "p", "q")
	for _, c := range []struct {
		name, item    string
		inUse, newest *Content
		want          Review
	}{
		{"accepted", "ALI-00001", before, now, Review{Ask: AskOldAndNew, Urgent: true, NewPairs: []string{"q"}, Reasons: []string{"ด่วนสมมติ"}}},
		{"edited", "ALI-00001", content("1", "shop", "s", "p"), now, Review{Ask: AskThreeVersions, Urgent: true, Conflicts: []string{"text"}, NewPairs: []string{"q"}, Reasons: []string{"ด่วนสมมติ"}}},
		{"not used", "ALI-00001", nil, now, Review{Ask: AskAgain, Urgent: true, NewPairs: []string{"q"}, Reasons: []string{"ด่วนสมมติ"}}},
		{"urgent, then withdrawn", "ALI-00002", before, nil, Review{Ask: TellWithdrawn, Urgent: true, Reasons: []string{"ด่วนสมมติ 2", "เหตุผลสมมติ"}}},
	} {
		t.Run("OPS-06/S12 three at once: "+c.name, func(t *testing.T) {
			got, err := Compare(Decision{ID: c.item, Version: 1, Base: *before, InUse: c.inUse}, c.newest, read(t, last))
			if err != nil {
				t.Fatal(err)
			}
			c.want.InUse = c.inUse
			if !reflect.DeepEqual(got, c.want) {
				t.Errorf("got  %+v\nwant %+v", got, c.want)
			}
		})
	}

	// Every history in which the level, a pair that is added and a pair that goes each change once or
	// never, for shops that edited it themselves. The pharmacist accepts what is proposed.
	t.Run("OPS-06/S12 one by one ends where at once ends", func(t *testing.T) {
		const newest = 4
		compared := map[string]int{}
		for history := range 5 * 5 * 5 {
			level, added, gone := 2+history%5, 2+history/5%5, 2+history/25 // 5 and 6 are after the last version
			at := func(v int) *Content {
				c := content("1", "a", "s", "p")
				if v >= level {
					c.Fields["level"] = "2"
				}
				if v >= added {
					c.Pairs = append(c.Pairs, "q")
				}
				if v < gone {
					c.Pairs = append(c.Pairs, "r")
				}
				return c
			}
			for shop, inUse := range map[string]*Content{
				"accepted":              at(1),
				"edited":                content("1", "shop", "s", "p", "r"),
				"ahead of the project":  content("2", "a", "s", "p", "q", "r"),
				"edited, pairs as well": content("1", "shop", "s", "p", "r", "own"),
				"removed the pair":      content("1", "shop", "s", "p"),
			} {
				start := Decision{ID: id, Version: 1, Base: *at(1), InUse: inUse}
				once, ok := accept(t, start, at, newest)
				if !ok {
					continue // a pharmacist has to choose
				}
				for _, route := range [][]int{{2, 3, newest}, {2, newest}, {3, newest}} {
					got, ok := accept(t, start, at, route...)
					if !ok {
						t.Fatalf("%s, %d: has to choose only on the way", shop, history)
					}
					if !reflect.DeepEqual(got.Fields, once.Fields) || !samePairs(got.Pairs, once.Pairs) {
						t.Errorf("%s, %d %v: ends with %+v, at once with %+v", shop, history, route, got, once)
					}
					compared[shop]++
				}
			}
		}
		if len(compared) != 5 {
			t.Errorf("compared only %v", compared)
		}
	})
}

// accept takes every proposal as it is, at each of these versions, and gives what the shop uses in
// the end. false means that a pharmacist would have had to choose between versions.
func accept(t *testing.T, d Decision, at func(int) *Content, versions ...int) (*Content, bool) {
	t.Helper()
	for _, v := range versions {
		r, err := Compare(d, at(v), packAt(v))
		if err != nil {
			t.Fatal(err)
		}
		use := Content{Fields: d.InUse.Fields, Pairs: slices.Concat(d.InUse.Pairs, r.NewPairs)}
		switch r.Ask {
		case AskNothing:
			continue
		case AskOldAndNew:
			use = *at(v)
		case AskMerged:
			use = Content{Fields: r.Merged.Fields, Pairs: slices.Concat(r.Merged.Pairs, r.NewPairs)}
		case AskNewPairs:
		default:
			return nil, false
		}
		d = Decision{ID: d.ID, Version: v, Base: *at(v), InUse: &use}
	}
	return d.InUse, true
}

func TestCompareRefuses(t *testing.T) {
	d := Decision{ID: id, Version: 2, Base: *content("1", "a", "s"), InUse: content("1", "a", "s")}
	for name, c := range map[string]struct {
		newest *Content
		pack   *Pack
		want   string
	}{
		"gone without a word":       {nil, packAt(3), id},
		"decided on a later one":    {content("1", "a", "s"), packAt(1), "1"},
		"withdrawn and still there": {content("1", "a", "s"), packAt(3, Change{3, id, Withdrawn, "เหตุผลสมมติ"}), id},
	} {
		t.Run("OPS-06/S13 "+name, func(t *testing.T) {
			r, err := Compare(d, c.newest, c.pack)
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Errorf("got %+v and %v", r, err)
			}
			if r.Ask != "" {
				t.Errorf("a refusal says %q", r.Ask)
			}
			if later := name == "decided on a later one"; errors.Is(err, ErrDecidedLater) != later {
				t.Errorf("cannot tell going back from missing content: %v", err)
			}
		})
	}
}
