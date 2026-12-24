package main

import (
	"io"
	"io/fs"
	"os"
	"path/filepath"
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
	first, second := filepath.Join(t.TempDir(), "1"), filepath.Join(t.TempDir(), "2")

	t.Run("OPS-06/S1 writes both files", func(t *testing.T) {
		if err := run([]string{"-source", source, "-out", first}, io.Discard); err != nil {
			t.Fatal(err)
		}
		write("pack.json", `{"format": 1, "version": 2}`)
		if err := run([]string{"-source", source, "-previous", filepath.Join(first, "drug-content-1.zip"), "-out", second}, io.Discard); err != nil {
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
		if p, err := drugref.ReadPack(file, drugref.Release{}, &says); err != nil || p.Version != 2 {
			t.Errorf("got %+v and %v", p, err)
		}
	})
	t.Run("OPS-06/S6 leaves nothing behind when refused", func(t *testing.T) {
		out := filepath.Join(t.TempDir(), "out")
		if err := run([]string{"-source", source, "-out", out}, io.Discard); err == nil {
			t.Error("built version 2 without version 1")
		}
		if _, err := os.Stat(out); !os.IsNotExist(err) {
			t.Error("made the folder")
		}
		if err := run([]string{"-source", source, "-previous", filepath.Join(first, "drug-content-1.zip"), "-out", first}, io.Discard); err == nil {
			t.Error("mixed two versions in one folder")
		}
	})
}
