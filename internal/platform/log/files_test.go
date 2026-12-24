package log

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
)

const lineSize = 100

func line(who string, n int) string {
	return fmt.Sprintf("%-*s\n", lineSize-1, fmt.Sprintf("%s-%06d", who, n))
}

// kept returns every line in the folder, oldest first, and the size of all log files.
func kept(t *testing.T, dir string) (lines []string, size int64) {
	t.Helper()
	names, err := fs.Glob(os.DirFS(dir), "pharmaflow-*.log")
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(names)
	for _, name := range names {
		text, err := fs.ReadFile(os.DirFS(dir), name)
		if err != nil {
			t.Fatal(err)
		}
		size += int64(len(text))
		lines = append(lines, slices.Collect(strings.Lines(string(text)))...)
	}
	return lines, size
}

func write100(t *testing.T, f *files, who string, from, to int) {
	t.Helper()
	for n := from; n < to; n++ {
		if _, err := f.Write([]byte(line(who, n))); err != nil {
			t.Fatal(err)
		}
	}
}

// newest checks that the folder holds the last lines up to number last, with none missing between them.
func newest(t *testing.T, lines []string, who string, last, atLeast int) {
	t.Helper()
	if len(lines) < atLeast {
		t.Fatalf("%d lines are left, want at least %d", len(lines), atLeast)
	}
	for i, l := range lines {
		if want := line(who, last-len(lines)+1+i); l != want {
			t.Fatalf("line %d is %q, want %q", i, l, want)
		}
	}
}

func TestRotation(t *testing.T) {
	t.Run("log/S1 the total stays under the limit and the newest lines are all there", func(t *testing.T) {
		dir, stderr := filepath.Join(t.TempDir(), "new", "logs"), &bytes.Buffer{}
		f := newFiles(dir, 1000, 5000, stderr)
		defer f.Close()
		for n := range 500 {
			write100(t, f, "a", n, n+1)
			if _, size := kept(t, dir); size > 5000 {
				t.Fatalf("%d bytes after line %d", size, n)
			}
		}
		lines, _ := kept(t, dir)
		newest(t, lines, "a", 499, 40)
		if stderr.Len() > 0 {
			t.Errorf("stderr: %s", stderr)
		}
	})
	t.Run("log/S1 a folder that a bigger limit left behind is cut down", func(t *testing.T) {
		dir := t.TempDir()
		big := newFiles(dir, 3000, 30000, &bytes.Buffer{})
		write100(t, big, "a", 0, 300)
		big.Close()
		f := newFiles(dir, 1000, 5000, &bytes.Buffer{})
		defer f.Close()
		write100(t, f, "a", 300, 301)
		lines, size := kept(t, dir)
		if size > 5000 {
			t.Errorf("%d bytes", size)
		}
		newest(t, lines, "a", 300, 10)
	})
	t.Run("log/S1 the limit of a shop is 50 MB", func(t *testing.T) {
		if maxFile != 5<<20 || maxTotal != 50<<20 {
			t.Error("docs/design/07-self-hosting.md section 8 says 10 files of 5 MB")
		}
	})
}

func TestManyWriters(t *testing.T) {
	// Every line has to survive, so the limit is above what they write together.
	const writers, each = 20, 200
	run := func(t *testing.T, logs ...*files) {
		var wg sync.WaitGroup
		for w := range writers {
			wg.Go(func() {
				for n := range each {
					if _, err := logs[w%len(logs)].Write([]byte(line(fmt.Sprintf("w%02d", w), n))); err != nil {
						t.Error(err)
					}
				}
			})
		}
		wg.Wait()
		lines, _ := kept(t, logs[0].folder)
		slices.Sort(lines)
		var want []string
		for w := range writers {
			for n := range each {
				want = append(want, line(fmt.Sprintf("w%02d", w), n))
			}
		}
		if !slices.Equal(lines, want) {
			t.Errorf("%d lines are there and whole, want %d", len(lines), len(want))
		}
	}
	const all = writers * each * lineSize
	t.Run("log/S2 one program", func(t *testing.T) {
		f := newFiles(t.TempDir(), 2000, 2*all, &bytes.Buffer{})
		defer f.Close()
		run(t, f)
	})
	t.Run("log/S2 two programs in one folder", func(t *testing.T) {
		dir := t.TempDir()
		var first, second bytes.Buffer
		a, b := newFiles(dir, 2000, 2*all, &first), newFiles(dir, 2000, 2*all, &second)
		defer a.Close()
		defer b.Close()
		run(t, a, b)
		if first.Len()+second.Len() > 0 {
			t.Errorf("stderr: %s%s", &first, &second)
		}
	})
	t.Run("log/S2 a quiet program does not write into a file that the other one has removed", func(t *testing.T) {
		dir := t.TempDir()
		a, b := newFiles(dir, 1000, 3000, &bytes.Buffer{}), newFiles(dir, 1000, 3000, &bytes.Buffer{})
		defer a.Close()
		defer b.Close()
		write100(t, a, "a", 0, 1)
		write100(t, b, "b", 0, 200)
		write100(t, a, "a", 1, 2)
		if lines, _ := kept(t, dir); !slices.Contains(lines, line("a", 1)) {
			t.Error("the line is gone")
		}
	})
}

func TestFolderThatCannotBeWritten(t *testing.T) {
	notices := func(stderr *bytes.Buffer) int { return strings.Count(stderr.String(), "เขียน log") }
	t.Run("log/S3 from the start, until it can be written again", func(t *testing.T) {
		dir, stderr := filepath.Join(t.TempDir(), "logs"), &bytes.Buffer{}
		if err := os.WriteFile(dir, nil, 0o600); err != nil { // a file is in the way of the folder
			t.Fatal(err)
		}
		f := newFiles(dir, 1000, 5000, stderr)
		defer f.Close()
		write100(t, f, "a", 0, 3)
		if notices(stderr) != 1 || !strings.Contains(stderr.String(), dir) {
			t.Errorf("stderr must say once which folder: %s", stderr)
		}
		for n := range 3 {
			if !strings.Contains(stderr.String(), line("a", n)) {
				t.Errorf("line %d is lost", n)
			}
		}
		if err := os.Remove(dir); err != nil {
			t.Fatal(err)
		}
		stderr.Reset()
		write100(t, f, "a", 3, 5)
		lines, _ := kept(t, dir)
		newest(t, lines, "a", 4, 2)
		if stderr.Len() > 0 {
			t.Errorf("stderr: %s", stderr)
		}
	})
	t.Run("log/S3 while it runs", func(t *testing.T) {
		dir, stderr := filepath.Join(t.TempDir(), "logs"), &bytes.Buffer{}
		f := newFiles(dir, 1000, 5000, stderr)
		defer f.Close()
		write100(t, f, "a", 0, 3)
		f.Close() // Windows does not let go of a folder with an open file
		if err := errors.Join(os.RemoveAll(dir), os.WriteFile(dir, nil, 0o600)); err != nil {
			t.Fatal(err)
		}
		write100(t, f, "a", 3, 5)
		if notices(stderr) != 1 || !strings.Contains(stderr.String(), line("a", 3)+line("a", 4)) {
			t.Errorf("stderr: %s", stderr)
		}
	})
	t.Run("log/S3 somebody deletes the files while it runs", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "logs")
		f := newFiles(dir, 1000, 5000, &bytes.Buffer{})
		defer f.Close()
		write100(t, f, "a", 0, 3)
		if err := os.RemoveAll(dir); err != nil {
			t.Fatal(err)
		}
		write100(t, f, "a", 3, 5)
		lines, _ := kept(t, dir)
		newest(t, lines, "a", 4, 2)
	})
}

func TestOldFileThatCannotBeRemoved(t *testing.T) {
	t.Run("log/S4 another program keeps the oldest file open", func(t *testing.T) {
		dir, stderr := t.TempDir(), &bytes.Buffer{}
		f := newFiles(dir, 1000, 5000, stderr)
		defer f.Close()
		write100(t, f, "a", 0, 1)
		reader, err := os.DirFS(dir).Open("pharmaflow-000001.log") // on Windows this stops a removal
		if err != nil {
			t.Fatal(err)
		}
		defer reader.Close()
		write100(t, f, "a", 1, 300)
		lines, size := kept(t, dir)
		if size > 5000 {
			t.Errorf("%d bytes", size)
		}
		newest(t, lines, "a", 299, 30)
		if stderr.Len() > 0 {
			t.Errorf("stderr: %s", stderr)
		}
	})
	t.Run("log/S4 no file can be removed", func(t *testing.T) {
		dir, stderr := t.TempDir(), &bytes.Buffer{}
		f := newFiles(dir, 1000, 5000, stderr)
		defer f.Close()
		f.remove = func(*os.Root, string) error { return errors.New("in use") }
		write100(t, f, "a", 0, 300)
		lines, size := kept(t, dir)
		if size > 5000 {
			t.Errorf("%d bytes", size)
		}
		newest(t, lines, "a", 299, 30)
		if stderr.Len() > 0 {
			t.Errorf("stderr: %s", stderr)
		}
	})
	t.Run("log/S4 no file can be removed or emptied", func(t *testing.T) {
		dir, stderr := t.TempDir(), &bytes.Buffer{}
		f := newFiles(dir, 1000, 5000, stderr)
		defer f.Close()
		f.remove = func(*os.Root, string) error { return errors.New("in use") }
		f.empty = f.remove
		write100(t, f, "a", 0, 300)
		lines, size := kept(t, dir)
		if size > 5000 {
			t.Errorf("%d bytes", size)
		}
		var all []string
		for l := range strings.Lines(stderr.String()) {
			if strings.HasPrefix(l, "a-") {
				all = append(all, l)
			}
		}
		newest(t, append(lines, all...), "a", 299, 300)
	})
}

func TestStartAgain(t *testing.T) {
	t.Run("log/S5 many starts keep the history", func(t *testing.T) {
		dir := t.TempDir()
		for n := range 40 {
			f := newFiles(dir, 1000, 5000, &bytes.Buffer{})
			write100(t, f, "a", n, n+1)
			f.Close()
		}
		lines, _ := kept(t, dir)
		newest(t, lines, "a", 39, 40)
	})
	t.Run("log/S5 a line that a power cut has torn stays on its own", func(t *testing.T) {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, "pharmaflow-000007.log"), []byte(line("a", 0)+"a-0000"), 0o600); err != nil {
			t.Fatal(err)
		}
		f := newFiles(dir, 1000, 5000, &bytes.Buffer{})
		defer f.Close()
		write100(t, f, "a", 1, 2)
		if lines, _ := kept(t, dir); !slices.Equal(lines, []string{line("a", 0), "a-0000\n", line("a", 1)}) {
			t.Errorf("%q", lines)
		}
	})
}

func TestOtherFiles(t *testing.T) {
	t.Run("log/S6 only files with our own names are touched", func(t *testing.T) {
		dir := t.TempDir()
		others := []string{"notes.txt", "pharmaflow.log", "pharmaflow-000001.log.bak", "pharmaflow-1.log", "pharmaflow-old.log", "x-pharmaflow-000001.log"}
		for _, name := range others {
			if err := os.WriteFile(filepath.Join(dir, name), []byte(strings.Repeat("keep", 1000)), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		if err := os.Mkdir(filepath.Join(dir, "pharmaflow-000007.log"), 0o700); err != nil {
			t.Fatal(err)
		}
		f := newFiles(dir, 1000, 5000, &bytes.Buffer{})
		defer f.Close()
		write100(t, f, "a", 0, 300)
		if info, err := os.Stat(filepath.Join(dir, "pharmaflow-000007.log")); err != nil || !info.IsDir() {
			t.Error("a folder with such a name is not ours either:", err)
		}
		for _, name := range others {
			if text, err := fs.ReadFile(os.DirFS(dir), name); err != nil || string(text) != strings.Repeat("keep", 1000) {
				t.Errorf("%s: %v", name, err)
			}
		}
		if _, err := os.Stat(filepath.Join(dir, "pharmaflow-000037.log")); err != nil {
			t.Error("the lines must go to numbered files:", err)
		}
	})
}
