package drugref

import (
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
	urgent := noChanges + "2,ALI-00001,urgent,ด่วนสมมติ\n"
	second := build(t, first, source("2", "", "", urgent))
	third := build(t, second, source("3", "", lines[0]+lines[1], urgent+"3,ALI-00002,withdrawn,เหตุผลสมมติ\n"))
	last := build(t, third, source("4", "", lines[0]+lines[1], urgent+"3,ALI-00002,withdrawn,เหตุผลสมมติ\n"))

	packs := map[int]*Pack{1: read(t, first), 2: read(t, second), 3: read(t, third), 4: read(t, last)}
	newest := map[string]map[int]*Content{
		"ALI-00001": {1: content("1", "a", "s", "p"), 2: content("2", "a", "s", "p"), 3: content("2", "b", "s", "p", "q"), 4: content("2", "b", "t", "p", "q")},
		"ALI-00002": {1: content("1", "a", "s"), 2: content("1", "c", "s")},
	}
	shops := map[string]*Content{"accepted": content("1", "a", "s", "p"), "edited": content("1", "shop", "s", "p"), "not used": nil}

	t.Run("OPS-06/S12 same pack from any version", func(t *testing.T) {
		var got []*Pack
		for v := 1; v <= 4; v++ {
			p, err := ReadPack(last, packs[v].Release, nil)
			if err != nil {
				t.Fatal(err)
			}
			got = append(got, p)
		}
		for _, p := range got[1:] {
			if !reflect.DeepEqual(p, got[0]) {
				t.Errorf("got %+v", p)
			}
		}
	})
	for name, inUse := range shops {
		t.Run("OPS-06/S12 "+name, func(t *testing.T) {
			for item, by := range newest {
				shop := inUse
				if item == "ALI-00002" && shop != nil {
					shop = by[1]
				}
				decided := Decision{ID: item, Version: 1, Base: *by[1], InUse: shop}
				// Nobody decides on the way: what waits after each version is what the last one asks.
				var urgentOnTheWay bool
				var step Review
				for v := 2; v <= 4; v++ {
					r, err := Compare(decided, by[v], packs[v])
					if err != nil {
						t.Fatal(err)
					}
					urgentOnTheWay = urgentOnTheWay || r.Urgent
					step = r
				}
				jump, err := Compare(decided, by[4], packs[4])
				if err != nil {
					t.Fatal(err)
				}
				if !reflect.DeepEqual(step, jump) || jump.Urgent != urgentOnTheWay {
					t.Errorf("%s: one by one %+v, at once %+v", item, step, jump)
				}
				if item == "ALI-00001" && (!jump.Urgent || !slices.Equal(jump.Reasons, []string{"ด่วนสมมติ"})) {
					t.Errorf("the urgent mark of version 2 is lost: %+v", jump)
				}
				if item == "ALI-00002" && (jump.Ask != TellWithdrawn || !slices.Equal(jump.Reasons, []string{"เหตุผลสมมติ"})) {
					t.Errorf("why version 3 withdrew it is lost: %+v", jump)
				}
			}
		})
	}
	t.Run("OPS-06/S12 decides on the way", func(t *testing.T) {
		// Accepting the new content at each version ends where accepting it once ends.
		by := newest["ALI-00001"]
		d := Decision{ID: "ALI-00001", Version: 1, Base: *by[1], InUse: by[1]}
		for v := 2; v <= 4; v++ {
			r, err := Compare(d, by[v], packs[v])
			if err != nil {
				t.Fatal(err)
			}
			if r.Ask != AskNothing {
				d = Decision{ID: d.ID, Version: v, Base: *by[v], InUse: by[v]}
			}
		}
		r, err := Compare(d, by[4], packs[4])
		if err != nil || r.Ask != AskNothing || r.Urgent {
			t.Errorf("asks again: %+v %v", r, err)
		}
		if !reflect.DeepEqual(d.InUse.Fields, by[4].Fields) || !reflect.DeepEqual(d.InUse.Pairs, by[4].Pairs) {
			t.Errorf("ends with %+v", d.InUse)
		}
	})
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
		})
	}
}
