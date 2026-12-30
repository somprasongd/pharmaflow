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
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// Kind is what a file shows, as platform.file_object has it.
type Kind string

const (
	Logo         Kind = "logo"
	Prescription Kind = "prescription"
	Answer       Kind = "authority_answer" // a letter that answers a question of the shop
	// ProductPicture belongs to the whole group, as the product does.
	ProductPicture Kind = "product_picture"
)

// sealed has every kind that can be kept, and whether it is health data: that is encrypted, and each time somebody opens
// it leaves an entry. The table knows more kinds. One is added here by the job that builds what it belongs to, together
// with who may open it (internal/server/files.go) and, when it is not of one shop, in platform.add_file.
var sealed = map[Kind]bool{Logo: false, Prescription: true, Answer: false, ProductPicture: false}

var (
	ErrKind = errors.New("files: no rule says yet how this kind of file is kept")
	ErrNone = errors.New("files: there is no such file for this shop")
	ErrBusy = errors.New("files: too many files are open or being stored")
)

const (
	fileOpened  = "file.opened"
	fileRemoved = "file.removed" // platform.file_removed writes it
	fileNotUsed = "file.not_used"
)

// Sentences say in Thai what each action in the audit log means, for the page that shows it.
var Sentences = map[string]string{fileOpened: "เปิดดูไฟล์", fileRemoved: "ลบไฟล์ที่ไม่มีแถวใดใช้แล้ว", fileNotUsed: "ไม่ได้ใช้รูปที่ส่งมา เพราะมีรูปอื่นบันทึกไปก่อน"}

// MostOpen is how many files that are not the picture of a product are in memory at once, from before one is read until it was sent. Reading and decrypting
// one of 10 MB takes up to some 35 MB for a moment, so all of them stay below about 140 MB.
const MostOpen = 4

// MostStored is how many files are being added at once, for the same reason. Each may wait minutes for a slow storage.
const MostStored = 2

// The pictures of products have places of their own, because a list loads many of them at once and that may not keep any
// other file waiting. One is at most 1 MB (limitsOf) and takes up to some 3.5 MB, so all of these add about 35 MB.
const (
	MostPicturesOpen   = 8
	MostPicturesStored = 2
)

// places says how many files may be in memory.
type places struct {
	open   chan struct{} // has one for each file from before it is read until it was sent
	adding chan struct{} // and one for each that is being added
}

func placesFor(open, adding int) places {
	return places{make(chan struct{}, open), make(chan struct{}, adding)}
}

// Shelf keeps each file together with its row. It is the only way for the program to keep or open one: nothing else
// calls Open or OpenSecret of a Store, and only tests call Put and PutSecret, because Add needs the name before it stores.
type Shelf struct {
	db       *db.DB
	store    *Store
	pictures places        // of products
	others   places        // of every other kind
	wait     time.Duration // for a place in one of them
	limit    time.Duration // for storing one file: 10 MB at the slowest line that section 11 allows, twice
	check    time.Duration // for looking whether it is still there
	going    time.Duration // for removing one, far below the hour of its claim
	again    time.Duration // before the comparison asks again for a file that is missing or damaged
	pause    time.Duration // for one part of the comparison
}

func NewShelf(d *db.DB, s *Store) *Shelf {
	return &Shelf{db: d, store: s, pictures: placesFor(MostPicturesOpen, MostPicturesStored), others: placesFor(MostOpen, MostStored),
		wait: 3 * time.Second, limit: 5 * time.Minute, check: 5 * time.Second,
		going: 10 * time.Minute, again: 10 * time.Second, pause: 45 * time.Minute}
}

// Add keeps a file for the shop of who, or for its group when it is the picture of a product. The kind decides whether it is encrypted. Refer saves the number of its row in
// what the file belongs to, in the same transaction, so that there is no row that nothing refers to. Action and reason
// are for audit.Do, and the module that refers to the file has the sentence of the action. The caller has checked that
// who may add one, and has no transaction open: the storage can be slow, and Add holds no connection to the database
// while it works.
//
// The name is claimed first, then the file is stored, then the row takes the place of the claim. Nobody removes a file
// with a claim or a row (docs/design/08-tech-stack.md section 11). When something fails, the file stays without a row,
// and that does no harm: nobody can open it, because Open begins with the row, and nothing can read a prescription,
// because its key was only here. After any error the caller sends the file again. Compare removes what stays. After NotUsed
// nothing of action is saved, but the picture counts as one that was added, and is let go at once.
func (s *Shelf) Add(ctx context.Context, who db.Actor, kind Kind, from io.Reader, action, reason string, refer func(context.Context, *db.Tx, int64) error) (id int64, err error) {
	secret, known := sealed[kind]
	if !known {
		return 0, ErrKind
	}
	if db.InTx(ctx) {
		return 0, db.ErrNested
	}
	if err := audit.Check(action, reason); err != nil { // audit.Do would say it only after the file is stored
		return 0, err
	}
	leave, err := s.enter(ctx, s.placesOf(kind).adding)
	if err != nil {
		return 0, err
	}
	defer leave()
	most, small := limitsOf[kind]
	if !small {
		most = anyFile
	}
	file, err := prepare(from, secret, most)
	if err != nil {
		return 0, err
	}
	var claim int64
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		claim, err = filesdb.New(tx).ClaimFile(ctx, file.Name)
		return err
	})
	if err == nil && claim == 0 {
		err = &trouble{why: errRemoving}
	}
	if err == nil {
		err = s.keep(ctx, file, secret)
	}
	if err != nil {
		return 0, err
	}
	row := filesdb.AddFileParams{Claim: claim, Kind: string(kind), StorageKey: file.Name, Mime: file.MIME, Size: file.Size, EncryptionKey: file.key.Bytes()}
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := audit.Do(ctx, tx, action, reason); err != nil {
			return err
		}
		id, err = filesdb.New(tx).AddFile(ctx, row)
		if err == nil && id == 0 {
			err = &trouble{why: errLate}
		}
		if err != nil {
			return err
		}
		return refer(ctx, tx, id)
	})
	if not, is := errors.AsType[NotUsed](err); is {
		if failed := s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error { return notUsed(ctx, tx, row, not.Has) }); failed != nil {
			return 0, failed
		}
	}
	if err != nil {
		return 0, err
	}
	return id, nil
}

// notUsed adds the row of a picture and lets it go. The same picture as the other one was not stored again, so nothing of it stays.
func notUsed(ctx context.Context, tx *db.Tx, row filesdb.AddFileParams, has int64) error {
	q := filesdb.New(tx)
	if same, err := q.SamePicture(ctx, filesdb.SamePictureParams{ID: has, StorageKey: row.StorageKey}); err != nil || same {
		return err
	}
	if err := audit.Do(ctx, tx, fileNotUsed, ""); err != nil {
		return err
	}
	id, err := q.AddFile(ctx, row)
	if err != nil {
		return err
	}
	return q.DropFile(ctx, id) // 0 when the claim is over: there is no row
}

// keep stores a file under its claim. One that is not secret can be the file of another row too, so keep looks for it
// again: a storage that got the order to remove it long ago may have done so only now.
func (s *Shelf) keep(ctx context.Context, file ready, secret bool) error {
	storing, stop := context.WithTimeout(ctx, s.limit)
	defer stop()
	if err := s.store.place.put(storing, file.Name, file.data); err != nil || secret {
		return err
	}
	looking, stop := context.WithTimeout(ctx, s.check)
	defer stop()
	err := s.store.Verify(looking, file.Name)
	if errors.Is(err, ErrMissing) {
		return &trouble{why: errGone} // sent again, it is stored again
	}
	return err
}

// remove takes a file away that no row of any shop or group has, that nobody is adding, and that was without a row long
// enough (platform.claim_removal), and says whether it did. After an error the file may still go later. Until that is
// over, for an hour, nobody can add the same content. Removed with an error: the file is gone and the database did not
// count it. Its mark stays, so a try after that hour does.
func (s *Shelf) remove(ctx context.Context, name string) (removed bool, err error) {
	until := time.Now().Add(s.going) // from before the claim
	ctx, stop := context.WithDeadline(ctx, until)
	defer stop()
	var claim int64
	err = s.unscoped(ctx, func(ctx context.Context, q *filesdb.Queries) (err error) {
		claim, err = q.ClaimRemoval(ctx, name)
		return err
	})
	if err != nil || claim == 0 {
		return false, err
	}
	open, err := s.store.removeBefore(ctx, name, until)
	if open {
		return false, err
	}
	ending, stop := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second) // also when the caller is gone
	defer stop()
	if failed := s.unscoped(ending, func(ctx context.Context, q *filesdb.Queries) error {
		if err != nil {
			return q.EndRemoval(ctx, claim)
		}
		return q.FileRemoved(ctx, claim)
	}); failed != nil {
		log.Warn(ctx, "the claim of a removal that is over could not be given up, so this content cannot be stored for an hour", log.Err(failed))
		if err == nil {
			return true, failed
		}
	}
	return err == nil, err
}

func (s *Shelf) placesOf(kind Kind) places {
	if kind == ProductPicture {
		return s.pictures
	}
	return s.others
}

// enter waits a moment for one of the places. Leave gives it back, and more than once does no harm.
func (s *Shelf) enter(ctx context.Context, places chan struct{}) (leave func(), err error) {
	select {
	case places <- struct{}{}:
		return sync.OnceFunc(func() { <-places }), nil
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(s.wait):
		return nil, ErrBusy
	}
}

// Opened is a file in memory. Close gives its place to the next one, so close it when it was sent.
type Opened struct {
	*bytes.Reader
	MIME  string
	Epoch string // of the database that said which file has this number: db.Point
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
	leave, err := s.enter(ctx, s.placesOf(kind).open)
	if err != nil {
		return nil, err
	}
	defer func() {
		if file == nil { // also after a panic, which the server survives
			leave()
		}
	}()
	ctx, stop := context.WithTimeout(ctx, time.Minute) // a storage that hangs does not keep the place
	defer stop()
	content, mime, epoch, err := s.read(ctx, who, kind, id, secret)
	if err == nil && secret {
		err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
			return audit.Event(ctx, tx, fileOpened, "", audit.Row{Table: "platform.file_object", ID: id})
		})
	}
	if err != nil {
		return nil, err
	}
	return &Opened{bytes.NewReader(content), mime, epoch, leave}, nil
}

func (s *Shelf) read(ctx context.Context, who db.Actor, kind Kind, id int64, secret bool) (content []byte, mime, epoch string, err error) {
	var row filesdb.OpenFileRow
	var point db.Point
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		if row, err = filesdb.New(r).OpenFile(ctx, filesdb.OpenFileParams{ID: id, Kind: string(kind)}); err != nil {
			return err
		}
		point, err = db.PointOf(ctx, r)
		return err
	})
	switch {
	case db.NoRow(err):
		return nil, "", "", ErrNone
	case err != nil:
		return nil, "", "", err
	case !secret:
		content, err = s.store.Open(ctx, row.StorageKey)
		return content, row.Mime, point.Epoch, err
	}
	key, err := KeyFrom(row.EncryptionKey)
	if err != nil {
		return nil, "", "", fmt.Errorf("file %d: %w", id, err)
	}
	content, err = s.store.OpenSecret(ctx, row.StorageKey, key)
	return content, row.Mime, point.Epoch, err
}
