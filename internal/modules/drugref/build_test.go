package drugref

import (
	"archive/zip"
	"bytes"
	"os"
	"strings"
	"testing"
	"testing/fstest"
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

func build(t *testing.T, previous []byte, from fstest.MapFS) []byte {
	t.Helper()
	file, _, err := BuildPack(from, previous)
	if err != nil {
		t.Fatal(err)
	}
	return file
}

func read(t *testing.T, file []byte) *Pack {
	t.Helper()
	p, err := ReadPack(file, Release{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// notBuilt expects a refusal that says want, and no part of a pack.
func notBuilt(t *testing.T, previous []byte, from fstest.MapFS, want string) {
	t.Helper()
	file, latest, err := BuildPack(from, previous)
	if err == nil || !strings.Contains(err.Error(), want) {
		t.Fatalf("want an error with %q, got %v", want, err)
	}
	if file != nil || latest != nil {
		t.Fatal("a refused build gave files")
	}
}

func TestBuild(t *testing.T) {
	first, latest, err := BuildPack(source("1", "", "", ""), nil)
	if err != nil {
		t.Fatal("OPS-06/S1", err)
	}

	t.Run("OPS-06/S1 whole content comes back", func(t *testing.T) {
		says, err := ParseLatest(latest)
		if err != nil {
			t.Fatal(err)
		}
		p, err := ReadPack(first, Release{}, &says)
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
			file, said, err := BuildPack(from, nil)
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
		{"withdrawn number for something else", "", fewer[0] + fewer[1] + "ALI-00002,ING-00001,Made-up new,เอกสารสมมติ\n", noChanges, "ALI-00002"},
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
		{"OPS-06/S4 urgent and withdrawn", "changes.csv", noChanges + "1,ING-00009,urgent,เหตุผลสมมติ\n1,ING-00009,withdrawn,เหตุผลสมมติ\n", "ING-00009"},
		{"OPS-06/S4 number of another list", "aliases.csv", aliases + "ING-00004,ING-00001,Made-up X,เอกสารสมมติ\n", "id"},
		{"OPS-06/S4 number written another way", "ingredients.csv", ingredients + "ING-4,Made-up X,,,เอกสารสมมติ\n", "id"},
		{"OPS-06/S4 no name", "ingredients.csv", ingredients + "ING-00004,,,,เอกสารสมมติ\n", "ING-00004"},
		{"OPS-06/S4 nothing in it", "ingredients.csv", "id,name_en,name_th,merged_into,source\n", "ไม่มี"},

		{"OPS-06/S5 code in a name", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up " + code + ",เอกสารสมมติ\n", "name"},
		{"OPS-06/S5 barcode in a source", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,กล่อง " + barcode + "\n", "source"},
		{"OPS-06/S5 Thai digits", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up " + strings.Repeat("๑", 7) + ",เอกสารสมมติ\n", "name"},
		{"OPS-06/S5 code in a reason", "changes.csv", noChanges + "1,ING-00001,urgent," + code + "\n", "reason"},
		{"OPS-06/S5 name from TMT", "ingredients.csv", ingredients + "ING-00004,Made-up X,,,TMT รอบสมมติ\n", "source"},
		{"OPS-06/S5 no source", "ingredients.csv", ingredients + "ING-00004,Made-up X,,,\n", "source"},
		{"OPS-06/S5 column nobody knows", "aliases.csv", "id,ingredient_id,name,source,barcode\nALI-00001,ING-00001,Made-up X,เอกสารสมมติ,\n", "aliases.csv"},
		{"OPS-06/S5 other order of columns", "aliases.csv", "id,name,ingredient_id,source\n", "aliases.csv"},
		{"OPS-06/S5 no header", "aliases.csv", "\n", "aliases.csv"},
		{"OPS-06/S5 one cell too many", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up X,เอกสารสมมติ,1\n", "aliases.csv"},

		{"OPS-06/S9 long cell", "aliases.csv", aliases + "ALI-00003,ING-00001," + strings.Repeat("ก", 5000) + ",เอกสารสมมติ\n", "name"},
		{"OPS-06/S9 not UTF-8", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up \xa1\xa2,เอกสารสมมติ\n", "UTF-8"},
		{"OPS-06/S9 UTF-16", "aliases.csv", "\xff\xfei\x00d\x00", "UTF-8"},
		{"OPS-06/S9 mark at the start", "aliases.csv", "\ufeff" + aliases, "BOM"},
		{"OPS-06/S9 hidden character", "aliases.csv", aliases + "ALI-00003,ING-00001,Made\u200b-up X,เอกสารสมมติ\n", "name"},
		{"OPS-06/S9 text that turns around", "aliases.csv", aliases + "ALI-00003,ING-00001,Made-up \u202eX,เอกสารสมมติ\n", "name"},
		{"OPS-06/S9 two lines in a cell", "aliases.csv", aliases + "ALI-00003,ING-00001,\"Made-up\nX\",เอกสารสมมติ\n", "name"},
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
