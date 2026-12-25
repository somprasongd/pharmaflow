package main

import (
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
)

func TestCommand(t *testing.T) {
	source := t.TempDir()
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(source, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("pack.json", `{"format": 1, "version": 1}`)
	write("ingredients.csv", "id,name_en,name_th,merged_into,source\nING-00001,Made-up A,ตัวยาสมมติ ก,,เอกสารสมมติ\n")
	write("aliases.csv", "id,ingredient_id,name,source\n")
	write("changes.csv", "version,id,change,reason\n")
	first, second := t.TempDir(), t.TempDir()
	published := []string{"-previous", filepath.Join(first, "drug-content-1.zip"), "-published", filepath.Join(first, "latest.json")}

	t.Run("OPS-06/S1 writes both files", func(t *testing.T) {
		if err := run([]string{"-source", source, "-out", first}, io.Discard); err != nil {
			t.Fatal(err)
		}
		write("pack.json", `{"format": 1, "version": 2}`)
		if err := run(append(published, "-source", source, "-out", second), io.Discard); err != nil {
			t.Fatal(err)
		}
		latest, err := fs.ReadFile(os.DirFS(second), "latest.json")
		if err != nil {
			t.Fatal(err)
		}
		says, err := drugref.ParseLatest(latest)
		if err != nil {
			t.Fatal(err)
		}
		file, err := fs.ReadFile(os.DirFS(second), says.File)
		if err != nil {
			t.Fatal(err)
		}
		if p, _, err := drugref.ReadPack(file, nil, &says); err != nil || p.Version != 2 {
			t.Errorf("got %+v and %v", p, err)
		}
	})
	t.Run("OPS-06/S1 as readable as any new file", func(t *testing.T) {
		root, err := os.OpenRoot(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		defer root.Close()
		usual, err := root.Create("usual")
		if err != nil {
			t.Fatal(err)
		}
		defer usual.Close()
		want, err := usual.Stat()
		if err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{"drug-content-1.zip", "latest.json"} {
			got, err := os.Stat(filepath.Join(first, name))
			if err != nil {
				t.Fatal(err)
			}
			if got.Mode() != want.Mode() {
				t.Errorf("%s has %v, a new file %v", name, got.Mode(), want.Mode())
			}
		}
	})

	empty := func(t *testing.T, folder string) {
		t.Helper()
		if there, err := os.ReadDir(folder); err != nil || len(there) > 0 {
			t.Errorf("left %v, %v", there, err)
		}
	}
	t.Run("OPS-06/S6 leaves nothing behind when refused", func(t *testing.T) {
		out := t.TempDir()
		if err := run([]string{"-source", source, "-out", out}, io.Discard); err == nil {
			t.Error("built version 2 without version 1")
		}
		if err := run(append(published[:2:2], "-source", source, "-out", out), io.Discard); err == nil {
			t.Error("built without what was given out")
		}
		empty(t, out)
		if err := run(append(published, "-source", source, "-out", first), io.Discard); err == nil {
			t.Error("mixed two versions in one folder")
		}
	})
	t.Run("OPS-06/S6 says that the files are there when only printing fails", func(t *testing.T) {
		out := t.TempDir()
		write("pack.json", `{"format": 1, "version": 1}`)
		closed, printer := io.Pipe()
		_ = closed.Close()
		err := run([]string{"-source", source, "-out", out}, printer)
		if err == nil {
			t.Fatal("says that it printed")
		}
		if said := failure(err); !strings.HasPrefix(said, "เขียน drug-content-1.zip กับ latest.json ครบแล้ว") || strings.Contains(said, "ไม่ได้สร้าง") {
			t.Errorf("says %q", said)
		}
		for _, name := range []string{"drug-content-1.zip", "latest.json"} {
			if _, err := os.Stat(filepath.Join(out, name)); err != nil {
				t.Error(err)
			}
		}
	})
	t.Run("OPS-06/S6 says that nothing was made otherwise", func(t *testing.T) {
		if said := failure(run([]string{"-source", t.TempDir(), "-out", t.TempDir()}, io.Discard)); !strings.HasPrefix(said, "ไม่ได้สร้างแพ็กเกจ") {
			t.Errorf("says %q", said)
		}
	})
	t.Run("OPS-06/S6 leaves nothing behind when it cannot write", func(t *testing.T) {
		out := t.TempDir()
		if err := save(out, output{"a.zip", []byte("x")}, output{"no folder/latest.json", nil}); err == nil {
			t.Error("says it wrote both")
		}
		empty(t, out)
	})
}
