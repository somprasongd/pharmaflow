package main

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"

	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

var errTwoStorages = errors.New("ตั้ง PF_FILES_DIR พร้อมกับค่าที่ขึ้นต้นด้วย PF_FILES_S3_ ให้เหลืออย่างเดียว เพราะไฟล์อยู่ได้ที่เดียว")

func knownFiles() {
	files.KnownToLog()
	log.Known(errTwoStorages, "files: both a folder and S3 are set, choose one")
}

// storage reads where files are kept. A setting that makes no sense stops the start, while somebody is there to
// correct it. Whether the storage answers does not: tryStorage says that.
func storage() (*files.Store, error) {
	const address, account, code, region = "PF_FILES_S3_URL", "PF_FILES_S3_KEY_ID", "PF_FILES_S3_SECRET", "PF_FILES_S3_REGION"
	folder := os.Getenv("PF_FILES_DIR")
	if os.Getenv(address)+os.Getenv(account)+os.Getenv(code)+os.Getenv(region) == "" {
		return files.Folder(cmp.Or(folder, filesFolder())), nil
	}
	if folder != "" {
		return nil, errTwoStorages
	}
	for _, name := range []string{address, account, code} {
		if os.Getenv(name) == "" {
			return nil, missing(name)
		}
	}
	store, err := files.S3(os.Getenv(address), cmp.Or(os.Getenv(region), "us-east-1"), os.Getenv(account), os.Getenv(code))
	switch {
	case errors.Is(err, files.ErrAccount):
		return nil, fmt.Errorf("%s, %s หรือ %s ใช้ไม่ได้: %w", account, code, region, err)
	case err != nil:
		return nil, fmt.Errorf("%s ใช้ไม่ได้: %w", address, err)
	}
	return store, nil
}

func filesFolder() string {
	if runtime.GOOS == "windows" {
		return filepath.Join(os.Getenv("ProgramData"), "PharmaFlow", "files")
	}
	return "/var/lib/pharmaflow/files"
}

// tryStorage says in the log whether files can be kept.
func tryStorage(ctx context.Context, store *files.Store) {
	err := guarded(func() error { return store.Check(ctx) })
	switch {
	case ctx.Err() != nil: // the server is stopping
	case err == nil:
		log.Info(ctx, "pictures and files can be kept and opened. Of what others may do, only this was tried and is refused: in a folder, that another account changes it or opens a file; in S3, that somebody without an account opens, lists, writes or removes one")
	case errors.Is(err, files.ErrUnchecked):
		log.Warn(ctx, "it is not known whether others can get at the pictures and files", log.Err(err))
	default:
		log.Error(ctx, "the storage of pictures and files is not in order. The shop can sell without it", log.Err(err))
	}
}
