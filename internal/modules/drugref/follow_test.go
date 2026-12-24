package drugref

import (
	"fmt"
	"hash/fnv"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// What a shop has already may not change its meaning, whoever made the pack.
func TestRegister(t *testing.T) {
	first := build(t, nil, source("1", "", "", ""))
	urgent := noChanges + "2,ING-00001,urgent,เหตุผลสมมติ\n"
	second := build(t, first, source("2", "", "", urgent))
	installed := read(t, second)
	lines := strings.SplitAfter(ingredients, "\n")
	fewer := strings.SplitAfterN(aliases, "\n", 3)

	for _, c := range []struct{ name, ingredients, aliases, changes, want string }{
		{"names switched", lines[0] + "ING-00001,Made-up B,,,x\nING-00002,Made-up A,ตัวยาสมมติ ก,,x\n" + lines[3], aliases, urgent, "ING-00001"},
		{"duplicate of another", strings.Replace(ingredients, "ING-00002,เอกสารสมมติ 2", "ING-00001,เอกสารสมมติ 2", 1), aliases, urgent, "ING-00003"},
		{"other name for another ingredient", ingredients, strings.Replace(aliases, "ALI-00002,ING-00002", "ALI-00002,ING-00001", 1), urgent, "ALI-00002"},
		{"ingredient gone", lines[0] + lines[1] + lines[2], aliases, urgent, "ING-00003"},
		{"other names gone", ingredients, fewer[0], urgent, "ALI-00001"},
		{"change taken away", ingredients, aliases, noChanges, "ING-00001"},
		{"change made up for the past", ingredients, fewer[0] + fewer[1], urgent + withdrawn, "ALI-00002"},
	} {
		t.Run("OPS-06/S14 "+c.name, func(t *testing.T) {
			for _, version := range []int{3, 7} { // the next one, and one further on
				file := repack(t, second, func(files map[string][]byte) {
					files["ingredients.csv"], files["aliases.csv"], files["changes.csv"] = []byte(c.ingredients), []byte(c.aliases), []byte(c.changes)
					setManifest(t, files, "version", version)
				})
				read(t, file) // nothing is wrong with it for a shop that has none
				p, merges, err := ReadPack(file, installed, nil)
				if err == nil || !strings.Contains(err.Error(), c.want) || p != nil || merges != nil {
					t.Errorf("version %d: want an error with %q, got %v", version, c.want, err)
				}
			}
		})
	}

	t.Run("OPS-06/S15 merged into another", func(t *testing.T) {
		now := lines[0] + lines[1] +
			"ING-00002,Made-up B,,ING-00004,เอกสารสมมติ 1\n" +
			"ING-00003,Made-up B again,,ING-00004,เอกสารสมมติ 2\n" +
			"ING-00004,Made-up B main,,,เอกสารสมมติ 3\n" +
			"ING-00005,Made-up B new,,ING-00004,เอกสารสมมติ 3\n"
		third := build(t, second, source("3", now, "", urgent))
		_, merges, err := ReadPack(third, installed, nil)
		if want := []Merge{{"ING-00002", "ING-00002", "ING-00004"}, {"ING-00003", "ING-00002", "ING-00004"}}; err != nil || !slices.Equal(merges, want) {
			t.Errorf("got %+v and %v", merges, err)
		}
		if _, merges, err = ReadPack(third, read(t, third), nil); err != nil || merges != nil {
			t.Errorf("the same pack again: got %+v and %v", merges, err)
		}
		if _, merges, err = ReadPack(third, nil, nil); err != nil || merges != nil {
			t.Errorf("a shop without a pack: got %+v and %v", merges, err)
		}
	})
}

// Whatever the builder lets through one version at a time, a shop can take with any number of
// versions left out, and hears of every number that has another main number in the end.
func TestSkipRegister(t *testing.T) {
	withdrawnLater, merged := 0, 0
	for chain := range 1000 {
		turn := 0
		pick := func(n int) int { // the same numbers in every run
			turn++
			h := fnv.New32a()
			fmt.Fprint(h, chain, " ", turn)
			return int(h.Sum32()>>8) % n
		}
		packs := []*Pack{{Release: Release{Version: 1}, Ingredients: []Ingredient{{ID: "ING-00001", NameEN: "Made-up 1"}, {ID: "ING-00002", NameEN: "Made-up 2"}, {ID: "ING-00003", NameEN: "Made-up 3"}}}}
		for len(packs) < 6 {
			last := packs[len(packs)-1]
			next := *last
			next.Version++
			for range 60 { // most of these the builder refuses
				try := next
				try.Ingredients, try.Aliases, try.Changes = slices.Clone(next.Ingredients), slices.Clone(next.Aliases), slices.Clone(next.Changes)
				for range 1 + pick(3) {
					disturb(&try, pick)
				}
				if try.check() == nil && try.complete() == nil && try.follows(last) == nil {
					next = try
				}
			}
			packs = append(packs, &next)
		}
		for i, had := range packs {
			for _, now := range packs[i:] {
				if err := now.follows(had); err != nil {
					t.Fatalf("OPS-06/S14 chain %d: version %d after %d: %v\n%+v\n%+v", chain, now.Version, had.Version, err, had, now)
				}
				var want []Merge
				for _, a := range had.Ingredients {
					for _, b := range now.Ingredients {
						if was, is := mainOf(a), mainOf(b); a.ID == b.ID && was != is {
							want = append(want, Merge{a.ID, was, is})
						}
					}
				}
				if got := now.merges(had); !reflect.DeepEqual(got, want) {
					t.Fatalf("OPS-06/S15 chain %d: got %+v, want %+v", chain, got, want)
				}
				merged += len(want)
				if now.Version > had.Version+1 && len(now.numbers()) < len(had.numbers()) {
					withdrawnLater++
				}
			}
		}
	}
	if withdrawnLater < 100 || merged < 100 {
		t.Errorf("OPS-06/S14 tried only %d withdrawals and %d merges", withdrawnLater, merged)
	}
}

func mainOf(i Ingredient) string {
	if i.MergedInto != "" {
		return i.MergedInto
	}
	return i.ID
}

// disturb makes one change, right or wrong.
func disturb(p *Pack, pick func(int) int) {
	number := func() string { return fmt.Sprintf("ING-%05d", 1+pick(6)) }
	switch pick(5) {
	case 0:
		n := 1 + pick(6)
		p.Ingredients = append(p.Ingredients, Ingredient{ID: fmt.Sprintf("ING-%05d", n), NameEN: fmt.Sprintf("Made-up %d", n)})
	case 1:
		n := 1 + pick(6)
		p.Aliases = append(p.Aliases, Alias{ID: fmt.Sprintf("ALI-%05d", n), IngredientID: number(), Name: fmt.Sprintf("Other %d", n)})
	case 2, 3: // a duplicate, with everything that pointed to it
		from, to := number(), number()
		for i := range p.Ingredients {
			if x := &p.Ingredients[i]; x.ID == from || x.MergedInto == from {
				x.MergedInto = to
			}
		}
	default: // withdrawn, with everything that points to it or alone
		id, all := number(), pick(2) == 0
		p.Ingredients = slices.DeleteFunc(p.Ingredients, func(i Ingredient) bool {
			gone := i.ID == id || all && i.MergedInto == id
			if gone {
				p.Changes = append(p.Changes, Change{p.Version, i.ID, Withdrawn, "x"})
			}
			return gone
		})
		p.Aliases = slices.DeleteFunc(p.Aliases, func(a Alias) bool {
			gone := a.IngredientID == id
			if gone {
				p.Changes = append(p.Changes, Change{p.Version, a.ID, Withdrawn, "x"})
			}
			return gone
		})
	}
}
