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

// BuildPack makes the zip and latest.json from drug-content/. previous and published are the zip and
// the latest.json that shops get now, both nil only for version 1. The same input gives the same bytes.
func BuildPack(source fs.FS, previous, published []byte) (file, latest []byte, err error) {
	p, err := readSource(source)
	if err != nil {
		return nil, nil, err
	}
	if err := p.complete(); err != nil {
		return nil, nil, err
	}
	var before *Pack
	if previous != nil || published != nil {
		// Shows only that the two files belong together. Whoever runs this takes both from the page
		// that shops use: a draft with the right number would hide rows that only the real one has.
		says, err := ParseLatest(published)
		if err != nil {
			return nil, nil, fmt.Errorf("ที่แจกอยู่: %w", err)
		}
		if before, _, err = ReadPack(previous, nil, &says); err != nil {
			return nil, nil, fmt.Errorf("แพ็กเกจก่อนหน้า: %w", err)
		}
	}
	// With an older pack than the last one, rows that came in between could go without a word.
	if had := before.version(); p.Version != had+1 {
		return nil, nil, fmt.Errorf("รุ่น %d ต้องสร้างต่อจากรุ่น %d แต่ได้รุ่น %d (0 = ไม่ได้ให้มา) · เฉพาะรุ่น 1 ที่ไม่มีรุ่นก่อนหน้า", p.Version, p.Version-1, had)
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
	back, _, err := ReadPack(file, before, &announced)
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
	if !isVersion(about.Version) {
		return nil, fmt.Errorf("%s: version ต้องเป็น 1 ถึง %d", packFile, maxVersion)
	}
	p, err := parse(files)
	if err != nil {
		return nil, err
	}
	p.Version = about.Version
	return p, p.check()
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
