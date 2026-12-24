package drugref

import (
	"archive/zip"
	"bytes"
	"cmp"
	"encoding/csv"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"reflect"
	"slices"
	"strconv"
)

const packFile = "pack.json"

// BuildPack makes the zip and latest.json from drug-content/. previous is the pack that shops
// have now, and nil only for version 1. The same input gives the same bytes.
func BuildPack(source fs.FS, previous []byte) (file, latest []byte, err error) {
	p, err := readSource(source)
	if err != nil {
		return nil, nil, err
	}
	if err := p.complete(); err != nil {
		return nil, nil, err
	}
	before := &Pack{}
	if previous != nil {
		if before, err = ReadPack(previous, Release{}, nil); err != nil {
			return nil, nil, fmt.Errorf("แพ็กเกจก่อนหน้า: %w", err)
		}
	}
	if err := p.follows(before); err != nil {
		return nil, nil, err
	}

	p.sort()
	files, err := p.files()
	if err != nil {
		return nil, nil, err
	}
	if file, err = pack(files, p.Version); err != nil {
		return nil, nil, err
	}
	p.Release = Release{Version: p.Version, Format: Format, File: fileName(p.Version), SHA256: checksum(file)}
	if latest, err = json.Marshal(p.Release); err != nil {
		return nil, nil, err
	}
	// A shop must be able to read it, and get exactly what was written here.
	announced, err := ParseLatest(latest)
	if err != nil {
		return nil, nil, fmt.Errorf("อ่าน latest.json ที่สร้างไม่ได้: %w", err)
	}
	back, err := ReadPack(file, before.Release, &announced)
	if err != nil {
		return nil, nil, fmt.Errorf("อ่านแพ็กเกจที่สร้างไม่ได้: %w", err)
	}
	if !reflect.DeepEqual(back, p) {
		return nil, nil, errors.New("แพ็กเกจที่สร้างอ่านกลับได้ไม่ตรงกับต้นฉบับ")
	}
	return file, append(latest, '\n'), nil
}

// readSource reads drug-content/. It may still be empty.
func readSource(source fs.FS) (*Pack, error) {
	list, err := fs.ReadDir(source, ".")
	if err != nil {
		return nil, err
	}
	files := map[string][]byte{}
	for _, f := range list {
		name := f.Name()
		if name == "README.md" {
			continue
		}
		if columns[name] == nil && name != packFile || !f.Type().IsRegular() {
			return nil, fmt.Errorf("ไม่รู้จัก %s ใน drug-content", name)
		}
		if files[name], err = fs.ReadFile(source, name); err != nil {
			return nil, err
		}
	}
	var about struct {
		Format  int `json:"format"`
		Version int `json:"version"`
	}
	if err := json.Unmarshal(files[packFile], &about, json.RejectUnknownMembers(true)); err != nil {
		return nil, fmt.Errorf("%s: %w", packFile, err)
	}
	if about.Format != Format {
		return nil, fmt.Errorf("%s: format ต้องเป็น %d", packFile, Format)
	}
	if about.Version < 1 {
		return nil, fmt.Errorf("%s: version ต้องเริ่มที่ 1", packFile)
	}
	p, err := parse(files)
	if err != nil {
		return nil, err
	}
	p.Version = about.Version
	return p, p.check()
}

// follows checks what may never happen between one version and the next.
func (p *Pack) follows(before *Pack) error {
	// With an older pack than the last one, rows that came in between could go without a word.
	if p.Version != before.Version+1 {
		return fmt.Errorf("รุ่น %d ต้องสร้างต่อจากรุ่น %d แต่ได้รุ่น %d (0 = ไม่ได้ให้มา) · เฉพาะรุ่น 1 ที่ไม่มีรุ่นก่อนหน้า", p.Version, p.Version-1, before.Version)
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
		if c.Version != p.Version {
			return fmt.Errorf("%s ประกาศใหม่ในรุ่น %d ต้องเป็นรุ่น %d", c.ID, c.Version, p.Version)
		}
		if c.Kind == Withdrawn && !had[c.ID] {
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
		if !ok {
			continue // withdrawn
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

func (p *Pack) sort() {
	slices.SortFunc(p.Ingredients, func(a, b Ingredient) int { return cmp.Compare(a.ID, b.ID) })
	slices.SortFunc(p.Aliases, func(a, b Alias) int { return cmp.Compare(a.ID, b.ID) })
	slices.SortFunc(p.Changes, func(a, b Change) int {
		return cmp.Or(cmp.Compare(a.Version, b.Version), cmp.Compare(a.ID, b.ID), cmp.Compare(a.Kind, b.Kind))
	})
}

func (p *Pack) files() (map[string][]byte, error) {
	table := map[string][][]string{}
	for name, header := range columns {
		table[name] = [][]string{header}
	}
	add := func(name string, cells ...string) { table[name] = append(table[name], cells) }
	for _, i := range p.Ingredients {
		add(ingredientsFile, i.ID, i.NameEN, i.NameTH, i.MergedInto, i.Source)
	}
	for _, a := range p.Aliases {
		add(aliasesFile, a.ID, a.IngredientID, a.Name, a.Source)
	}
	for _, c := range p.Changes {
		add(changesFile, strconv.Itoa(c.Version), c.ID, c.Kind, c.Reason)
	}
	files := map[string][]byte{}
	for name, rows := range table {
		var out bytes.Buffer
		if err := csv.NewWriter(&out).WriteAll(rows); err != nil {
			return nil, err
		}
		files[name] = out.Bytes()
	}
	return files, nil
}

// pack writes the zip without times or anything else that differs between two runs.
func pack(files map[string][]byte, version int) ([]byte, error) {
	m := manifest{Format: Format, Version: version, Files: map[string]string{}}
	names := []string{}
	for name, data := range files {
		m.Files[name] = checksum(data)
		names = append(names, name)
	}
	slices.Sort(names)
	about, err := json.Marshal(m, json.Deterministic(true))
	if err != nil {
		return nil, err
	}
	files[manifestFile] = about

	var out bytes.Buffer
	w := zip.NewWriter(&out)
	for _, name := range append([]string{manifestFile}, names...) {
		f, err := w.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Deflate})
		if err != nil {
			return nil, err
		}
		if _, err := f.Write(files[name]); err != nil {
			return nil, err
		}
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
