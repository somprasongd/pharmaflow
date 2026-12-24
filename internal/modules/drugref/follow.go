package drugref

import (
	"cmp"
	"fmt"
	"maps"
	"slices"
)

// Moves is what now leads to another ingredient than in the pack the shop has. Nothing in it is
// wrong, but rules that the shop accepted, or products that it matched by name, may now lead to
// another drug, so the shop has to hear of it.
type Moves struct {
	Merges []Merge
	Names  []NameMove
}

// Merge says that a number the shop already has now belongs to another main number.
type Merge struct{ ID, Was, Now string }

// NameMove says that a name left the ingredient Was and now belongs to Now, both of them main
// numbers. Name is as the new pack writes it. A name that only followed a merge is not here.
type NameMove struct{ Name, Was, Now string }

// follows checks what may never happen between two versions of the register, one after the other or
// further apart. The builder and the reader both use it. before is nil when there was none.
func (p *Pack) follows(before *Pack) error {
	if before == nil {
		before = &Pack{}
	}
	declared := map[Change]bool{}
	withdrawn := map[string]bool{}
	for _, c := range p.Changes {
		declared[c] = true
		withdrawn[c.ID] = withdrawn[c.ID] || c.Kind == Withdrawn
	}
	for _, c := range before.Changes {
		if !declared[c] {
			return fmt.Errorf("รายการเปลี่ยนของ %s ในรุ่น %d ถูกแก้หรือลบ", c.ID, c.Version)
		}
		delete(declared, c)
	}
	had := before.numbers()
	for _, c := range p.Changes {
		if !declared[c] {
			continue
		}
		if c.Version <= before.Version {
			return fmt.Errorf("%s ประกาศย้อนหลังในรุ่น %d ซึ่งออกไปแล้ว", c.ID, c.Version)
		}
		// Further on it may have come and gone in between.
		if c.Kind == Withdrawn && c.Version == before.Version+1 && !had[c.ID] {
			return fmt.Errorf("ถอน %s ไม่ได้ เพราะไม่มีในรุ่นก่อน", c.ID)
		}
	}
	has := p.numbers()
	for _, id := range before.order() {
		if !has[id] && !withdrawn[id] {
			return fmt.Errorf("%s หายไปโดยไม่ประกาศว่าถอนใน %s", id, changesFile)
		}
	}
	return p.keepsMeaning(before)
}

// keepsMeaning refuses a number that now stands for something else. A program cannot tell a
// corrected spelling from another ingredient, so a name that was given out does not change.
func (p *Pack) keepsMeaning(before *Pack) error {
	ingredients := map[string]Ingredient{}
	for _, i := range p.Ingredients {
		ingredients[i.ID] = i
	}
	aliases := map[string]Alias{}
	for _, a := range p.Aliases {
		aliases[a.ID] = a
	}
	for _, was := range before.Ingredients {
		now, ok := ingredients[was.ID]
		if !ok { // withdrawn
			// A duplicate stays as a sign to its main number (ADR 0025).
			if _, still := ingredients[was.MergedInto]; still {
				return fmt.Errorf("ถอน %s ไม่ได้ เพราะเป็นเลขซ้ำที่ชี้ไป %s ซึ่งยังมีอยู่", was.ID, was.MergedInto)
			}
			continue
		}
		if was.NameEN != "" && now.NameEN != was.NameEN || was.NameTH != "" && now.NameTH != was.NameTH {
			return fmt.Errorf("%s เปลี่ยนชื่อ เลขที่ออกแล้วต้องเป็นตัวยาเดิม ถ้าเป็นชื่อเรียกอื่นให้เพิ่มใน %s ถ้าเป็นตัวยาอื่นให้ออกเลขใหม่", was.ID, aliasesFile)
		}
		// The main number may turn out to be a duplicate itself.
		if was.MergedInto != "" && now.MergedInto != was.MergedInto && (now.MergedInto == "" || ingredients[was.MergedInto].MergedInto != now.MergedInto) {
			return fmt.Errorf("%s เคยชี้ไป %s เปลี่ยนไปที่อื่นไม่ได้", was.ID, was.MergedInto)
		}
	}
	for _, was := range before.Aliases {
		if now, ok := aliases[was.ID]; ok && (now.IngredientID != was.IngredientID || now.Name != was.Name) {
			return fmt.Errorf("%s เปลี่ยนชื่อหรือตัวยา ให้ถอนแล้วออกเลขใหม่", was.ID)
		}
	}
	return nil
}

// moves compares two packs that passed check.
func (p *Pack) moves(before *Pack) (Moves, error) {
	var found Moves
	if before == nil {
		return found, nil
	}
	now := map[string]string{}
	for _, i := range p.Ingredients {
		now[i.ID] = cmp.Or(i.MergedInto, i.ID)
	}
	for _, i := range before.Ingredients {
		if was := cmp.Or(i.MergedInto, i.ID); now[i.ID] != "" && now[i.ID] != was {
			found.Merges = append(found.Merges, Merge{i.ID, was, now[i.ID]})
		}
	}
	had, err := before.names()
	if err != nil {
		return Moves{}, err
	}
	has, err := p.names()
	if err != nil {
		return Moves{}, err
	}
	for _, form := range slices.Sorted(maps.Keys(had)) {
		if was, is := had[form].by, has[form].by; is != "" && is != now[was] {
			found.Names = append(found.Names, NameMove{has[form].name, was, is})
		}
	}
	return found, nil
}

// version is 0 when there is no pack.
func (p *Pack) version() int {
	if p == nil {
		return 0
	}
	return p.Version
}

// order lists the numbers of all rows with content.
func (p *Pack) order() (ids []string) {
	for _, i := range p.Ingredients {
		ids = append(ids, i.ID)
	}
	for _, a := range p.Aliases {
		ids = append(ids, a.ID)
	}
	return ids
}

func (p *Pack) numbers() map[string]bool {
	set := map[string]bool{}
	for _, id := range p.order() {
		set[id] = true
	}
	return set
}
