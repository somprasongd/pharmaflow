package files

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/log"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

const windows = runtime.GOOS == "windows"

// own is a folder that only this account can change. The one of a test can be open to a group.
func own(t *testing.T) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "files")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	return dir
}

// inOrder is the answer of Check to a good folder. Windows does not tell the rights.
func inOrder(err error) bool {
	return err == nil && !windows || windows && errors.Is(err, ErrUnchecked)
}

func put(t *testing.T, s *Store, content []byte) File {
	t.Helper()
	file, err := s.Put(t.Context(), bytes.NewReader(content))
	if err != nil {
		t.Fatal(err)
	}
	return file
}

func putSecret(t *testing.T, s *Store, content []byte) (File, Key) {
	t.Helper()
	file, key, err := s.PutSecret(t.Context(), bytes.NewReader(content))
	if err != nil {
		t.Fatal(err)
	}
	return file, key
}

func listed(t *testing.T, s *Store) map[string]time.Time {
	t.Helper()
	all := map[string]time.Time{}
	for file, err := range s.List(t.Context()) {
		if err != nil {
			t.Fatal(err)
		}
		all[file.Name] = file.Modified
	}
	return all
}

// logged is what the log says about an error.
func logged(t *testing.T, err error) string {
	t.Helper()
	KnownToLog()
	dir := t.TempDir()
	done := log.Open(dir)
	log.Error(t.Context(), "a test", log.Err(err))
	done()
	text, err := fs.ReadFile(os.DirFS(dir), "pharmaflow-000001.log")
	if err != nil {
		t.Fatal(err)
	}
	return string(text)
}

// behaves is what a folder and S3 have in common. id is the scenario, or nothing when each part has its own.
func behaves(t *testing.T, s *Store, id string) {
	name := func(own, text string) string {
		if id != "" {
			own = id
		}
		return own + " " + text
	}
	raw := func(t *testing.T, name string) []byte {
		data, err := s.place.open(t.Context(), name)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	// spoil puts other data under the name, as a broken disk or somebody with access to the storage does.
	spoil := func(t *testing.T, name string, data []byte) {
		if err := s.place.put(t.Context(), name, data); err != nil {
			t.Fatal(err)
		}
	}
	t.Run(name("files/S1", "what was put comes back"), func(t *testing.T) {
		before := len(listed(t, s))
		for mime, content := range map[string][]byte{"image/jpeg": jpegOf(t, 1), "image/png": pngOf(t), "image/webp": webpOf(t), "application/pdf": pdf} {
			file := put(t, s, content)
			got, err := s.Open(t.Context(), file.Name)
			if err != nil || !bytes.Equal(got, content) || file.MIME != mime || file.Size != int64(len(content)) || file.Name != nameOf(raw(t, file.Name)) {
				t.Errorf("%s: %+v, %d bytes, %v", mime, file, len(got), err)
			}
			if again := put(t, s, content); again != file {
				t.Errorf("the second time it is %+v", again)
			}
			spoil(t, file.Name, content[:20])
			if err := s.Verify(t.Context(), file.Name); !errors.Is(err, ErrDamaged) {
				t.Error("it is not damaged:", err)
			}
			put(t, s, content)
			if err := s.Verify(t.Context(), file.Name); err != nil {
				t.Error("putting it again does not repair it:", err)
			}
		}
		if n := len(listed(t, s)) - before; n != 4 {
			t.Error("files:", n)
		}
	})
	t.Run(name("files/S2", "a prescription opens with its own key only"), func(t *testing.T) {
		content := jpegOf(t, 2)
		one, key := putSecret(t, s, content)
		two, other := putSecret(t, s, content)
		got, err := s.OpenSecret(t.Context(), one.Name, key)
		if err != nil || !bytes.Equal(got, content) || one.MIME != "image/jpeg" || one.Size != int64(len(content)) {
			t.Errorf("%+v, %d bytes, %v", one, len(got), err)
		}
		row, err := KeyFrom(key.Bytes())
		if err != nil {
			t.Fatal(err)
		}
		if got, err := s.OpenSecret(t.Context(), one.Name, row); err != nil || !bytes.Equal(got, content) {
			t.Error("not with the key from the row:", err)
		}
		if one.Name == two.Name || bytes.Equal(key.Bytes(), other.Bytes()) || one.Name == nameOf(content) || two.Name == nameOf(content) {
			t.Error("the names or the keys say that it is the same picture")
		}
		stored := raw(t, one.Name)
		for from := 0; from+16 <= len(content); from += 16 {
			if bytes.Contains(stored, content[from:from+16]) {
				t.Fatal("a part of the picture is in the storage")
			}
		}
		for what, wrong := range map[string]Key{"the key of another file": other, "no key": {}} {
			if got, err := s.OpenSecret(t.Context(), one.Name, wrong); !errors.Is(err, ErrKey) || got != nil {
				t.Errorf("%s: %d bytes, %v", what, len(got), err)
			}
		}
		if got, err := s.Open(t.Context(), one.Name); !errors.Is(err, ErrKey) || got != nil {
			t.Errorf("Open: %d bytes, %v", len(got), err)
		}
	})
	t.Run(name("files/S3", "a file that was changed does not open"), func(t *testing.T) {
		secret, key := putSecret(t, s, jpegOf(t, 3))
		plain := put(t, s, jpegOf(t, 3))
		another, _ := putSecret(t, s, jpegOf(t, 3))
		good, wrong := raw(t, secret.Name), raw(t, another.Name)
		for what, data := range spoiled(good, wrong) {
			spoil(t, secret.Name, data)
			if got, err := s.OpenSecret(t.Context(), secret.Name, key); !errors.Is(err, ErrDamaged) || got != nil {
				t.Errorf("%s: %d bytes, %v", what, len(got), err)
			}
			if err := s.Verify(t.Context(), secret.Name); !errors.Is(err, ErrDamaged) {
				t.Errorf("%s without the key: %v", what, err)
			}
		}
		spoil(t, plain.Name, append(raw(t, plain.Name), 0))
		if got, err := s.Open(t.Context(), plain.Name); !errors.Is(err, ErrDamaged) || got != nil {
			t.Errorf("not secret: %d bytes, %v", len(got), err)
		}
	})
	t.Run(name("files/S9", "list and remove"), func(t *testing.T) {
		one, two := put(t, s, jpegOf(t, 4)), put(t, s, jpegOf(t, 5))
		all := listed(t, s)
		for _, file := range []File{one, two} {
			if at, ok := all[file.Name]; !ok || time.Since(at).Abs() > time.Minute {
				t.Error(file.Name, "is not there or has another time:", at)
			}
		}
		for range 2 {
			if err := s.Remove(t.Context(), one.Name); err != nil {
				t.Error(err)
			}
		}
		if _, err := s.Open(t.Context(), one.Name); !errors.Is(err, ErrMissing) || errors.Is(err, ErrUnavailable) {
			t.Error("Open after Remove:", err)
		}
		if after := listed(t, s); len(after) != len(all)-1 || after[two.Name].IsZero() {
			t.Error("left:", len(after), "of", len(all))
		}
	})
}

// spoiled is what can happen to a stored file.
func spoiled(data, other []byte) map[string][]byte {
	const at, size = 100, 4096
	bit := bytes.Clone(data)
	bit[at] ^= 1
	swapped := bytes.Clone(data)
	copy(swapped[at:], data[at+size:at+2*size])
	copy(swapped[at+size:], data[at:at+size])
	return map[string][]byte{
		"one bit":       bit,
		"cut":           data[:len(data)-1],
		"cut to a step": data[:len(data)-step],
		"empty":         {},
		"longer":        append(bytes.Clone(data), 0),
		"swapped":       swapped,
		"a part gone":   append(bytes.Clone(data[:at]), data[at+size:]...),
		"another file":  other,
	}
}

func TestSealWithoutTheName(t *testing.T) {
	sealed, key, err := seal(jpegOf(t, 6))
	if err != nil {
		t.Fatal(err)
	}
	other, _, err := seal(jpegOf(t, 6))
	if err != nil {
		t.Fatal(err)
	}
	for what, data := range spoiled(sealed, other) {
		if got, err := unseal(data, key); err == nil || got != nil {
			t.Errorf("files/S3 %s: the encryption itself lets %d bytes out", what, len(got))
		}
	}
	for _, size := range []int{0, 1, step - 1, step, step + 1, MaxSize} {
		content := bytes.Repeat([]byte{1}, size)
		sealed, key, err := seal(content)
		if err != nil {
			t.Fatal(err)
		}
		if got, err := unseal(sealed, key); err != nil || !bytes.Equal(got, content) {
			t.Errorf("files/S2 %d bytes come back as %d: %v", size, len(got), err)
		}
		if len(sealed) > maxStored || (len(sealed)-len(form)-12-16)%step != 0 {
			t.Errorf("files/S2 %d bytes are stored as %d, which tells their number", size, len(sealed))
		}
	}
	if _, err := KeyFrom(make([]byte, 16)); !errors.Is(err, ErrKey) {
		t.Error("files/S2 a short key:", err)
	}
}

func TestKeyIsNotShown(t *testing.T) {
	key, err := KeyFrom([]byte("0123456789abcdef0123456789abcdef"))
	if err != nil {
		t.Fatal(err)
	}
	const account, secret = "MADEUPACCOUNT", "made-up-secret"
	s, err := S3("https://files.example/shop", "us-east-1", account, secret)
	if err != nil {
		t.Fatal(err)
	}
	type row struct {
		Key   key2
		inner Key
		S     *Store
	}
	for _, value := range []any{key, &key, row{key2(key), key, s}, []Key{key}, map[string]Key{"k": key}, s, *s, s.place} {
		shown := ""
		for _, verb := range []string{"%v", "%+v", "%#v", "%s", "%q", "%x", "%X", "%d"} {
			shown += fmt.Sprintf(verb, value) + "\n"
		}
		text, _ := json.Marshal(value)
		shown += string(text) + logged(t, fmt.Errorf("%v: %w", value, ErrKey))
		for _, no := range []string{"0123456789abcdef", "30313233", "48 49 50 51", "0x30, 0x31", account, secret, fmt.Sprintf("%x", secret)} {
			if strings.Contains(shown, no) {
				t.Errorf("files/S4 %T shows %s: %s", value, no, shown)
			}
		}
	}
}

type key2 Key

func TestFolder(t *testing.T) {
	behaves(t, Folder(t.TempDir()), "")

	t.Run("files/S1 the same file again counts as new", func(t *testing.T) {
		dir := t.TempDir()
		s := Folder(dir)
		file := put(t, s, pdf)
		old := time.Now().Add(-100 * time.Hour)
		again := func() {
			t.Helper()
			if err := os.Chtimes(filepath.Join(dir, file.Name), old, old); err != nil {
				t.Fatal(err)
			}
			put(t, s, pdf)
			if at := listed(t, s)[file.Name]; time.Since(at) > time.Minute {
				t.Error("it is from", at)
			}
		}
		again()
		// As on Windows, when somebody reads the file.
		s.place.(*folder).rename = func(*os.Root, string, string) error { return fs.ErrPermission }
		again()
		if err := os.WriteFile(filepath.Join(dir, file.Name), []byte("damaged"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := s.Put(t.Context(), bytes.NewReader(pdf)); !errors.Is(err, ErrUnavailable) {
			t.Error("a damaged file that cannot be replaced:", err)
		}
	})
	t.Run("files/S7 a write that is interrupted", func(t *testing.T) {
		dir := t.TempDir()
		s := Folder(dir)
		f := s.place.(*folder)
		var steps []string
		whole := func(name string) {
			entries, err := os.ReadDir(dir)
			if err != nil {
				t.Fatal(err)
			}
			for _, e := range entries {
				if data, err := fs.ReadFile(os.DirFS(dir), e.Name()); names.MatchString(e.Name()) && (err != nil || nameOf(data) != e.Name()) {
					t.Errorf("%s: a file with a real name is not whole", name)
				}
			}
		}
		rename := f.rename
		f.sync = func(file *os.File) error {
			info, err := file.Stat()
			if err != nil {
				return err
			}
			if info.IsDir() {
				steps = append(steps, "sync folder")
			} else {
				steps = append(steps, fmt.Sprint("sync ", info.Size()))
			}
			whole("before sync")
			return file.Sync()
		}
		f.rename = func(root *os.Root, from, to string) error {
			steps = append(steps, "rename")
			return rename(root, from, to)
		}
		file := put(t, s, pdf)
		if err := s.Remove(t.Context(), file.Name); err != nil {
			t.Fatal(err)
		}
		if got, want := strings.Join(steps, ", "), "rename, sync folder, sync folder"; !windows && got != fmt.Sprintf("sync %d, %s", len(pdf), want) {
			t.Errorf("the steps are %s, want to %s", got, want)
		} else if want := fmt.Sprintf("sync %d, rename, sync %[1]d", len(pdf)); windows && got != want { // it cannot do that for a folder
			t.Errorf("the steps are %s, want %s", got, want)
		}
		f.sync = func(*os.File) error { return errors.New("the disk is gone") }
		if _, err := s.Put(t.Context(), bytes.NewReader(pngOf(t))); !errors.Is(err, ErrUnavailable) {
			t.Error("it says that it is done:", err)
		}
		if entries, _ := os.ReadDir(dir); len(entries) != 0 {
			t.Error("something is left:", entries)
		}
	})
	t.Run("files/S7 what an interrupted write leaves behind", func(t *testing.T) {
		dir := own(t)
		const old, busy, foreign = "incoming-ABCDEFGHIJKLMNOPQRSTUVWXYZ", "incoming-ZYXWVUTSRQPONMLKJIHGFEDCBA", "incoming-notes.txt"
		for _, name := range []string{old, busy, foreign} {
			if err := os.WriteFile(filepath.Join(dir, name), []byte("half"), 0o600); err != nil {
				t.Fatal(err)
			}
			if at := time.Now().Add(-2 * time.Hour); name != busy {
				if err := os.Chtimes(filepath.Join(dir, name), at, at); err != nil {
					t.Fatal(err)
				}
			}
		}
		s := Folder(dir)
		if all := listed(t, s); len(all) != 0 {
			t.Error("half files are in the list:", all)
		}
		// The disk is full until something is removed.
		f := s.place.(*folder)
		sync := f.sync
		f.sync = func(file *os.File) error {
			if _, err := os.Stat(filepath.Join(dir, old)); err == nil {
				return syscall.ENOSPC
			}
			return sync(file)
		}
		if err := s.Check(t.Context()); !inOrder(err) {
			t.Fatal(err)
		}
		var left []string
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			left = append(left, e.Name())
		}
		if got := strings.Join(left, " "); got != busy+" "+foreign {
			t.Error("left:", got)
		}
	})
	t.Run("files/S8 names that lead outside", func(t *testing.T) {
		dir := t.TempDir()
		outside := filepath.Join(dir, nameOf(pdf))
		if err := os.WriteFile(outside, pdf, 0o600); err != nil {
			t.Fatal(err)
		}
		inside := filepath.Join(dir, "files")
		if err := os.Mkdir(inside, 0o700); err != nil {
			t.Fatal(err)
		}
		s := Folder(inside)
		for _, name := range []string{"", ".", "..", "../" + nameOf(pdf), outside, `..\` + nameOf(pdf), strings.ToUpper(nameOf(pdf)), nameOf(pdf) + "\n", nameOf(pdf)[1:]} {
			_, one := s.Open(t.Context(), name)
			for _, err := range []error{one, s.Verify(t.Context(), name), s.Remove(t.Context(), name)} {
				if !errors.Is(err, ErrName) {
					t.Errorf("%q: %v", name, err)
				}
			}
		}
		if err := os.Symlink(outside, filepath.Join(inside, nameOf(pdf))); windows && err != nil {
			return // not every account may make a link there
		} else if err != nil {
			t.Fatal(err)
		}
		if data, err := s.Open(t.Context(), nameOf(pdf)); err == nil {
			t.Errorf("a link gives %d bytes from outside", len(data))
		}
		if all := listed(t, s); len(all) != 0 {
			t.Error("the link is in the list")
		}
		if err := s.Remove(t.Context(), nameOf(pdf)); err != nil {
			t.Error(err)
		}
		if _, err := os.Stat(outside); err != nil {
			t.Error("the file outside is gone:", err)
		}
	})
	t.Run("files/S8 other accounts cannot read a file", func(t *testing.T) {
		dir := t.TempDir()
		s := Folder(dir)
		for _, file := range []File{put(t, s, pdf), put(t, s, pngOf(t))} {
			info, err := os.Stat(filepath.Join(dir, file.Name))
			if err != nil || info.Mode().Perm() != 0o600 && !windows {
				t.Error(info.Mode(), err)
			}
		}
	})
	t.Run("files/S9 what is not ours stays out of the list", func(t *testing.T) {
		dir := t.TempDir()
		for _, name := range []string{".DS_Store", "notes.txt", strings.ToUpper(nameOf(pdf))} {
			if err := os.WriteFile(filepath.Join(dir, name), pdf, 0o600); err != nil {
				t.Fatal(err)
			}
		}
		if err := os.Mkdir(filepath.Join(dir, nameOf(nil)), 0o700); err != nil {
			t.Fatal(err)
		}
		if all := listed(t, Folder(dir)); len(all) != 0 {
			t.Error(all)
		}
	})
}

func TestCheckOfAFolder(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "missing")
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	locked := filepath.Join(t.TempDir(), "locked")
	if err := os.Mkdir(locked, 0o500); err != nil {
		t.Fatal(err)
	}
	notWritable := errRight
	if at, err := os.CreateTemp(locked, "x"); err == nil { // root and Windows can write there all the same
		notWritable = nil
		if err := errors.Join(at.Close(), os.Remove(at.Name())); err != nil {
			t.Fatal(err)
		}
	}
	changing, restored := own(t), own(t)
	rights := func(path string, mode fs.FileMode) {
		if err := os.Chmod(path, mode); err != nil {
			t.Fatal(err)
		}
	}
	rights(changing, 0o777)
	if err := os.WriteFile(filepath.Join(restored, nameOf(pdf)), pdf, 0o600); err != nil {
		t.Fatal(err)
	}
	rights(filepath.Join(restored, nameOf(pdf)), 0o644)
	others := errOpen
	if windows {
		others = nil // it does not tell
	}
	full := Folder(own(t))
	full.place.(*folder).sync = func(*os.File) error { return &fs.PathError{Op: "sync", Path: "x", Err: syscall.ENOSPC} }
	shared := Folder(own(t))
	shared.place.(*folder).rename = func(root *os.Root, from, to string) error { // as on a disk that gives all files the same rights
		return errors.Join(root.Rename(from, to), root.Chmod(to, 0o644))
	}
	for _, c := range []struct {
		name string
		s    *Store
		want error
	}{
		{"no folder", Folder(missing), errNoFolder},
		{"a file", Folder(file), errNoFolder},
		{"not writable", Folder(locked), notWritable},
		{"full", full, errFull},
		{"others can read it", shared, others},
		{"others can change the folder", Folder(changing), others},
		{"others can read a file from a backup", Folder(restored), others},
		{"good", Folder(own(t)), nil},
	} {
		t.Run("files/S12 "+c.name, func(t *testing.T) {
			err := c.s.Check(t.Context())
			if c.want == nil && !inOrder(err) || c.want != nil && (!errors.Is(err, c.want) || !errors.Is(err, ErrUnavailable)) {
				t.Fatal(err)
			}
			if c.want == nil {
				all := listed(t, c.s)
				delete(all, nameOf(pdf)) // the one from the backup
				if len(all) != 0 {
					t.Error("the file of the check is left")
				}
			}
			if c.want != nil {
				if text := logged(t, err); !strings.Contains(text, `"files: the storage cannot be used now"`) || strings.Count(text, `"files: `) != 2 {
					t.Error("the log does not say why:", text)
				}
			}
		})
	}
	if _, err := os.Stat(missing); err == nil {
		t.Error("files/S12 it made the folder")
	}
}

func TestStoppedRequest(t *testing.T) {
	ctx, stop := context.WithCancel(t.Context())
	stop()
	s, err := S3("http://127.0.0.1:1/shop", "us-east-1", "a", "b")
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []*Store{s, Folder(t.TempDir())} {
		if _, err := s.Open(ctx, nameOf(pdf)); !errors.Is(err, context.Canceled) || !errors.Is(err, ErrUnavailable) {
			t.Error("files/S11", err)
		}
	}
}

// hanging begins work on a name that stops until goOn is called, and leaves before that, as a caller who gives up.
func hanging(t *testing.T, f *folder, name string, then func(*os.Root) error) (goOn func()) {
	t.Helper()
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	answer, ended := make(chan struct{}), make(chan struct{})
	if err := f.in(ctx, name, func(root *os.Root, _ func()) error {
		defer close(ended)
		stop()
		<-answer
		return then(root)
	}); !errors.Is(err, context.Canceled) || !errors.Is(err, ErrUnavailable) {
		t.Fatal("files/S11 the caller stops while the disk does not answer:", err)
	}
	return func() { close(answer); soon.From(t, "the end of the work that was given up", ended) }
}

func nothing(*os.Root) error { return nil }

func TestDiskThatDoesNotAnswer(t *testing.T) {
	s := Folder(t.TempDir())
	f := s.place.(*folder)
	file := put(t, s, pdf)
	f.wait = 50 * time.Millisecond
	answer := make(chan struct{})
	var calls atomic.Int32
	f.sync = func(*os.File) error {
		if calls.Add(1) == 1 {
			<-answer
		}
		return nil
	}
	if _, err := s.Put(t.Context(), bytes.NewReader(pdf)); !errors.Is(err, errDisk) || !errors.Is(err, ErrUnavailable) {
		t.Error("files/S11", err)
	}
	close(answer)
	f.wait = time.Minute
	if err := s.Verify(t.Context(), file.Name); err != nil {
		t.Error("files/S11 it does not work again:", err)
	}
	// Something slow is not stuck.
	f.wait = 2 * time.Second // as in files/S47
	if err := f.in(t.Context(), all, func(_ *os.Root, going func()) error {
		for range 25 {
			time.Sleep(100 * time.Millisecond)
			going()
		}
		return nil
	}); err != nil {
		t.Error("files/S11 it is given up while it goes on:", err)
	}
}

func TestWorkThatWasGivenUp(t *testing.T) {
	s := Folder(own(t))
	f := s.place.(*folder)
	file := put(t, s, pdf)

	goOn := hanging(t, f, file.Name, func(root *os.Root) error { return root.Remove(file.Name) })
	f.wait = 50 * time.Millisecond
	_, again := s.Put(t.Context(), bytes.NewReader(pdf))
	_, open := s.Open(t.Context(), file.Name)
	for call, err := range map[string]error{"put": again, "open": open, "verify": s.Verify(t.Context(), file.Name), "remove": s.Remove(t.Context(), file.Name)} {
		if !errors.Is(err, context.DeadlineExceeded) || !errors.Is(err, ErrUnavailable) {
			t.Errorf("files/S15 %s before the removal has ended: %v", call, err)
		}
	}
	f.wait = time.Minute
	if err := s.Check(t.Context()); !inOrder(err) {
		t.Error("files/S15 the other files have to wait too:", err)
	}
	stored := make(chan error, 1)
	go func() {
		_, err := s.Put(t.Context(), bytes.NewReader(pdf))
		stored <- err
	}()
	time.Sleep(100 * time.Millisecond)
	goOn()
	if err := errors.Join(soon.From(t, "the new file", stored), s.Verify(t.Context(), file.Name)); err != nil {
		t.Error("files/S15 the old removal took the new file:", err)
	}
}

func TestTooMuchWorkThatHangs(t *testing.T) {
	s := Folder(own(t))
	f := s.place.(*folder)
	var goOn []func()
	for i := range most {
		goOn = append(goOn, hanging(t, f, fmt.Sprint(i), nothing))
	}
	begin := time.Now()
	_, err := s.Put(t.Context(), bytes.NewReader(pdf))
	if !errors.Is(err, errCrowded) || !errors.Is(err, ErrUnavailable) || time.Since(begin) > 5*time.Second {
		t.Error("files/S16", err)
	}
	if text := logged(t, err); !strings.Contains(text, "too much earlier work") {
		t.Error("files/S16", text)
	}
	for _, end := range goOn {
		end()
	}
	for end := time.Now().Add(10 * time.Second); errors.Is(err, errCrowded) && time.Now().Before(end); {
		_, err = s.Put(t.Context(), bytes.NewReader(pdf))
	}
	if err != nil {
		t.Error("files/S16 it does not work again:", err)
	}
}

func TestPanicInTheStorage(t *testing.T) {
	s := Folder(own(t))
	f := s.place.(*folder)
	real := f.sync
	f.sync = func(*os.File) error { panic("made up") }
	_, err := s.Put(t.Context(), bytes.NewReader(pdf))
	if !errors.Is(err, ErrUnavailable) {
		t.Error("files/S17", err)
	}
	if text := logged(t, err); !strings.Contains(text, "TestPanicInTheStorage") || strings.Contains(text, "made up") {
		t.Error("files/S17 the log does not say where, or says too much:", text)
	}
	f.sync = real
	if _, err := s.Put(t.Context(), bytes.NewReader(pdf)); err != nil {
		t.Error("files/S17 it does not work again:", err)
	}
}

func TestSameFileAtTheSameTime(t *testing.T) {
	dir := t.TempDir()
	content := jpegOf(t, 9)
	name := put(t, Folder(dir), content).Name
	failed := make(chan error, 100)
	for range 4 { // each as a machine of its own
		s := Folder(dir)
		go func() {
			for range 25 {
				_, put := s.Put(t.Context(), bytes.NewReader(content))
				failed <- errors.Join(put, s.Verify(t.Context(), name))
			}
		}()
	}
	for range 100 {
		if err := soon.From(t, "one of the files", failed); err != nil {
			t.Error("files/S14", err)
		}
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 {
		t.Error("files/S14 files:", len(entries), err)
	}
}
