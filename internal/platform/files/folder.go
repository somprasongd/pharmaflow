package files

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"io/fs"
	"iter"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"syscall"
	"time"
)

// folder keeps every file in one folder, under its own name. The folder has to be there: when a disk is missing, a new
// folder in its place would take files that nobody finds again.
type folder struct {
	path string
	wait time.Duration // for a step on the disk: one that is on a network may never answer
	// A test looks at these two and makes them fail.
	sync   func(*os.File) error
	rename func(root *os.Root, from, to string) error
}

// Folder is a storage in a folder of this machine.
func Folder(path string) *Store {
	if full, err := filepath.Abs(path); err == nil {
		path = full
	}
	return &Store{&folder{path: path, wait: time.Minute, sync: (*os.File).Sync, rename: (*os.Root).Rename}}
}

// A file has such a name until all of it is on the disk.
var unfinished = regexp.MustCompile(`^incoming-[A-Z2-7]{26}$`)

// abandoned is much longer than writing a file takes. Another server may be writing one while an upgrade overlaps.
const abandoned = time.Hour

// in does work in the folder, and waits for it no longer than f.wait after it began or last called going. Work that is
// given up may still end later, so nobody may look at what it leaves in variables.
func (f *folder) in(ctx context.Context, work func(root *os.Root, going func()) error) error {
	if err := ctx.Err(); err != nil {
		return &trouble{errDisk, err}
	}
	step, done := make(chan struct{}, 1), make(chan error, 1)
	going := func() {
		select {
		case step <- struct{}{}:
		default:
		}
	}
	go func() { done <- f.inside(func(root *os.Root) error { return work(root, going) }) }()
	for {
		select {
		case err := <-done:
			return err
		case <-step:
		case <-ctx.Done():
			return &trouble{errDisk, ctx.Err()}
		case <-time.After(f.wait):
			return &trouble{errDisk, context.DeadlineExceeded}
		}
	}
}

// inside opens the folder. Nothing outside of it can be reached through root, also not through a link.
func (f *folder) inside(work func(root *os.Root) error) error {
	root, err := os.OpenRoot(f.path)
	if err != nil {
		if at, failed := os.Stat(f.path); errors.Is(failed, fs.ErrNotExist) || failed == nil && !at.IsDir() {
			return &trouble{errNoFolder, err}
		}
		return &trouble{whyDisk(err), err}
	}
	err = errors.Join(work(root), root.Close())
	if err == nil || errors.Is(err, ErrMissing) || errors.Is(err, ErrUnavailable) {
		return err
	}
	return &trouble{whyDisk(err), err}
}

func whyDisk(err error) error {
	const windowsFull = syscall.Errno(112) // ERROR_DISK_FULL
	switch {
	case errors.Is(err, fs.ErrPermission):
		return errRight
	case errors.Is(err, syscall.ENOSPC) || runtime.GOOS == "windows" && errors.Is(err, windowsFull):
		return errFull
	}
	return errDisk
}

func (f *folder) put(ctx context.Context, name string, data []byte) error {
	return f.in(ctx, func(root *os.Root, _ func()) error {
		temporary := "incoming-" + rand.Text() // nobody can guess it, so it is not there yet
		file, err := root.OpenFile(temporary, os.O_WRONLY|os.O_CREATE, 0o600)
		if err != nil {
			return err
		}
		defer func() { _ = root.Remove(temporary) }() // after the rename it is not there
		_, err = file.Write(data)
		if err == nil {
			err = f.sync(file)
		}
		if err = errors.Join(err, file.Close()); err != nil {
			return err
		}
		if err := f.rename(root, temporary, name); err != nil {
			// Windows refuses when somebody reads the same file. Then it only gets a new time.
			if there, _ := read(root, name); nameOf(there) != name {
				return err
			}
			now := time.Now()
			return root.Chtimes(name, now, now)
		}
		return f.settle(root, name)
	})
}

// settle returns when the name is on the disk too. Windows cannot do that for a folder, but writes the name together
// with the file.
func (f *folder) settle(root *os.Root, name string) error {
	flag := os.O_RDWR
	if runtime.GOOS != "windows" {
		name, flag = ".", os.O_RDONLY
	}
	at, err := root.OpenFile(name, flag, 0)
	if err != nil {
		return err
	}
	defer at.Close()
	return f.sync(at)
}

func read(root *os.Root, name string) ([]byte, error) {
	file, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	return readAll(file)
}

func (f *folder) open(ctx context.Context, name string) ([]byte, error) {
	var data []byte
	if err := f.in(ctx, func(root *os.Root, _ func()) (err error) {
		data, err = read(root, name)
		if errors.Is(err, fs.ErrNotExist) {
			return ErrMissing
		}
		return err
	}); err != nil {
		return nil, err
	}
	return data, nil
}

func (f *folder) remove(ctx context.Context, name string) error {
	return f.in(ctx, func(root *os.Root, _ func()) error {
		if err := root.Remove(name); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		if runtime.GOOS == "windows" {
			return nil // the file may come back after a power cut, and is then found as one without a row
		}
		return f.settle(root, name)
	})
}

func (f *folder) list(ctx context.Context) iter.Seq2[Kept, error] {
	return func(yield func(Kept, error) bool) {
		var all []Kept
		if err := f.each(ctx, names, func(_ *os.Root, info fs.FileInfo) error {
			all = append(all, Kept{info.Name(), info.ModTime()})
			return nil
		}); err != nil {
			yield(Kept{}, err)
			return
		}
		for _, file := range all {
			if !yield(file, nil) {
				return
			}
		}
	}
}

// each calls use for every file with such a name. Anything else in the folder is not ours.
func (f *folder) each(ctx context.Context, named *regexp.Regexp, use func(*os.Root, fs.FileInfo) error) error {
	return f.in(ctx, func(root *os.Root, going func()) error {
		at, err := root.Open(".")
		if err != nil {
			return err
		}
		defer at.Close()
		for {
			entries, end := at.ReadDir(100)
			for _, e := range entries {
				if !named.MatchString(e.Name()) {
					continue
				}
				info, err := root.Lstat(e.Name())
				if errors.Is(err, fs.ErrNotExist) || err == nil && !info.Mode().IsRegular() {
					continue
				}
				if err == nil {
					err = use(root, info)
				}
				if err != nil {
					return err
				}
			}
			if errors.Is(end, io.EOF) {
				return nil
			}
			if err := errors.Join(end, ctx.Err()); err != nil {
				return err
			}
			going()
		}
	})
}

func (f *folder) tidy(ctx context.Context) error {
	return f.each(ctx, unfinished, func(root *os.Root, info fs.FileInfo) error {
		if time.Since(info.ModTime()) < abandoned {
			return nil
		}
		if err := root.Remove(info.Name()); !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	})
}

// look goes through the rights of the folder and of every file: some disks and shares give all files the same rights,
// and files that come out of a backup may have others. Windows does not say it this way.
func (f *folder) look(ctx context.Context, _ string) error {
	if runtime.GOOS == "windows" {
		return ErrUnchecked
	}
	open := func(info fs.FileInfo, rights fs.FileMode) error {
		if info.Mode().Perm()&rights != 0 {
			return &trouble{errOpen, nil}
		}
		return nil
	}
	if err := f.in(ctx, func(root *os.Root, _ func()) error {
		info, err := root.Stat(".")
		if err != nil {
			return err
		}
		return open(info, 0o022)
	}); err != nil {
		return err
	}
	return f.each(ctx, names, func(_ *os.Root, info fs.FileInfo) error { return open(info, 0o077) })
}
