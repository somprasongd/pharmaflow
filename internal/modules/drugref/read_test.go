package drugref

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"
)

// notRead expects a refusal that says want, and no content at all.
func notRead(t *testing.T, file []byte, want string) {
	t.Helper()
	p, _, err := ReadPack(file, nil, nil)
	if err == nil || !strings.Contains(err.Error(), want) {
		t.Fatalf("want an error with %q, got %v", want, err)
	}
	if p != nil {
		t.Fatal("a refused pack gave content")
	}
}

func unzip(t *testing.T, file []byte) map[string][]byte {
	t.Helper()
	z, err := zip.NewReader(bytes.NewReader(file), int64(len(file)))
	if err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{}
	for _, f := range z.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		if files[f.Name], err = io.ReadAll(r); err != nil {
			t.Fatal(err)
		}
	}
	return files
}

type entry struct {
	name string
	data []byte
}

func zipped(t *testing.T, entries ...entry) []byte {
	t.Helper()
	var out bytes.Buffer
	w := zip.NewWriter(&out)
	for _, e := range entries {
		f, err := w.Create(e.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.Write(e.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func entries(files map[string][]byte) (list []entry) {
	for name, data := range files {
		list = append(list, entry{name, data})
	}
	return list
}

func sum(data []byte) string {
	s := sha256.Sum256(data)
	return hex.EncodeToString(s[:])
}

// repack changes a pack the way somebody would who knows the format: every checksum is right again.
func repack(t *testing.T, file []byte, change func(files map[string][]byte)) []byte {
	t.Helper()
	files := unzip(t, file)
	change(files)
	var m map[string]any
	if err := json.Unmarshal(files["manifest.json"], &m); err != nil {
		t.Fatal(err)
	}
	sums := map[string]string{}
	for name, data := range files {
		if name != "manifest.json" {
			sums[name] = sum(data)
		}
	}
	m["files"] = sums
	files["manifest.json"], _ = json.Marshal(m)
	return zipped(t, entries(files)...)
}

func setManifest(t *testing.T, files map[string][]byte, key string, value any) {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(files["manifest.json"], &m); err != nil {
		t.Fatal(err)
	}
	m[key] = value
	files["manifest.json"], _ = json.Marshal(m)
}

func TestDamaged(t *testing.T) {
	file, latest, err := BuildPack(source("1", "", "", ""), nil, nil)
	if err != nil {
		t.Fatal("OPS-06/S7", err)
	}
	says, err := ParseLatest(latest)
	if err != nil {
		t.Fatal("OPS-06/S7", err)
	}
	whole := read(t, file)

	t.Run("OPS-06/S7 any byte changed", func(t *testing.T) {
		for i := range file {
			damaged := bytes.Clone(file)
			damaged[i] ^= 0x41
			if p, _, err := ReadPack(damaged, nil, &says); err == nil || p != nil {
				t.Fatalf("byte %d: downloaded and accepted", i)
			}
			p, _, err := ReadPack(damaged, nil, nil)
			if (err == nil) == (p == nil) {
				t.Fatalf("byte %d: got %v and %v", i, p, err)
			}
			if err != nil {
				continue
			}
			p.Release = whole.Release
			if !reflect.DeepEqual(p, whole) {
				t.Fatalf("byte %d: accepted other content", i)
			}
		}
	})
	t.Run("OPS-06/S7 cut off", func(t *testing.T) {
		for n := range file {
			if p, _, err := ReadPack(file[:n], nil, nil); err == nil || p != nil {
				t.Fatalf("accepted the first %d bytes", n)
			}
		}
	})
	t.Run("OPS-06/S7 not the announced file", func(t *testing.T) {
		other, _, err := BuildPack(source("1", strings.Replace(ingredients, "สมมติ 1", "สมมติ 8", 1), "", ""), nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		if p, _, err := ReadPack(other, nil, &says); err == nil || p != nil {
			t.Error("accepted")
		}
	})
	t.Run("OPS-06/S7 not the announced version", func(t *testing.T) {
		wrong := says
		wrong.Version = 2
		if p, _, err := ReadPack(file, nil, &wrong); err == nil || p != nil {
			t.Error("accepted")
		}
	})
	for _, name := range []string{"ingredients.csv", "aliases.csv", "changes.csv", "manifest.json"} {
		t.Run("OPS-06/S7 without "+name, func(t *testing.T) {
			files := unzip(t, file)
			delete(files, name)
			notRead(t, zipped(t, entries(files)...), name)
			if name != "manifest.json" {
				notRead(t, repack(t, file, func(files map[string][]byte) { delete(files, name) }), name)
			}
		})
	}
	t.Run("OPS-06/S7 content changed inside", func(t *testing.T) {
		files := unzip(t, file)
		files["aliases.csv"] = []byte(strings.Replace(aliases, "ALI-00002,ING-00002", "ALI-00002,ING-00001", 1))
		notRead(t, zipped(t, entries(files)...), "SHA-256")
	})
	t.Run("OPS-06/S7 manifest speaks of one more", func(t *testing.T) {
		files := unzip(t, file)
		sums := map[string]string{"more.csv": sum(nil)}
		for _, name := range []string{"ingredients.csv", "aliases.csv", "changes.csv"} {
			sums[name] = sum(files[name])
		}
		setManifest(t, files, "files", sums)
		notRead(t, zipped(t, entries(files)...), "รายชื่อไฟล์")
	})
	t.Run("OPS-06/S7 not a zip", func(t *testing.T) { notRead(t, []byte("<html>404</html>"), "zip") })
	t.Run("OPS-06/S7 empty", func(t *testing.T) { notRead(t, nil, "zip") })

	t.Run("OPS-06/S10 wrong in the last row", func(t *testing.T) {
		p, _, err := ReadPack(repack(t, file, func(files map[string][]byte) {
			files["changes.csv"] = []byte(noChanges + "1,ING-00001,urgent,เหตุผลสมมติ\n1,ING-00002,urgent,\n")
		}), nil, nil)
		if err == nil || p != nil {
			t.Errorf("got %+v and %v", p, err)
		}
	})
}

func TestVersions(t *testing.T) {
	first := build(t, nil, source("1", "", "", ""))
	second := build(t, first, source("2", "", "", ""))
	one, two := read(t, first), read(t, second)

	t.Run("OPS-06/S8 older", func(t *testing.T) {
		if p, _, err := ReadPack(first, two, nil); !errors.Is(err, ErrOlder) || p != nil {
			t.Errorf("got %v", err)
		}
	})
	t.Run("OPS-06/S8 newer", func(t *testing.T) {
		if _, _, err := ReadPack(second, one, &two.Release); err != nil {
			t.Error(err)
		}
	})
	t.Run("OPS-06/S8 same version", func(t *testing.T) {
		if _, _, err := ReadPack(second, two, nil); err != nil {
			t.Error(err)
		}
		other := build(t, first, source("2", strings.Replace(ingredients, "สมมติ 1", "สมมติ 8", 1), "", ""))
		if p, _, err := ReadPack(other, two, nil); !errors.Is(err, ErrDoesNotFollow) || p != nil {
			t.Errorf("other content with the same number: got %v", err)
		}
	})
	t.Run("OPS-06/S8 newer format", func(t *testing.T) {
		file := repack(t, second, func(files map[string][]byte) {
			setManifest(t, files, "format", Format+1)
			setManifest(t, files, "more", "x")
			files["something_new.csv"] = []byte("id\n")
		})
		notRead(t, file, "ต้องอัปเดตโปรแกรมก่อน")
		if _, _, err := ReadPack(file, nil, nil); !errors.Is(err, ErrNewerFormat) {
			t.Errorf("got %v", err)
		}
		announced, err := ParseLatest([]byte(`{"version":9,"format":2,"file":"drug-content-9.zip","sha256":"` + two.SHA256 + `","more":1}`))
		if err != nil {
			t.Fatal(err)
		}
		if p, _, err := ReadPack(file, nil, &announced); !errors.Is(err, ErrNewerFormat) || p != nil {
			t.Errorf("got %v", err)
		}
	})
	t.Run("OPS-06/S8 newer format above the limits of this one", func(t *testing.T) {
		announced := Release{Version: 9, Format: Format + 1, File: "drug-content-9.zip", SHA256: two.SHA256}
		if _, _, err := ReadPack(make([]byte, MaxPackSize+1), nil, &announced); !errors.Is(err, ErrNewerFormat) {
			t.Errorf("downloaded: got %v", err)
		}
		file := repack(t, second, func(files map[string][]byte) {
			setManifest(t, files, "format", Format+1)
			files["aliases.csv"] = make([]byte, maxExpanded+1)
		})
		if _, _, err := ReadPack(file, nil, nil); !errors.Is(err, ErrNewerFormat) {
			t.Errorf("from USB: got %v", err)
		}
	})
	t.Run("OPS-06/S8 version above the limit", func(t *testing.T) {
		at := func(version int) []byte {
			return repack(t, second, func(files map[string][]byte) { setManifest(t, files, "version", version) })
		}
		notRead(t, at(10_000), "manifest.json")
		if p := read(t, at(9_999)); p.Version != 9_999 {
			t.Errorf("got %d", p.Version)
		}
		for version, ok := range map[int]bool{9_999: true, 10_000: false} {
			text := fmt.Sprintf(`{"version":%d,"format":1,"file":"drug-content-%d.zip","sha256":"%s"}`, version, version, two.SHA256)
			if _, err := ParseLatest([]byte(text)); (err == nil) != ok {
				t.Errorf("latest.json with version %d: %v", version, err)
			}
		}
	})
	for name, value := range map[string]any{"zero": 0, "negative": -1, "text": "1", "nothing": nil} {
		t.Run("OPS-06/S8 format "+name, func(t *testing.T) {
			notRead(t, repack(t, second, func(files map[string][]byte) { setManifest(t, files, "format", value) }), "manifest.json")
		})
		t.Run("OPS-06/S8 version "+name, func(t *testing.T) {
			notRead(t, repack(t, second, func(files map[string][]byte) { setManifest(t, files, "version", value) }), "manifest.json")
		})
	}
}

func TestHostile(t *testing.T) {
	good := build(t, nil, source("1", "", "", ""))
	files := unzip(t, good)

	for _, name := range []string{"../aliases.csv", "/etc/aliases.csv", `..\aliases.csv`, `C:\aliases.csv`, "a/b.csv", "folder/", "ALIASES.CSV", "aliases.csv\x00.exe", "run.exe", "extra.csv", ""} {
		t.Run("OPS-06/S9 name "+name, func(t *testing.T) {
			notRead(t, zipped(t, append(entries(files), entry{name, nil})...), "ไฟล์")
			notRead(t, repack(t, good, func(files map[string][]byte) { files[name] = []byte{} }), "ไฟล์")
		})
	}
	t.Run("OPS-06/S9 same name twice", func(t *testing.T) {
		notRead(t, zipped(t, append(entries(files), entry{"aliases.csv", files["aliases.csv"]})...), "ซ้ำ")
	})
	// As many entries as there should be: no limit on their number helps here.
	t.Run("OPS-06/S9 one name twice and one missing", func(t *testing.T) {
		notRead(t, zipped(t, append(entries(without(files, "changes.csv")), entry{"aliases.csv", files["aliases.csv"]})...), "\"aliases.csv\" ในแพ็กเกจซ้ำ")
	})
	t.Run("OPS-06/S9 another name instead of one", func(t *testing.T) {
		notRead(t, zipped(t, append(entries(without(files, "changes.csv")), entry{"extra.csv", files["changes.csv"]})...), "ไม่รู้จักไฟล์ \"extra.csv\"")
	})
	t.Run("OPS-06/S9 many files", func(t *testing.T) {
		list := entries(files)
		for range 5000 {
			list = append(list, entry{"aliases.csv", files["aliases.csv"]})
		}
		notRead(t, zipped(t, list...), "มี 5004 ไฟล์")
	})
	t.Run("OPS-06/S9 many files that take long to open and hold nothing", func(t *testing.T) {
		file := repeated(t, files, 2000)
		if len(file) > MaxPackSize {
			t.Fatal("too large to be opened at all")
		}
		quick(t, 3*time.Second, func() { _, _, _ = ReadPack(file, nil, nil) })
		notRead(t, file, "มี 2004 ไฟล์")
	})
	// Nothing but the list of files is wrong with these: the content would be refused for another reason.
	for name, change := range map[string]func(map[string][]byte){
		"missing": func(files map[string][]byte) { delete(files, "changes.csv") },
		"unknown": func(files map[string][]byte) { delete(files, "changes.csv"); files["extra.csv"] = nil },
	} {
		t.Run("OPS-06/S9 refused before anything is opened: "+name, func(t *testing.T) {
			bad := without(files, "")
			change(bad)
			bad["aliases.csv"] = make([]byte, maxExpanded+1)
			notRead(t, zipped(t, entries(bad)...), map[string]string{"missing": "ไม่มีไฟล์ changes.csv", "unknown": "ไม่รู้จักไฟล์"}[name])
		})
	}
	t.Run("OPS-06/S9 manifest that says it twice", func(t *testing.T) {
		notRead(t, zipped(t, append(entries(without(files, "manifest.json")),
			entry{"manifest.json", bytes.Replace(files["manifest.json"], []byte(`{`), []byte(`{"version":7,`), 1)})...), "manifest.json")
	})
	t.Run("OPS-06/S9 too large to look at", func(t *testing.T) {
		notRead(t, append(bytes.Clone(good), make([]byte, MaxPackSize)...), "ใหญ่")
	})

	// Four hundred megabytes of zeros become four hundred kilobytes.
	zeros := make([]byte, 400<<20)
	t.Run("OPS-06/S9 grows when opened", func(t *testing.T) {
		bomb := zipped(t, append(entries(without(files, "aliases.csv")), entry{"aliases.csv", zeros})...)
		sparing(t, 6, func() { notRead(t, bomb, "ใหญ่") })
	})
	t.Run("OPS-06/S9 grows a little in every file", func(t *testing.T) {
		// Every one of them would be allowed alone.
		list := []entry{{"manifest.json", files["manifest.json"]}}
		for name := range columns {
			list = append(list, entry{name, zeros[:maxExpanded/2]})
		}
		bomb := zipped(t, list...)
		sparing(t, 6, func() { notRead(t, bomb, "ใหญ่") })
	})
	t.Run("OPS-06/S9 grows and hides it", func(t *testing.T) {
		var out bytes.Buffer
		w := zip.NewWriter(&out)
		for _, e := range entries(without(files, "aliases.csv")) {
			f, _ := w.Create(e.name)
			_, _ = f.Write(e.data)
		}
		z, err := zip.NewReader(bytes.NewReader(zipped(t, entry{"aliases.csv", zeros})), int64(len(zipped(t, entry{"aliases.csv", zeros}))))
		if err != nil {
			t.Fatal(err)
		}
		raw, err := z.File[0].OpenRaw()
		if err != nil {
			t.Fatal(err)
		}
		packed, err := io.ReadAll(raw)
		if err != nil {
			t.Fatal(err)
		}
		f, err := w.CreateRaw(&zip.FileHeader{Name: "aliases.csv", Method: zip.Deflate, CRC32: crc32.ChecksumIEEE(zeros), CompressedSize64: uint64(len(packed)), UncompressedSize64: 100})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.Write(packed); err != nil {
			t.Fatal(err)
		}
		if err := w.Close(); err != nil {
			t.Fatal(err)
		}
		sparing(t, 6, func() { notRead(t, out.Bytes(), "aliases.csv") })
	})
	t.Run("OPS-06/S9 more rows than there are numbers", func(t *testing.T) {
		rows := noChanges + strings.Repeat("1,ING-00001,urgent,x\n", 100_001)
		notRead(t, repack(t, good, func(files map[string][]byte) { files["changes.csv"] = []byte(rows) }), "แถว")
	})

	// A few kilobytes that would become gigabytes of cells.
	commas := strings.Repeat(",", 31<<20)
	for name, text := range map[string]string{
		"cells in a row":              aliases + commas + "\n",
		"cells in the header":         commas + "\n" + aliases,
		"cells without a last line":   aliases + commas,
		"quoted cells":                aliases + strings.Repeat(`"",`, 10<<20) + "\n",
		"cells after an open quote":   aliases + "\"\n" + commas,
		"cells between lines of text": aliases + strings.Repeat("\"\n\","+commas[:maxLine/2], 1000) + "\n",
	} {
		t.Run("OPS-06/S9 many "+name, func(t *testing.T) {
			file := repack(t, good, func(files map[string][]byte) { files["aliases.csv"] = []byte(text) })
			sparing(t, 6, func() { notRead(t, file, "aliases.csv บรรทัด") })
		})
	}

	t.Run("OPS-06/S9 letters that become many", func(t *testing.T) {
		// One of these letters stands for a sentence of eighteen.
		var rows strings.Builder
		rows.WriteString(ingredients)
		for i := 10; i < 30_000; i++ {
			fmt.Fprintf(&rows, "ING-%05d,%s%05d,,,x\n", i, strings.Repeat("\ufdfa", 280), i)
		}
		file := repack(t, good, func(files map[string][]byte) { files["ingredients.csv"] = []byte(rows.String()) })
		sparing(t, 6, func() { notRead(t, file, "U+FDFA") })
	})
	for name, long := range map[string][2]string{
		"in names that compare as twice as long": {strings.Repeat("æ", 295), strings.Repeat("ก", 295)},
		"in names of single letters":             {strings.Repeat("a ", 147), strings.Repeat("ก ", 147)},
		"in names of numbers":                    {strings.Repeat("1,", 147), "ก" + strings.Repeat("1,", 147)},
	} {
		t.Run("OPS-06/S9 as much as there may be "+name, func(t *testing.T) {
			var rows strings.Builder
			rows.WriteString("id,name_en,name_th,merged_into,source\n")
			for i := 1; rows.Len() < maxExpanded-100_000 && i < 99_999; i++ {
				end := strings.Map(func(r rune) rune { return 'a' + r - '0' }, fmt.Sprintf("%05d", i))
				fmt.Fprintf(&rows, "ING-%05d,\"%s%s\",\"%s%s\",,x\n", i, long[0], end, long[1], end)
			}
			file := repack(t, good, func(files map[string][]byte) {
				files["ingredients.csv"], files["aliases.csv"] = []byte(rows.String()), []byte("id,ingredient_id,name,source\n")
			})
			installed := read(t, file)
			sparing(t, 20, func() {
				if _, _, err := ReadPack(file, installed, nil); err != nil {
					t.Error(err)
				}
			})
		})
	}

	// A few hundred kilobytes that become as much text as there may be, of the kinds that take longest to look through.
	for name, unit := range map[string]string{"digits": "1, ", "words": "thai medicine ", "single letters": "t ", "numbers of the project": "ING-0000 "} {
		t.Run("OPS-06/S9 as long as it may take: "+name, func(t *testing.T) {
			var rows strings.Builder
			rows.WriteString("id,name_en,name_th,merged_into,source\n")
			text := strings.Repeat(unit, 1990/len(unit)) + "x"
			for i := 1; rows.Len() < maxExpanded-100_000; i++ {
				fmt.Fprintf(&rows, "ING-%05d,Made %s,,,\"%s\"\n", i, strings.Map(func(r rune) rune { return 'a' + r - '0' }, fmt.Sprintf("%05d", i)), text)
			}
			file := repack(t, good, func(files map[string][]byte) {
				files["ingredients.csv"], files["aliases.csv"] = []byte(rows.String()), []byte("id,ingredient_id,name,source\n")
			})
			quick(t, 3*time.Second, func() { read(t, file) })
		})
	}

	t.Run("OPS-06/S9 long text in a message", func(t *testing.T) {
		long := strings.Repeat("x", 1<<20)
		for name, change := range map[string]func(files map[string][]byte){
			"name": func(files map[string][]byte) { files[long[:60000]+".csv"] = []byte{} },
			"number": func(files map[string][]byte) {
				files["aliases.csv"] = []byte(aliases + "ALI-00003," + long + ",Made-up X,x\n")
			},
			"duplicate": func(files map[string][]byte) {
				files["ingredients.csv"] = []byte(ingredients + "ING-00004,Made-up X,," + long + ",x\n")
			},
			"manifest": func(files map[string][]byte) { setManifest(t, files, long, 1) },
		} {
			_, _, err := ReadPack(repack(t, good, change), nil, nil)
			if err == nil || len(err.Error()) > 1000 {
				t.Errorf("%s: accepted, or repeats what the file says", name)
			}
		}
	})

	hash := strings.Repeat("a", 64)
	for name, text := range map[string]string{
		"another address":  `{"version":1,"format":1,"file":"https://example.org/drug-content-1.zip","sha256":"` + hash + `"}`,
		"another folder":   `{"version":1,"format":1,"file":"../drug-content-1.zip","sha256":"` + hash + `"}`,
		"another version":  `{"version":1,"format":1,"file":"drug-content-2.zip","sha256":"` + hash + `"}`,
		"no checksum":      `{"version":1,"format":1,"file":"drug-content-1.zip"}`,
		"short checksum":   `{"version":1,"format":1,"file":"drug-content-1.zip","sha256":"aa"}`,
		"version zero":     `{"version":0,"format":1,"file":"drug-content-0.zip","sha256":"` + hash + `"}`,
		"format zero":      `{"version":1,"format":0,"file":"drug-content-1.zip","sha256":"` + hash + `"}`,
		"a web page":       `<html>`,
		"more after it":    `{"version":1,"format":1,"file":"drug-content-1.zip","sha256":"` + hash + `"}{}`,
		"version twice":    `{"version":1,"version":1,"format":1,"file":"drug-content-1.zip","sha256":"` + hash + `"}`,
		"longer than long": `{"version":1,"format":1,"file":"drug-content-1.zip","sha256":"` + hash + `","x":"` + strings.Repeat("x", 1<<16) + `"}`,
	} {
		t.Run("OPS-06/S9 latest.json with "+name, func(t *testing.T) {
			if r, err := ParseLatest([]byte(text)); err == nil || r != (Release{}) {
				t.Errorf("got %+v and %v", r, err)
			}
		})
	}
}

func without(files map[string][]byte, name string) map[string][]byte {
	rest := map[string][]byte{}
	for n, data := range files {
		if n != name {
			rest[n] = data
		}
	}
	return rest
}

// quick fails when f needs too much time of the processor. Time on the clock would also count what
// other programs do meanwhile.
func quick(t *testing.T, limit time.Duration, f func()) {
	t.Helper()
	start := timeUsed()
	f()
	if took := timeUsed() - start; took > limit {
		t.Errorf("took %v", took)
	}
}

// repeated is a pack with more entries in its directory. All of them lead to the same four megabytes
// of blocks without content, so each takes time to open and none counts as large.
func repeated(t *testing.T, files map[string][]byte, times uint16) []byte {
	t.Helper()
	blocks := append(bytes.Repeat([]byte{0, 0, 0, 0xff, 0xff}, 4<<20/5), 1, 0, 0, 0xff, 0xff)
	var out bytes.Buffer
	w := zip.NewWriter(&out)
	for _, e := range entries(files) {
		f, err := w.Create(e.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.Write(e.data); err != nil {
			t.Fatal(err)
		}
	}
	f, err := w.CreateRaw(&zip.FileHeader{Name: "f00000.csv", Method: zip.Deflate, CompressedSize64: uint64(len(blocks))})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write(blocks); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	file := out.Bytes()
	end := bytes.Clone(file[len(file)-22:]) // the last record of a zip without a comment
	last := bytes.LastIndex(file, []byte("PK\x01\x02"))
	row := file[last : len(file)-22] // of the directory
	made := bytes.Clone(file[:last])
	for i := range times {
		made = append(made, bytes.Replace(row, []byte("f00000"), fmt.Appendf(nil, "f%05d", i), 1)...)
	}
	// How many there are, twice, and how long the directory is. One row was there already.
	count := binary.LittleEndian.Uint16(end[8:]) + times - 1
	binary.LittleEndian.PutUint16(end[8:], count)
	binary.LittleEndian.PutUint16(end[10:], count)
	long := 46 + uint32(binary.LittleEndian.Uint16(row[28:])) + uint32(binary.LittleEndian.Uint16(row[30:]))
	binary.LittleEndian.PutUint32(end[12:], binary.LittleEndian.Uint32(end[12:])+long*uint32(times-1))
	return append(made, end...)
}

// sparing fails when f takes more memory than so many times the largest pack that is allowed. What is
// freed on the way counts too, and a buffer that grows counts at every size it had.
func sparing(t *testing.T, times uint64, f func()) {
	t.Helper()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	f()
	runtime.ReadMemStats(&after)
	if used := after.TotalAlloc - before.TotalAlloc; used > times*maxExpanded {
		t.Errorf("took %d MB", used>>20)
	}
}
