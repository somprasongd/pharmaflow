package files

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"sync"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/files/internal/filesdb"
)

// Kind is what a file shows, as platform.file_object has it.
type Kind string

const (
	Logo         Kind = "logo"
	Prescription Kind = "prescription"
)

// sealed has every kind that can be kept, and whether it is health data: that is encrypted, and each time somebody opens
// it leaves an entry. The table knows more kinds. One is added here by the job that builds what it belongs to, together
// with who may open it (internal/server/files.go) and, when it is not of one shop, another platform.add_file.
var sealed = map[Kind]bool{Logo: false, Prescription: true}

var (
	ErrKind = errors.New("files: no rule says yet how this kind of file is kept")
	ErrNone = errors.New("files: there is no such file for this shop")
	ErrBusy = errors.New("files: too many files are open")
)

const (
	fileAdded  = "file.added"
	fileOpened = "file.opened"
)

// Sentences say in Thai what each action in the audit log means, for the page that shows it.
var Sentences = map[string]string{fileAdded: "เก็บไฟล์", fileOpened: "เปิดดูไฟล์"}

// MostOpen is how many files are in memory at once, from before one is read until it was sent. Reading and decrypting
// one of 10 MB takes up to some 35 MB for a moment, so all of them stay below about 140 MB.
const MostOpen = 4

// Shelf keeps each file together with its row. It is the only way for the program to keep or open one: nothing else
// calls Put, PutSecret, Open or OpenSecret of a Store.
type Shelf struct {
	db    *db.DB
	store *Store
	open  chan struct{} // has one for each file in memory
	wait  time.Duration // for a place there
	check time.Duration // for the storage while a transaction is open
}

func NewShelf(d *db.DB, s *Store) *Shelf {
	return &Shelf{db: d, store: s, open: make(chan struct{}, MostOpen), wait: 3 * time.Second, check: 5 * time.Second}
}

// Add keeps a file for the shop of who. The kind decides whether it is encrypted. Refer saves the number of its row in
// what the file belongs to, in the same transaction, so that there is no row that nothing refers to. The caller has
// checked that who may add one, and has no transaction open: the storage can be slow.
//
// The file is stored first. When the rest fails, it stays without a row, and that does no harm: nobody can open it,
// because Open begins with the row, and nothing can read a prescription, because its key was only here. After any error
// the caller sends the file again. What stays is removed by the weekly check, which is not built yet.
func (s *Shelf) Add(ctx context.Context, who db.Actor, kind Kind, from io.Reader, refer func(context.Context, *db.Tx, int64) error) (id int64, err error) {
	secret, known := sealed[kind]
	if !known {
		return 0, ErrKind
	}
	if db.InTx(ctx) {
		return 0, db.ErrNested
	}
	var file File
	var key Key // without one it gives nil, which is null in the row
	if secret {
		file, key, err = s.store.PutSecret(ctx, from)
	} else {
		file, err = s.store.Put(ctx, from)
	}
	if err != nil {
		return 0, err
	}
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := audit.Do(ctx, tx, fileAdded, ""); err != nil {
			return err
		}
		id, err = filesdb.New(tx).AddFile(ctx, filesdb.AddFileParams{Kind: string(kind), StorageKey: file.Name, Mime: file.MIME, Size: file.Size, EncryptionKey: key.Bytes()})
		if err == nil && !secret { // no other row has the name of an encrypted one
			err = s.stillThere(ctx, file.Name)
		}
		if err != nil {
			return err
		}
		return refer(ctx, tx, id)
	})
	if err != nil {
		return 0, err
	}
	return id, nil
}

// stillThere looks again for a file that another row may have had too, and that may have been removed since Put. AddFile
// holds its name, so from here on nobody removes it (docs/design/08-tech-stack.md section 11). A transaction is open, so
// it gives up soon, and Add calls it before refer changes any row of the caller.
func (s *Shelf) stillThere(ctx context.Context, name string) error {
	ctx, stop := context.WithTimeout(ctx, s.check)
	defer stop()
	err := s.store.Verify(ctx, name)
	if errors.Is(err, ErrMissing) {
		return ErrUnavailable // sent again, it is stored again
	}
	return err
}

// Opened is a file in memory. Close gives its place to the next one, so close it when it was sent.
type Opened struct {
	*bytes.Reader
	MIME  string
	leave func()
}

func (o *Opened) Close() error {
	o.leave()
	return nil
}

// Open gives one file of this kind that the shop of who may see. The caller has checked that who may open this kind.
// ErrNone does not say whether there is such a file elsewhere, and ErrBusy comes before anybody looked. Health data is
// given only after the entry about who opened it was saved.
func (s *Shelf) Open(ctx context.Context, who db.Actor, kind Kind, id int64) (file *Opened, err error) {
	secret, known := sealed[kind]
	if !known {
		return nil, ErrNone
	}
	select {
	case s.open <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(s.wait):
		return nil, ErrBusy
	}
	leave := sync.OnceFunc(func() { <-s.open })
	defer func() {
		if file == nil { // also after a panic, which the server survives
			leave()
		}
	}()
	ctx, stop := context.WithTimeout(ctx, time.Minute) // a storage that hangs does not keep the place
	defer stop()
	content, mime, err := s.read(ctx, who, kind, id, secret)
	if err == nil && secret {
		err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
			return audit.Event(ctx, tx, fileOpened, "", audit.Row{Table: "platform.file_object", ID: id})
		})
	}
	if err != nil {
		return nil, err
	}
	return &Opened{bytes.NewReader(content), mime, leave}, nil
}

func (s *Shelf) read(ctx context.Context, who db.Actor, kind Kind, id int64, secret bool) (content []byte, mime string, err error) {
	var row filesdb.OpenFileRow
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		row, err = filesdb.New(r).OpenFile(ctx, filesdb.OpenFileParams{ID: id, Kind: string(kind)})
		return err
	})
	switch {
	case db.NoRow(err):
		return nil, "", ErrNone
	case err != nil:
		return nil, "", err
	case !secret:
		content, err = s.store.Open(ctx, row.StorageKey)
		return content, row.Mime, err
	}
	key, err := KeyFrom(row.EncryptionKey)
	if err != nil {
		return nil, "", fmt.Errorf("file %d: %w", id, err)
	}
	content, err = s.store.OpenSecret(ctx, row.StorageKey, key)
	return content, row.Mime, err
}
