package log

import (
	"cmp"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"sync"
)

// The limit is fixed so that nobody can turn it off: a full disk stops PostgreSQL, and then the shop.
const (
	maxFile  = 5 << 20
	maxTotal = 10 * maxFile
)

const attempts = 3

// files writes lines to numbered files and removes the oldest ones. A file never gets another name:
// Windows does not allow that while a program has it open. The highest number is the newest.
//
// Two programs may use one folder, as during an upgrade (ADR 0016): the system puts each line at the
// end in one piece, and before each line files looks at what is really there.
type files struct {
	folder            string
	maxFile, maxTotal int64
	stderr            io.Writer
	remove, empty     func(*os.Root, string) error // a test makes them fail

	mu      sync.Mutex
	file    *os.File
	info    fs.FileInfo // of file, to see that the name still leads to it
	failing bool
}

func newFiles(folder string, maxFile, maxTotal int64, stderr io.Writer) *files {
	if full, err := filepath.Abs(folder); err == nil {
		folder = full
	}
	return &files{folder: folder, maxFile: maxFile, maxTotal: maxTotal, stderr: stderr, remove: (*os.Root).Remove, empty: empty}
}

// Write takes one whole line. It never fails: a line that no file takes goes to stderr, and the next
// line tries the folder again.
func (f *files) Write(line []byte) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	err := f.append(line)
	for try := 1; err != nil && try < attempts; try++ {
		err = f.append(line) // looks at the folder anew: another program may have changed it just now
	}
	if err != nil {
		if !f.failing {
			_, _ = fmt.Fprintf(f.stderr, "เขียน log ที่ %s ไม่ได้ โปรแกรมยังทำงานต่อ และแสดง log ที่นี่แทนจนกว่าจะเขียนได้: %v\n", f.folder, err)
		}
		_, _ = f.stderr.Write(line)
	}
	f.failing = err != nil
	return len(line), nil
}

func (f *files) Close() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.close()
}

func (f *files) close() {
	if f.file != nil {
		_ = f.file.Close()
		f.file = nil
	}
}

func (f *files) append(line []byte) error {
	if !f.fits(int64(len(line))) {
		f.close()
		if err := f.open(int64(len(line))); err != nil {
			return err
		}
	}
	if _, err := f.file.Write(line); err != nil {
		f.close()
		return err
	}
	return nil
}

// fits reports whether the open file is still the one in the folder and has room.
func (f *files) fits(size int64) bool {
	if f.file == nil {
		return false
	}
	now, err := os.Stat(filepath.Join(f.folder, f.info.Name()))
	return err == nil && os.SameFile(now, f.info) && now.Size()+size <= f.maxFile
}

var fileName = regexp.MustCompile(`^pharmaflow-(\d{6,12})\.log$`)

type numbered struct {
	name string
	no   int64
	size int64
}

// open takes the newest file if it has room, or else the next number, and makes room in the folder.
func (f *files) open(size int64) error {
	if err := os.MkdirAll(f.folder, 0o700); err != nil {
		return err
	}
	root, err := os.OpenRoot(f.folder)
	if err != nil {
		return err
	}
	defer root.Close()
	old, highest, err := list(root)
	if err != nil {
		return err
	}
	name, flag := fmt.Sprintf("pharmaflow-%06d.log", highest+1), os.O_CREATE|os.O_EXCL
	if n := len(old) - 1; n >= 0 && old[n].no == highest && old[n].size+size <= f.maxFile {
		name, flag, old = old[n].name, 0, old[:n]
	}
	if err := f.makeRoom(root, old); err != nil {
		return err
	}
	const write = os.O_RDWR | os.O_APPEND
	file, err := root.OpenFile(name, flag|write, 0o600)
	if errors.Is(err, fs.ErrExist) {
		// The other program was first. Without O_EXCL macOS sometimes answers that there is no such
		// file when two programs make it at the same moment.
		file, err = root.OpenFile(name, write, 0o600)
	}
	if err != nil {
		return err
	}
	info, err := file.Stat()
	if err == nil {
		err = endLine(file, info.Size())
	}
	if err != nil {
		return errors.Join(err, file.Close())
	}
	f.file, f.info = file, info
	return nil
}

// list returns our files, oldest first, and the highest number in use. Anything else in the folder is
// not ours to remove.
func list(root *os.Root) (found []numbered, highest int64, err error) {
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return nil, 0, err
	}
	for _, e := range entries {
		m := fileName.FindStringSubmatch(e.Name())
		if m == nil {
			continue
		}
		no, err := strconv.ParseInt(m[1], 10, 64)
		if err != nil {
			return nil, 0, err
		}
		highest = max(highest, no)
		info, err := root.Lstat(e.Name())
		if errors.Is(err, fs.ErrNotExist) {
			continue // the other program has just removed it
		}
		if err != nil {
			return nil, 0, err
		}
		if info.Mode().IsRegular() {
			found = append(found, numbered{e.Name(), no, info.Size()})
		}
	}
	slices.SortFunc(found, func(a, b numbered) int { return cmp.Compare(a.no, b.no) })
	return found, highest, nil
}

// makeRoom removes the oldest files until a full new one fits under the limit. One that cannot be
// removed, because another program has it open, is emptied, and if that fails too the next one goes.
func (f *files) makeRoom(root *os.Root, old []numbered) error {
	total := f.maxFile
	for _, o := range old {
		total += o.size
	}
	var failed error
	for _, o := range old {
		if total <= f.maxTotal {
			return nil
		}
		err := f.remove(root, o.name)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			if err = f.empty(root, o.name); err != nil {
				failed = errors.Join(failed, err)
				continue
			}
		}
		total -= o.size
	}
	if total > f.maxTotal {
		return fmt.Errorf("ลบไฟล์ log เก่าไม่ได้: %w", failed)
	}
	return nil
}

func empty(root *os.Root, name string) error {
	file, err := root.OpenFile(name, os.O_WRONLY|os.O_TRUNC, 0)
	if err != nil {
		return err
	}
	return file.Close()
}

// endLine ends a line that was cut off when the power or the disk failed, so that the next one is whole.
func endLine(file *os.File, size int64) error {
	if size == 0 {
		return nil
	}
	last := make([]byte, 1)
	if _, err := file.ReadAt(last, size-1); err != nil {
		return err
	}
	if last[0] == '\n' {
		return nil
	}
	_, err := file.Write([]byte("\n"))
	return err
}
