//go:build windows

package helper

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// The Windows service cannot see the user's Google Drive folder, so the helper, which runs as that user,
// copies finished (already encrypted) backups there.
func (s *server) offsiteLoop(ctx context.Context) {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		s.mu.Lock()
		s.copyOffsite()
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (s *server) copyOffsite() {
	if s.conf.OffsiteDir == "" || s.conf.BackupFrom == "" {
		return
	}
	if _, err := os.Stat(s.conf.OffsiteDir); err != nil {
		s.lastErr = "ไม่พบโฟลเดอร์ " + s.conf.OffsiteDir
		return
	}
	l, _ := filepath.Glob(filepath.Join(s.conf.BackupFrom, "pharmaflow-*.pfbak"))
	if len(l) == 0 {
		s.lastErr = ""
		return
	}
	sort.Strings(l)
	src := l[len(l)-1]
	dst := filepath.Join(s.conf.OffsiteDir, filepath.Base(src))
	a, err := os.Stat(src)
	if err == nil {
		if b, e := os.Stat(dst); e != nil || b.Size() != a.Size() {
			err = copyFile(src, dst)
			if err == nil {
				slog.Info("backup copied outside", "file", filepath.Base(dst))
			}
		}
	}
	if err != nil {
		s.lastErr = "คัดลอกไฟล์สำรองไม่ได้: " + err.Error()
		return
	}
	s.last, s.lastErr = filepath.Base(dst), ""
}

func copyFile(src, dst string) error {
	r, err := os.Open(src)
	if err != nil {
		return err
	}
	defer r.Close()
	w, err := os.Create(dst + ".part")
	if err != nil {
		return err
	}
	if _, err = io.Copy(w, r); err == nil {
		err = w.Sync()
	}
	if cerr := w.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(dst + ".part")
		return err
	}
	return os.Rename(dst+".part", dst)
}
