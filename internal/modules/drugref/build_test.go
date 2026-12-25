package drugref

import (
	"archive/zip"
	"bytes"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
	"unicode"
)

// Every name in these tests is made up.
const (
	ingredients = "id,name_en,name_th,merged_into,source\n" +
		"ING-00001,Made-up A,ตัวยาสมมติ ก,,เอกสารสมมติ 1\n" +
		"ING-00002,Made-up B,,,เอกสารสมมติ 1\n" +
		"ING-00003,Made-up B again,,ING-00002,เอกสารสมมติ 2\n"
	aliases = "id,ingredient_id,name,source\n" +
		"ALI-00001,ING-00001,\"Made-up A, other name\",https://example.org/1234567\n" +
		"ALI-00002,ING-00002,ชื่ออื่นสมมติ ข,เอกสารสมมติ 2\n"
	noChanges = "version,id,change,reason\n"
	withdrawn = "2,ALI-00002,withdrawn,เหตุผลสมมติ\n"
)

// named is a row of ingredients.csv with the name in the column of its language.
func named(number int, name string) string {
	if strings.ContainsFunc(name, func(r rune) bool { return unicode.Is(unicode.Thai, r) }) {
		return fmt.Sprintf("ING-%05d,,\"%s\",,x\n", number, name)
	}
	return fmt.Sprintf("ING-%05d,\"%s\",,,x\n", number, name)
}

// source is a drug-content folder. An empty text leaves the usual file.
func source(version, ingredientsCSV, aliasesCSV, changesCSV string) fstest.MapFS {
	or := func(text, usual string) *fstest.MapFile {
		if text == "" {
			text = usual
		}
		return &fstest.MapFile{Data: []byte(text)}
	}
	return fstest.MapFS{
		"README.md":       {Data: []byte("read me")},
		"pack.json":       {Data: []byte(`{"format": 1, "version": ` + version + `}`)},
		"ingredients.csv": or(ingredientsCSV, ingredients),
		"aliases.csv":     or(aliasesCSV, aliases),
		"changes.csv":     or(changesCSV, noChanges),
	}
}

// announcement is the latest.json that goes with a pack, also with a damaged one.
func announcement(file []byte) []byte {
	if file == nil {
		return nil
	}
	version := 1
	if z, err := zip.NewReader(bytes.NewReader(file), int64(len(file))); err == nil {
		if m, err := readManifest(z); err == nil {
			version = m.Version
		}
	}
	return fmt.Appendf(nil, `{"version":%d,"format":1,"file":"drug-content-%d.zip","sha256":"%s"}`, version, version, sum(file))
}

func build(t *testing.T, previous []byte, from fstest.MapFS) []byte {
	t.Helper()
	file, _, err := BuildPack(from, previous, announcement(previous))
	if err != nil {
		t.Fatal(err)
	}
	return file
}

func read(t *testing.T, file []byte) *Pack {
	t.Helper()
	p, _, err := ReadPack(file, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// notBuilt expects a refusal that says want, and no part of a pack.
func notBuilt(t *testing.T, previous []byte, from fstest.MapFS, want string) {
	t.Helper()
	file, latest, err := BuildPack(from, previous, announcement(previous))
	if err == nil || !strings.Contains(err.Error(), want) {
		t.Fatalf("want an error with %q, got %v", want, err)
	}
	if file != nil || latest != nil {
		t.Fatal("a refused build gave files")
	}
}

func TestBuild(t *testing.T) {
	first, latest, err := BuildPack(source("1", "", "", ""), nil, nil)
	if err != nil {
		t.Fatal("OPS-06/S1", err)
	}

	t.Run("OPS-06/S1 whole content comes back", func(t *testing.T) {
		says, err := ParseLatest(latest)
		if err != nil {
			t.Fatal(err)
		}
		p, _, err := ReadPack(first, nil, &says)
		if err != nil {
			t.Fatal(err)
		}
		if says.Version != 1 || says.Format != 1 || says.File != "drug-content-1.zip" || says != p.Release {
			t.Errorf("latest.json says %+v, the pack %+v", says, p.Release)
		}
		if len(p.Ingredients) != 3 || len(p.Aliases) != 2 || len(p.Changes) != 0 {
			t.Fatalf("got %+v", p)
		}
		if want := (Ingredient{"ING-00001", "Made-up A", "ตัวยาสมมติ ก", "", "เอกสารสมมติ 1"}); p.Ingredients[0] != want {
			t.Errorf("got %+v", p.Ingredients[0])
		}
		if p.Ingredients[2].MergedInto != "ING-00002" {
			t.Errorf("got %+v", p.Ingredients[2])
		}
		if want := (Alias{"ALI-00001", "ING-00001", "Made-up A, other name", "https://example.org/1234567"}); p.Aliases[0] != want {
			t.Errorf("got %+v", p.Aliases[0])
		}
	})

	lines := strings.SplitAfter(ingredients, "\n")
	for name, from := range map[string]fstest.MapFS{
		"again":         source("1", "", "", ""),
		"other order":   source("1", lines[0]+lines[3]+lines[1]+lines[2], "", ""),
		"windows lines": source("1", strings.ReplaceAll(ingredients, "\n", "\r\n"), strings.ReplaceAll(aliases, "\n", "\r\n"), "version,id,change,reason\r\n"),
	} {
		t.Run("OPS-06/S1 same bytes "+name, func(t *testing.T) {
			file, said, err := BuildPack(from, nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(file, first) || !bytes.Equal(said, latest) {
				t.Error("the files differ")
			}
		})
	}

	t.Run("OPS-06/S1 says nothing about when it was made", func(t *testing.T) {
		z, err := zip.NewReader(bytes.NewReader(first), int64(len(first)))
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range z.File {
			if f.Modified.Year() >= 1980 || len(f.Extra) > 0 {
				t.Errorf("%s has a time", f.Name)
			}
		}
	})

	fewer := strings.SplitAfterN(aliases, "\n", 3)
	t.Run("OPS-06/S2 a row is gone", func(t *testing.T) {
		notBuilt(t, first, source("2", "", fewer[0]+fewer[1], ""), "ALI-00002")
		notBuilt(t, first, source("2", lines[0]+lines[1]+lines[2], "", ""), "ING-00003")
	})
	t.Run("OPS-06/S2 withdrawn with a reason", func(t *testing.T) {
		second := build(t, first, source("2", "", fewer[0]+fewer[1], noChanges+withdrawn))
		third := build(t, second, source("3", "", fewer[0]+fewer[1], noChanges+withdrawn))
		want := Change{2, "ALI-00002", Withdrawn, "เหตุผลสมมติ"}
		if p := read(t, third); len(p.Aliases) != 1 || len(p.Changes) != 1 || p.Changes[0] != want {
			t.Errorf("got %+v", p)
		}
	})
	t.Run("OPS-06/S2 withdrawn urgently", func(t *testing.T) {
		both := noChanges + withdrawn + "2,ALI-00002,urgent,ด่วนสมมติ\n"
		second := build(t, first, source("2", "", fewer[0]+fewer[1], both))
		if p := read(t, second); !slices.Equal(p.Changes, []Change{{2, "ALI-00002", Urgent, "ด่วนสมมติ"}, {2, "ALI-00002", Withdrawn, "เหตุผลสมมติ"}}) {
			t.Errorf("got %+v", p.Changes)
		}
		// Known to be urgent only later.
		build(t, second, source("3", "", fewer[0]+fewer[1], both+"3,ALI-00002,urgent,ด่วนสมมติ\n"))
	})
	t.Run("OPS-06/S2 no reason", func(t *testing.T) {
		notBuilt(t, first, source("2", "", fewer[0]+fewer[1], noChanges+"2,ALI-00002,withdrawn,\n"), "reason")
	})
	t.Run("OPS-06/S2 withdrawn but still there", func(t *testing.T) {
		notBuilt(t, first, source("2", "", "", noChanges+withdrawn), "ALI-00002")
	})
	t.Run("OPS-06/S2 withdrawn but never given out", func(t *testing.T) {
		notBuilt(t, first, source("2", "", "", noChanges+"2,ALI-00009,withdrawn,เหตุผลสมมติ\n"), "ALI-00009")
	})

	second := build(t, first, source("2", "", fewer[0]+fewer[1], noChanges+withdrawn))
	for _, c := range []struct {
		name                          string
		ingredients, aliases, changes string
		want                          string
	}{
		{"number twice", ingredients + "ING-00002,Made-up C,,,เอกสารสมมติ\n", fewer[0] + fewer[1], noChanges + withdrawn, "ING-00002"},
		{"withdrawn number comes back", "", "", noChanges + withdrawn, "ALI-00002"},
		{"withdrawn number for something else", "", fewer[0] + fewer[1] + "ALI-00002,ING-00001,Made-up new,เอกสารสมมติ\n", noChanges + withdrawn, "ใช้ใหม่ไม่ได้"},
		{"a change taken away", "", fewer[0] + fewer[1], noChanges, "ALI-00002"},
		{"duplicate moved to another ingredient", strings.Replace(ingredients, "ING-00002,เอกสารสมมติ 2", "ING-00001,เอกสารสมมติ 2", 1), fewer[0] + fewer[1], noChanges + withdrawn, "ING-00003"},
		{"duplicate withdrawn", lines[0] + lines[1] + lines[2], fewer[0] + fewer[1], noChanges + withdrawn + "3,ING-00003,withdrawn,เหตุผลสมมติ\n", "ING-00002"},
		{"another English name", strings.Replace(ingredients, "Made-up A", "Made-up Z", 1), fewer[0] + fewer[1], noChanges + withdrawn, "ING-00001"},
		{"another Thai name", strings.Replace(ingredients, "ตัวยาสมมติ ก", "ตัวยาสมมติ ฮ", 1), fewer[0] + fewer[1], noChanges + withdrawn, "ING-00001"},
		{"names switched", lines[0] + "ING-00001,Made-up B,,,x\nING-00002,Made-up A,ตัวยาสมมติ ก,,x\n" + lines[3], fewer[0] + fewer[1], noChanges + withdrawn, "ING-00001"},
		{"a name is lost", strings.Replace(ingredients, "ตัวยาสมมติ ก", "", 1), fewer[0] + fewer[1], noChanges + withdrawn, "ING-00001"},
		{"no longer the same ingredient", strings.Replace(ingredients, "ING-00002,เอกสารสมมติ 2", ",เอกสารสมมติ 2", 1), fewer[0] + fewer[1], noChanges + withdrawn, "ING-00003"},
		{"other name for another ingredient", "", strings.Replace(fewer[0]+fewer[1], "ING-00001", "ING-00002", 1), noChanges + withdrawn, "ALI-00001"},
		{"other name becomes another name", "", strings.Replace(fewer[0]+fewer[1], "other name", "new name", 1), noChanges + withdrawn, "ALI-00001"},
		{"reason rewritten", "", fewer[0] + fewer[1], noChanges + "2,ALI-00002,withdrawn,เหตุผลใหม่\n", "ALI-00002"},
		{"change for an earlier version", "", fewer[0] + fewer[1], noChanges + withdrawn + "2,ING-00001,urgent,เหตุผลสมมติ\n", "ING-00001"},
		{"change for a later version", "", fewer[0] + fewer[1], noChanges + withdrawn + "4,ING-00001,urgent,เหตุผลสมมติ\n", "4"},
	} {
		t.Run("OPS-06/S3 "+c.name, func(t *testing.T) {
			notBuilt(t, second, source("3", c.ingredients, c.aliases, c.changes), c.want)
		})
	}
	t.Run("OPS-06/S3 what may change", func(t *testing.T) {
		// A Thai name that was unknown, a better source, and a main number that turns out to be a duplicate too.
		now := lines[0] + "ING-00001,Made-up A,ตัวยาสมมติ ก,,เอกสารสมมติ 9\n" +
			"ING-00002,Made-up B,ตัวยาสมมติ ข,ING-00004,เอกสารสมมติ 1\n" +
			"ING-00003,Made-up B again,,ING-00004,เอกสารสมมติ 2\n" +
			"ING-00004,Made-up B main,,,เอกสารสมมติ 3\n"
		build(t, second, source("3", now, fewer[0]+fewer[1], noChanges+withdrawn+"3,ING-00002,urgent,เหตุผลสมมติ\n"))
	})

	t.Run("OPS-06/S6 no earlier pack", func(t *testing.T) { notBuilt(t, nil, source("2", "", "", ""), "รุ่น 1") })
	t.Run("OPS-06/S6 same version again", func(t *testing.T) { notBuilt(t, first, source("1", "", "", ""), "รุ่น 1") })
	t.Run("OPS-06/S6 one was left out", func(t *testing.T) { notBuilt(t, first, source("3", "", "", ""), "รุ่น 1") })
	t.Run("OPS-06/S6 damaged earlier pack", func(t *testing.T) {
		notBuilt(t, first[:len(first)-9], source("2", "", "", ""), "แพ็กเกจก่อนหน้า")
	})
	t.Run("OPS-06/S6 not the pack that was given out", func(t *testing.T) {
		// A draft of version 1 without a row that shops have.
		draft := build(t, nil, source("1", "", fewer[0]+fewer[1], ""))
		if _, _, err := BuildPack(source("2", "", fewer[0]+fewer[1], ""), draft, latest); err == nil || !strings.Contains(err.Error(), "SHA-256") {
			t.Errorf("got %v", err)
		}
		if _, _, err := BuildPack(source("3", "", "", ""), build(t, first, source("2", "", "", "")), latest); err == nil {
			t.Error("built on another version than the one given out")
		}
	})
	t.Run("OPS-06/S6 one of the two files that were given out", func(t *testing.T) {
		if _, _, err := BuildPack(source("2", "", "", ""), first, nil); err == nil || !strings.Contains(err.Error(), "ที่แจกอยู่") {
			t.Errorf("got %v", err)
		}
		if _, _, err := BuildPack(source("2", "", "", ""), nil, latest); err == nil {
			t.Error("built without the earlier pack")
		}
	})
	t.Run("OPS-06/S6 withdrawn in the first", func(t *testing.T) {
		notBuilt(t, nil, source("1", "", "", noChanges+"1,ALI-00009,withdrawn,เหตุผลสมมติ\n"), "ALI-00009")
	})
}

// What is wrong in itself is refused by the builder, and by the reader when somebody else made the pack.
func TestWrongContent(t *testing.T) {
	good := build(t, nil, source("1", "", "", ""))
	code, barcode := strings.Repeat("1", 7), strings.Repeat("9", 13) // not real codes, and not written out
	for _, c := range []struct{ name, file, content, want string }{
		{"OPS-06/S3 new number twice", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,เอกสารสมมติ\nALI-00003,ING-00002,Made-up Y,เอกสารสมมติ\n", "ALI-00003"},
		{"OPS-06/S3 new ingredient twice", "ingredients.csv", ingredients + "ING-00004,Made-up X,,,เอกสารสมมติ\nING-00004,Made-up Y,,,เอกสารสมมติ\n", "ING-00004"},
		{"OPS-06/S4 other name of nothing", "aliases.csv", aliases + "ALI-00003,ING-00009,Made-up X,เอกสารสมมติ\n", "ING-00009"},
		{"OPS-06/S4 duplicate of nothing", "ingredients.csv", ingredients + "ING-00004,Made-up X,,ING-00009,เอกสารสมมติ\n", "ING-00009"},
		{"OPS-06/S4 duplicate of itself", "ingredients.csv", ingredients + "ING-00004,Made-up X,,ING-00004,เอกสารสมมติ\n", "ING-00004"},
		{"OPS-06/S4 duplicate of a duplicate", "ingredients.csv", ingredients + "ING-00004,Made-up X,,ING-00003,เอกสารสมมติ\n", "ING-00003"},
		{"OPS-06/S4 one name for two", "aliases.csv", aliases + "ALI-00003,ING-00001,made-up  b,เอกสารสมมติ\n", "ING-00002"},
		{"OPS-06/S4 change of nothing", "changes.csv", noChanges + "1,ING-00009,urgent,เหตุผลสมมติ\n", "ING-00009"},
		{"OPS-06/S4 change nobody knows", "changes.csv", noChanges + "1,ING-00001,better,เหตุผลสมมติ\n", "change"},
		{"OPS-06/S4 same change twice", "changes.csv", noChanges + strings.Repeat("1,ING-00001,urgent,เหตุผลสมมติ\n", 2), "ING-00001"},
		{"OPS-06/S4 change of a version to come", "changes.csv", noChanges + "2,ING-00001,urgent,เหตุผลสมมติ\n", "ING-00001"},
		{"OPS-06/S4 one Thai name for two", "ingredients.csv", ingredients + "ING-00004,Made-up X,ตัวยาสมมติ ก,,เอกสารสมมติ\n", "ING-00004"},
		{"OPS-06/S4 one English name for two", "ingredients.csv", ingredients + "ING-00004,MADE-UP A,,,เอกสารสมมติ\n", "ING-00004"},
		{"OPS-06/S4 one name for two, written another way", "ingredients.csv", ingredients + "ING-00004,Máde-Up  Ä,,,เอกสารสมมติ\n", "ING-00001 และ ING-00004"},
		{"OPS-06/S4 number zero", "aliases.csv", aliases + "ALI-00000,ING-00001,Made-up X,เอกสารสมมติ\n", "id"},
		{"OPS-06/S4 number of another list", "aliases.csv", aliases + "ING-00004,ING-00001,Made-up X,เอกสารสมมติ\n", "id"},
		{"OPS-06/S4 number written another way", "ingredients.csv", ingredients + "ING-4,Made-up X,,,เอกสารสมมติ\n", "id"},
		{"OPS-06/S4 names in each other's column", "ingredients.csv", ingredients + "ING-00004,ตัวยาสมมติ ข,Made-up X,,เอกสารสมมติ\n", "name_en: มีอักษรไทย"},
		{"OPS-06/S4 Thai letter in the English name", "ingredients.csv", ingredients + "ING-00004,Made-up ก,,,เอกสารสมมติ\n", "name_en: มีอักษรไทย"},
		{"OPS-06/S4 Thai name without a Thai letter", "ingredients.csv", ingredients + "ING-00004,,Made-up X,,เอกสารสมมติ\n", "name_th: ไม่มีอักษรไทย"},
		{"OPS-06/S4 no name", "ingredients.csv", ingredients + "ING-00004,,,,เอกสารสมมติ\n", "ING-00004"},

		{"OPS-06/S5 code in a name", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up " + code + ",เอกสารสมมติ\n", "name"},
		{"OPS-06/S5 barcode in a source", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,กล่อง " + barcode + "\n", "source"},
		{"OPS-06/S5 more Thai digits than an article has", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,PMID " + barcode[:8] + strings.Repeat("๑", 4) + "\n", "source"},
		{"OPS-06/S5 Thai digits", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up " + strings.Repeat("๑", 7) + ",เอกสารสมมติ\n", "name"},
		{"OPS-06/S5 code in a reason", "changes.csv", noChanges + "1,ING-00001,urgent," + code + "\n", "reason"},
		{"OPS-06/S5 code after a number of the project", "changes.csv", noChanges + "1,ING-00001,urgent,ซ้ำกับ ALI-00002 " + code + "\n", "reason"},
		{"OPS-06/S5 code stuck to a number of the project", "changes.csv", noChanges + "1,ING-00001,urgent,ALI-00002" + code + "\n", "reason"},
		{"OPS-06/S5 more digits than a number of the project has", "changes.csv", noChanges + "1,ING-00001,urgent,ALI-00002" + code[:4] + "\n", "reason"},
		{"OPS-06/S5 shorter barcode as an article", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,PMID " + barcode[:12] + "\n", "source"},
		{"OPS-06/S5 Thai digits stuck to a number of the project", "changes.csv", noChanges + "1,ING-00001,urgent,ALI-00002" + strings.Repeat("๑", 7) + "\n", "reason"},
		{"OPS-06/S5 barcode as an article", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,PMID " + barcode + "\n", "source"},
		{"OPS-06/S5 number of the project in a name", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up ING-00002,เอกสารสมมติ\n", "name"},
		{"OPS-06/S5 code with commas in a name", "aliases.csv", aliases + "ALI-00003,ING-00001,\"Made-up 1,111,111\",เอกสารสมมติ\n", "name: มีเลขยาว"},
		{"OPS-06/S5 code with commas in a source", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,\"กล่อง 1,111,111\"\n", "source: มีเลขยาว"},
		{"OPS-06/S5 code with commas in a reason", "changes.csv", noChanges + "1,ING-00001,urgent,\"ดู 11,111,111\"\n", "reason: มีเลขยาว"},
		{"OPS-06/S5 code of full width with commas", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,กล่อง １，１１１，１１１\n", "source: มีเลขยาว"},
		{"OPS-06/S5 code with commas one above a quantity", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,\"กล่อง 1,000,001\"\n", "source: มีเลขยาว"},
		{"OPS-06/S5 code with commas that ends in two zeros", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,\"กล่อง 1,111,100\"\n", "source: มีเลขยาว"},
		{"OPS-06/S5 code with commas after a quantity", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,\"12,345 กล่อง 1,111,111\"\n", "source: มีเลขยาว"},
		{"OPS-06/S5 longer code with commas", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,\"กล่อง 111,111,111,111\"\n", "source: มีเลขยาว"},
		{"OPS-06/S5 code of Thai digits with commas", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,\"กล่อง ๑,๑๑๑,๑๑๑\"\n", "source: มีเลขยาว"},
		{"OPS-06/S5 code of another script with commas", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,\"กล่อง १,१११,१११\"\n", "source: มีเลขยาว"},
		{"OPS-06/S5 five digits of another script", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,\"กล่อง १२३४५\"\n", "source: มีเลขยาว"},
		{"OPS-06/S5 five digits", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,\"กล่อง 11111\"\n", "source: มีเลขยาว"},
		{"OPS-06/S5 article with one digit too many", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,PMID " + strings.Repeat("9", 9) + "\n", "source: มีเลขยาว"},
		{"OPS-06/S5 article of full width", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,ＰＭＩＤ " + strings.Repeat("９", 7) + "\n", "source: มีเลขยาว"},
		{"OPS-06/S5 article with digits of full width", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,PMID " + strings.Repeat("９", 7) + "\n", "source: มีเลขยาว"},
		{"OPS-06/S5 no source", "ingredients.csv", ingredients + "ING-00004,Made-up X,,,\n", "source"},
		{"OPS-06/S5 column nobody knows", "aliases.csv", "id,ingredient_id,name,source,barcode\nALI-00001,ING-00001,Made-up X,เอกสารสมมติ,\n", "aliases.csv"},
		{"OPS-06/S5 other order of columns", "aliases.csv", "id,name,ingredient_id,source\n", "aliases.csv"},
		{"OPS-06/S5 no header", "aliases.csv", "\n", "aliases.csv"},
		{"OPS-06/S5 one cell too many", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,เอกสารสมมติ,1\n", "aliases.csv"},

		{"OPS-06/S8 change of a version above the limit", "changes.csv", noChanges + "10000,ING-00001,urgent,เหตุผลสมมติ\n", "version"},
		{"OPS-06/S9 long cell", "aliases.csv", aliases + "ALI-00003,ING-00001," + strings.Repeat("ก", 5000) + ",เอกสารสมมติ\n", "name"},
		{"OPS-06/S9 long reason", "changes.csv", noChanges + "1,ING-00001,urgent," + strings.Repeat("ก", 2001) + "\n", "reason"},
		{"OPS-06/S9 formula", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,=1+1\n", "ขึ้นต้นด้วย"},
		{"OPS-06/S9 formula of another kind", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,@สมมติ\n", "ขึ้นต้นด้วย"},
		{"OPS-06/S9 source that begins with plus", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,+1+1\n", "source: ขึ้นต้นด้วย"},
		{"OPS-06/S9 source that begins with minus", "ingredients.csv", ingredients + "ING-00004,Made-up X,,,-1+1\n", "source: ขึ้นต้นด้วย"},
		{"OPS-06/S9 reason that begins with plus", "changes.csv", noChanges + "1,ING-00001,urgent,+1+1\n", "reason: ขึ้นต้นด้วย"},
		{"OPS-06/S9 reason that begins with minus", "changes.csv", noChanges + "1,ING-00001,urgent,-สมมติ\n", "reason: ขึ้นต้นด้วย"},
		{"OPS-06/S9 source that begins with equals of full width", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,\uff1d1+1\n", "source: ขึ้นต้นด้วย"},
		{"OPS-06/S9 reason that begins with equals of full width", "changes.csv", noChanges + "1,ING-00001,urgent,\uff1d1+1\n", "reason: ขึ้นต้นด้วย"},
		{"OPS-06/S9 source that begins with at of full width", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,\uff201+1\n", "source: ขึ้นต้นด้วย"},
		{"OPS-06/S9 reason that begins with at of full width", "changes.csv", noChanges + "1,ING-00001,urgent,\uff201+1\n", "reason: ขึ้นต้นด้วย"},
		{"OPS-06/S9 source that begins with plus of full width", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,\uff0b1+1\n", "source: ขึ้นต้นด้วย"},
		{"OPS-06/S9 reason that begins with plus of full width", "changes.csv", noChanges + "1,ING-00001,urgent,\uff0b1+1\n", "reason: ขึ้นต้นด้วย"},
		{"OPS-06/S9 source that begins with minus of full width", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,\uff0d1+1\n", "source: ขึ้นต้นด้วย"},
		{"OPS-06/S9 reason that begins with minus of full width", "changes.csv", noChanges + "1,ING-00001,urgent,\uff0d1+1\n", "reason: ขึ้นต้นด้วย"},
		{"OPS-06/S9 not UTF-8", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up \xa1\xa2,เอกสารสมมติ\n", "UTF-8"},
		{"OPS-06/S9 UTF-16", "aliases.csv", "\xff\xfei\x00d\x00", "UTF-8"},
		{"OPS-06/S9 mark at the start", "aliases.csv", "\ufeff" + aliases, "BOM"},
		{"OPS-06/S9 hidden character", "aliases.csv", aliases + "ALI-00003,ING-00001,Made\u200b-up X,เอกสารสมมติ\n", "name"},
		{"OPS-06/S9 text that turns around", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up \u202eX,เอกสารสมมติ\n", "name"},
		{"OPS-06/S9 two lines in a cell", "aliases.csv", aliases + "ALI-00003,ING-00001,\"Made-up\nX\",เอกสารสมมติ\n", "บรรทัด 4"},
		{"OPS-06/S9 space at the end", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X ,เอกสารสมมติ\n", "name"},
		{"OPS-06/S9 open quote", "aliases.csv", aliases + "ALI-00003,ING-00001,\"Made-up X,เอกสารสมมติ\n", "aliases.csv"},
	} {
		t.Run(c.name, func(t *testing.T) {
			from := source("1", "", "", "")
			from[c.file] = &fstest.MapFile{Data: []byte(c.content)}
			notBuilt(t, nil, from, c.want)
			notRead(t, repack(t, good, func(files map[string][]byte) { files[c.file] = []byte(c.content) }), c.want)
		})
	}

	// Names have a list of their own. These can hold other scripts.
	for _, r := range "\u200b\u3164\u034f\ufe0f\u2800\u202e\u00ad\U0001d159\U00016fe4\t" {
		t.Run(fmt.Sprintf("OPS-06/S9 hidden U+%04X", r), func(t *testing.T) {
			text := "เอกสาร" + string(r) + "สมมติ"
			notBuilt(t, nil, source("1", ingredients+"ING-00004,Made-up X,,,"+text+"\n", "", ""), "source")
			notBuilt(t, nil, source("1", "", "", noChanges+"1,ING-00001,urgent,"+text+"\n"), "reason")
			notBuilt(t, nil, source("1", "", aliases+"ALI-00003,ING-00001,"+text+",x\n", ""), "name")
		})
	}

	// Which of them exist depends on how new the program is. A shop must not refuse what the project built.
	t.Run("OPS-06/S9 letters that Unicode has not given out yet", func(t *testing.T) {
		text := "เอกสาร\u0378\U0001fbff\U000323b0สมมติ"
		build(t, nil, source("1", ingredients+"ING-00004,Made-up X,,,"+text+"\n", "", noChanges+"1,ING-00001,urgent,"+text+"\n"))
	})
	for _, r := range "\x7f\u0085\ue000\U000f0000\U0010fffd\ufdd0\uffff\u2028" {
		t.Run(fmt.Sprintf("OPS-06/S9 not a letter U+%04X", r), func(t *testing.T) {
			notBuilt(t, nil, source("1", ingredients+"ING-00004,Made-up X,,,เอกสาร"+string(r)+"สมมติ\n", "", ""), "source: มีอักขระที่มองไม่เห็น")
		})
	}

	header := "id,name_en,name_th,merged_into,source\n"
	t.Run("OPS-06/S4 nothing in it", func(t *testing.T) {
		noAliases := "id,ingredient_id,name,source\n"
		notBuilt(t, nil, source("1", header, noAliases, ""), "ไม่มีตัวยาเลย")
		notRead(t, repack(t, good, func(files map[string][]byte) {
			files["ingredients.csv"], files["aliases.csv"] = []byte(header), []byte(noAliases)
		}), "ไม่มีตัวยาเลย")
	})
	t.Run("OPS-06/S4 duplicate with the name of its main number", func(t *testing.T) {
		build(t, nil, source("1", ingredients+"ING-00004,Made-up B,,ING-00002,เอกสารสมมติ\n", "", ""))
	})

	for _, text := range []string{
		"TMT รอบสมมติ", "จากTMT รอบสมมติ", "อ้างอิงTMT", "รายการยาTMTรอบสมมติ", "tmt2569", "TMTID สมมติ", "T.M.T.", "T M T", "สมมติ(TMT)",
		"Thai Medicines Terminology", "สมมติThai Medicine  Terminology", "สมสท", "จากสมสท.", "ตามสมสทรอบสมมติ", "ส.ม.ส.ท.", "จาก ส.ม.ส.ท", "รหัสยามาตรฐานไทย", "ตามรหัสยามาตรฐานของไทย",
		"TMTRF รอบสมมติ", "จากtmtrf", "TMTTPU", "TMTs", "TMTD made-up", "สมมติ/tmtgpu", "จากสำนักพัฒนามาตรฐานระบบข้อมูลสุขภาพไทย", "รหัสมาตรฐานยาไทย", "Thai Health Information Standards",
		"ＴＭＴ รอบสมมติ", "T\u2013M\u2013T", "T\u00a0M\u00a0T", "ｔ．ｍ．ｔ．", "Ｔｈａｉ　Ｍｅｄｉｃｉｎｅｓ Terminology", "https://www.this.or.th/x", "this.or.th", "ｔｈｉｓ．ｏｒ．ｔｈ",
	} {
		t.Run("OPS-06/S5 from TMT: "+text, func(t *testing.T) {
			for _, row := range []string{"ING-00004,Made-up X,,," + text, "ING-00004," + text + ",,,x", "ING-00004,," + text + ",,x"} {
				notBuilt(t, nil, source("1", ingredients+row+"\n", "", ""), "อ้าง TMT")
				notRead(t, repack(t, good, func(files map[string][]byte) { files["ingredients.csv"] = []byte(ingredients + row + "\n") }), "อ้าง TMT")
			}
		})
	}
	t.Run("OPS-06/S5 not from TMT", func(t *testing.T) {
		now := ingredients
		for i, name := range []string{"Made-up XTMT", "Atmtex made-up", "Made-up T-M-Test"} {
			now += fmt.Sprintf("ING-%05d,%s,,,x\n", 10+i, name)
		}
		build(t, nil, source("1", now, "", ""))
	})
	t.Run("OPS-06/S5 speaks of numbers of the project and of articles", func(t *testing.T) {
		article := strings.Repeat("9", 8)
		build(t, nil, source("1", ingredients+"ING-00004,Made-up X,,,ดูING-00001 และ (ALI-00001) PMID "+article+"\n", aliases,
			noChanges+"1,ING-00001,urgent,ซ้ำกับ ALI-00001/ALI-00002 ตามPMID "+article+" และ PMID 1\n"))
	})
	for _, text := range []string{
		"เอกสารสมมติ 2569", "เอกสารสมมติ พ.ศ. ๒๕๖๙", "2010-2015", "สมมติ 2569;12(3):123-130", "หน้า 1234-1245", "หน้า 1234\u20131245", "สมมติ 2019 12 123-130", "สมมติ 123 2567", "สมมติ ๒๕๖๙ ๑๒๓", "2026-12-25", "24/12/2569", "24 12 2569",
		"หน้า 123, 456", "ISSN 1234-5678", "https://doi.org/10.1000/123456789", "doi 10.1000/182", "ข้อ 1.2.3.4.5.6",
		"Made-up J 382 1234-1245", "ค.ศ. 1875 1880", "ตำราสมมติ 1890-1899 12", "2026-12-25 2026-12-26 2026-12-27", "ขนาด 100 200 300 mg", "ขนาด 100-200-300 mg", "พบในผู้ป่วย 12,345 ราย", "แก้ขนาดจาก 10,000 เป็น 5,000 หน่วย",
		"1111", "123,456", "999,999", "1,000,000 หน่วย", "12,345,000", "๑,๐๐๐,๐๐๐", "1,22,333,444", "1111,222,333", "1,234,56", "123, 456, 789", "1 ล้าน 234,567", "PMID 123", // the edges of the rule, and what its message says
		"111 1111", "1 111 111", "111-1111", "999-999-999-999-9", "1.111.111", "11/111/111", // not found, and the README says so
		"https://1this.or.th/x", "https://x-this.or.th/x", "https://xthis.or.th/x", "Made-up Tm tx", "ส.ม.ส.ทบ", "PMID 1111111 2567 123-130",
	} {
		t.Run("OPS-06/S5 not a code: "+text, func(t *testing.T) {
			build(t, nil, source("1", ingredients+"ING-00004,Made-up X,,,\""+text+"\"\n", "", noChanges+"1,ING-00001,urgent,\""+strings.ReplaceAll(text, "https://doi.org/10.1000/123456789", "x")+"\"\n"))
		})
	}
	t.Run("OPS-06/S5 says how to write it instead", func(t *testing.T) {
		notBuilt(t, nil, source("1", ingredients+"ING-00004,Made-up X,,,11111\n", "", ""), "จำนวนให้เขียนแบบ 20,000 หรือ 1 ล้าน 234,567")
		notBuilt(t, nil, source("1", "", "", noChanges+"1,ING-00001,urgent,11111\n"), "บทความให้เขียนแบบ PMID 123")
		// Nobody is told to write a name in another way than it is.
		notBuilt(t, nil, source("1", ingredients+"ING-00004,Made-up 11111,,,x\n", "", ""), "name_en: มีเลขยาวที่เหมือนรหัส TMT หรือบาร์โค้ด (ADR 0019) · ถ้าเลขเป็นส่วนของชื่อจริง ยังเขียนไม่ได้")
	})
	t.Run("OPS-06/S5 not a code in a name", func(t *testing.T) {
		now := ingredients
		for i, name := range []string{"1,2,3,4,5,6,7,8,9-Made", "Made 1,000,000", "1,2-3,4-5,6-Made", "Made 100 2000", "Made 2,500", "Made 1-2-3-4", "2,10,12-Made"} {
			now += named(10+i, name)
		}
		build(t, nil, source("1", now, "", ""))
	})
	for _, text := range []string{"PMID: ", "PMID:", "PMID", "PMID  ", "PMID-", "pmid ", "PMID 0", "XPMID ", "PMCID "} {
		t.Run("OPS-06/S5 article written as "+text, func(t *testing.T) {
			article := text + strings.Repeat("9", 7)
			notBuilt(t, nil, source("1", ingredients+"ING-00004,Made-up X,,,"+article+"\n", "", ""), "source")
			notBuilt(t, nil, source("1", "", "", noChanges+"1,ING-00001,urgent,"+article+"\n"), "reason")
		})
	}
	t.Run("OPS-06/S9 the longest row there may be", func(t *testing.T) {
		// Quotes are written twice, and the letters of the source take four bytes.
		name, text := strings.Repeat("ก", 300), strings.Repeat("𐌱", 1900)+strings.Repeat(`""`, 100)
		build(t, nil, source("1", ingredients+"ING-00004,"+strings.Repeat("é", 300)+","+name+",,\""+text+"\"\n", "", ""))
	})

	t.Run("OPS-06/S5 file nobody knows", func(t *testing.T) {
		from := source("1", "", "", "")
		from["list.csv"] = &fstest.MapFile{Data: []byte("id\n")}
		notBuilt(t, nil, from, "list.csv")
	})
	t.Run("OPS-06/S5 missing file", func(t *testing.T) {
		from := source("1", "", "", "")
		delete(from, "aliases.csv")
		notBuilt(t, nil, from, "aliases.csv")
	})
	t.Run("OPS-06/S8 version above the limit", func(t *testing.T) {
		notBuilt(t, nil, source("10000", "", "", ""), "9999")
	})
	t.Run("OPS-06/S5 other format", func(t *testing.T) {
		from := source("1", "", "", "")
		from["pack.json"] = &fstest.MapFile{Data: []byte(`{"format": 2, "version": 1}`)}
		notBuilt(t, nil, from, "format")
	})
}

// drug-content/ in this repository can always be read, also while it is empty.
func TestRepositoryContent(t *testing.T) {
	if _, err := readSource(os.DirFS("../../../drug-content")); err != nil {
		t.Error("OPS-06/S5", err)
	}
}
