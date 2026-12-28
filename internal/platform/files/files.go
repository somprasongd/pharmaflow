// Package files keeps pictures and PDFs outside the database, in a folder or in a storage with the S3 protocol
// (docs/adr/0017-file-storage.md). A Store is the storage alone. A Shelf adds the row of each file, and is what the
// program uses. Which person may open a kind of file is in internal/server/files.go. What is not done yet is in
// docs/design/08-tech-stack.md section 11.
//
// Nothing here may hold up a sale: call it outside the transaction of a sale, and when it gives ErrUnavailable or
// ErrBusy keep the picture and try again later.
package files

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"iter"
	"regexp"
	"sync/atomic"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// What a caller can act on.
var (
	ErrUnavailable = errors.New("ที่เก็บไฟล์ใช้ไม่ได้ตอนนี้") // the file may be there: try again later
	ErrMissing     = errors.New("ไม่มีไฟล์นี้ในที่เก็บ")
	ErrDamaged     = errors.New("ไฟล์ในที่เก็บไม่ตรงกับตอนที่เก็บ")
	ErrKey         = errors.New("กุญแจไม่ตรงกับไฟล์นี้")
	ErrName        = errors.New("ชื่อนี้ไม่ใช่ชื่อไฟล์ในที่เก็บ")
	ErrUnchecked   = errors.New("ไม่ทราบว่าคนอื่นเข้าถึงไฟล์ในที่เก็บนี้ได้หรือไม่") // of Check only: the storage works
)

// Why a storage cannot be used.
var (
	errNoFolder  = errors.New("ไม่มีโฟลเดอร์นี้ ให้ดูว่าดิสก์ต่ออยู่ หรือสร้างโฟลเดอร์ก่อน")
	errRight     = errors.New("บัญชีของโปรแกรมไม่มีสิทธิ์อ่าน เขียน หรือดูรายการในที่เก็บนี้")
	errFull      = errors.New("ที่เก็บเต็ม")
	errDisk      = errors.New("อ่านหรือเขียนโฟลเดอร์นี้ไม่ได้ หรือดิสก์ไม่ตอบ")
	errCrowded   = errors.New("งานก่อนหน้าในที่เก็บนี้ยังค้างอยู่เต็มจำนวน ดูว่าดิสก์หรือ S3 ยังตอบอยู่")
	errOpen      = errors.New("คนอื่นเปิด แก้ ลบ หรือดูรายการไฟล์ในที่เก็บนี้ได้ ให้ปิดสิทธิ์ของบัญชีอื่น หรือของคนที่ไม่ได้เข้าใช้")
	errNoAnswer  = errors.New("ติดต่อ S3 ไม่ได้ หรือไม่มีคำตอบในเวลาที่กำหนด ดูว่าเปิดอยู่ และเครื่องกับพอร์ตถูก")
	errCertified = errors.New("ใบรับรอง HTTPS ของ S3 ใช้ไม่ได้")
	errLogin     = errors.New("S3 ไม่รับบัญชีหรือรหัสนี้")
	errNoBucket  = errors.New("S3 ไม่มี bucket ชื่อนี้")
	errClock     = errors.New("เวลาของเครื่องนี้กับของ S3 ต่างกันเกินไป")
	errRegion    = errors.New("S3 บอกให้ไปที่อื่น ที่อยู่หรือ region ไม่ตรงกับ bucket นี้")
	errBusy      = errors.New("S3 ขัดข้องหรือมีงานเต็ม ให้ลองใหม่")
	errStrange   = errors.New("S3 ตอบในแบบที่โปรแกรมไม่รู้จัก")
)

// Why a Shelf did not add a file that the storage could take. Sent again, it can.
var (
	errRemoving = errors.New("ไฟล์เนื้อเดียวกันกำลังถูกลบ")
	errLate     = errors.New("เก็บนานจนไฟล์อาจถูกลบไปแล้ว")
	errTooLate  = errors.New("ถึงคิวลบไฟล์ช้าเกินไป จึงไม่ลบ")
	errGone     = errors.New("ไฟล์ถูกลบไประหว่างที่เก็บ")
)

// KnownToLog lets the log say it too.
func KnownToLog() {
	log.Known(ErrUnavailable, "files: the storage cannot be used now")
	log.Known(ErrMissing, "files: the file is not in the storage")
	log.Known(ErrDamaged, "files: the file is not what was stored")
	log.Known(ErrKey, "files: the key does not open this file")
	log.Known(ErrName, "files: not a name of a stored file")
	log.Known(ErrKind, "files: no rule says yet how this kind of file is kept")
	log.Known(ErrNone, "files: there is no such file for this shop")
	log.Known(ErrBusy, "files: too many files are open or being stored")
	log.Known(errRemoving, "files: the same content is being removed, or was and the result is not known")
	log.Known(errLate, "files: storing took so long that the file may have been removed")
	log.Known(errTooLate, "files: the turn to remove the file came too late, so it was left alone")
	log.Known(errOvertaken, "files: another program goes on with this comparison")
	log.Known(errGone, "files: the file was removed while it was being added")
	log.Known(ErrUnchecked, "files: not known whether others can get at the files there")
	log.Known(ErrSize, "files: larger than 10 MB")
	log.Known(ErrPixels, "files: a picture of more than 65 million pixels")
	log.Known(ErrProductSize, "files: the picture of a product is larger than 1 MB")
	log.Known(ErrProductSide, "files: the picture of a product is wider or higher than 1600 points")
	log.Known(ErrType, "files: not a JPEG, PNG, WebP or PDF")
	log.Known(ErrPicture, "files: not a JPEG, PNG or WebP")
	log.Known(ErrLetter, "files: not a PDF, JPEG or PNG")
	log.Known(ErrBroken, "files: the end is missing or it cannot be read")
	log.Known(ErrMoving, "files: a moving picture")
	log.Known(ErrAddress, "files: the address of the S3 storage is wrong")
	log.Known(ErrPlain, "files: http is only for this machine and a private network")
	log.Known(ErrAccount, "files: the account, the secret or the region of S3 is wrong")
	log.Known(errNoFolder, "files: there is no such folder, look whether the disk is there or create it")
	log.Known(errRight, "files: the account of the program may not read, write or list there")
	log.Known(errFull, "files: the storage is full")
	log.Known(errDisk, "files: the folder cannot be read or written, or the disk does not answer")
	log.Known(errCrowded, "files: too much earlier work there has not ended, look whether the disk or S3 still answers")
	log.Known(errOpen, "files: others can read, change, delete or list the files there, take that right away")
	log.Known(errNoAnswer, "files: S3 does not answer")
	log.Known(errCertified, "files: the certificate of S3 is not valid")
	log.Known(errLogin, "files: S3 refuses the account or its secret")
	log.Known(errNoBucket, "files: S3 has no such bucket")
	log.Known(errClock, "files: the clocks of this machine and of S3 differ too much")
	log.Known(errRegion, "files: S3 sends us elsewhere, the address or the region is wrong")
	log.Known(errBusy, "files: S3 has a problem or is busy")
	log.Known(errStrange, "files: S3 answers in an unknown way")
}

// trouble is a storage that cannot be used, for a reason in our own words. The text of the cause can hold a path
// or an address, so only the log looks at it, and shows no text of it either.
type trouble struct{ why, cause error }

func (t *trouble) Error() string { return ErrUnavailable.Error() + ": " + t.why.Error() }

func (t *trouble) Unwrap() []error {
	all := []error{ErrUnavailable, t.why}
	if t.cause != nil {
		all = append(all, t.cause)
	}
	return all
}

// place is where the files are: a folder or S3. It gets names that were checked. Every error is a trouble, or
// ErrMissing from open.
type place interface {
	// put leaves the whole file under its name, or nothing. The file may be there already, and then its time is new.
	put(ctx context.Context, name string, data []byte) error
	// open may return anything: the caller compares it with the name.
	open(ctx context.Context, name string) ([]byte, error)
	// remove calls start right before it asks for the removal, and leaves the file alone when start gives an error.
	remove(ctx context.Context, name string, start func() error) error
	list(ctx context.Context) iter.Seq2[Kept, error]
	// tidy removes what interrupted writes left behind.
	tidy(ctx context.Context) error
	// look says errOpen when others can get at the files, and ErrUnchecked when that is not clear. A file with this
	// name was just put there, and may be gone after.
	look(ctx context.Context, name string) error
}

// Store is where files are kept. Many may use it at the same time.
type Store struct {
	place place
	whole chan struct{} // is full while somebody goes through all files
}

// File is what the row of a file needs to know. The name is the SHA-256 of what is stored.
type File struct {
	Name string
	MIME string
	Size int64 // of what Open returns
}

// Kept is a file in the storage.
type Kept struct {
	Name     string
	Modified time.Time // when it was put there last
}

// Put keeps a file that is not secret. It takes only what accept lets through, and returns when the file will be there
// after a power cut. The same content twice is one file, so remove it only when no row has the name.
func (s *Store) Put(ctx context.Context, from io.Reader) (File, error) {
	r, err := prepare(from, false, anyFile)
	if err == nil {
		err = s.place.put(ctx, r.Name, r.data)
	}
	if err != nil {
		return File{}, err
	}
	return r.File, nil
}

// PutSecret is Put for a file with health information, such as a prescription. Only the key opens it. The key belongs in
// the row and nowhere else: without it the file is lost, and removing it is enough to make the file unreadable.
func (s *Store) PutSecret(ctx context.Context, from io.Reader) (File, Key, error) {
	r, err := prepare(from, true, anyFile)
	if err == nil {
		err = s.place.put(ctx, r.Name, r.data)
	}
	if err != nil {
		return File{}, Key{}, err
	}
	return r.File, r.key, nil
}

// ready is a file that was checked, and encrypted when it is secret, but is not stored yet. It has its name already.
type ready struct {
	File
	key  Key // without one its bytes are nil, which is null in the row
	data []byte
}

func prepare(from io.Reader, secret bool, most limits) (r ready, err error) {
	r.data, r.MIME, err = acceptWithin(from, most)
	if err != nil {
		return ready{}, err
	}
	r.Size = int64(len(r.data))
	if secret {
		if r.data, r.key, err = seal(r.data); err != nil {
			return ready{}, err
		}
	}
	r.Name = nameOf(r.data)
	return r, nil
}

// Open returns a file of Put, only when it is whole and as it was stored.
func (s *Store) Open(ctx context.Context, name string) ([]byte, error) {
	data, err := s.stored(ctx, name)
	if err == nil && isSealed(data) {
		return nil, ErrKey
	}
	return data, err
}

// OpenSecret returns a file of PutSecret, only when it is whole and as it was stored.
func (s *Store) OpenSecret(ctx context.Context, name string, key Key) ([]byte, error) {
	data, err := s.stored(ctx, name)
	if err != nil {
		return nil, err
	}
	return unseal(data, key)
}

// Verify says whether a file is there and as it was stored. It needs no key.
func (s *Store) Verify(ctx context.Context, name string) error {
	_, err := s.stored(ctx, name)
	return err
}

func (s *Store) stored(ctx context.Context, name string) ([]byte, error) {
	if !names.MatchString(name) {
		return nil, ErrName
	}
	data, err := s.place.open(ctx, name)
	if err != nil {
		return nil, err
	}
	if nameOf(data) != name {
		return nil, ErrDamaged
	}
	return data, nil
}

// Remove takes a file away. One that is not there is no error. After ErrUnavailable it may still be removed: until that
// is over, this Store lets nobody put or verify the name.
func (s *Store) Remove(ctx context.Context, name string) error {
	if !names.MatchString(name) {
		return ErrName
	}
	_, err := s.removeBefore(ctx, name, time.Now().Add(time.Hour))
	return err
}

// removeBefore is Remove that begins no later than until, by the clock on the wall: time in which the machine slept
// counts. Open says after an error that the file may still go. When not, nothing was done and nothing will be.
func (s *Store) removeBefore(ctx context.Context, name string, until time.Time) (open bool, err error) {
	var decided atomic.Bool // either the removal has begun, or the caller is gone and it never will
	err = s.place.remove(ctx, name, func() error {
		if time.Now().Round(0).After(until.Round(0)) || !decided.CompareAndSwap(false, true) {
			return &trouble{why: errTooLate}
		}
		return nil
	})
	if err == nil || decided.CompareAndSwap(false, true) {
		return false, err
	}
	for _, refused := range []error{errRight, errLogin, errNoBucket, errClock, errRegion} {
		if errors.Is(err, refused) {
			return false, err // that is an answer
		}
	}
	return true, err
}

// List goes through all files, in no order, and ends with the first error. A file without a row may be one whose row
// comes in a moment: look at Modified.
func (s *Store) List(ctx context.Context) iter.Seq2[Kept, error] { return s.place.list(ctx) }

// Check cleans up after writes that were interrupted, and tries everything that the program does with the storage, with a
// file that it removes again. Call it at the start, and before comparing rows with files: with ErrUnchecked the files
// are there.
func (s *Store) Check(ctx context.Context) error {
	leave, err := s.alone(ctx)
	if err != nil {
		return err
	}
	defer leave()
	if err := s.place.tidy(ctx); err != nil { // first: it can be what fills the disk
		return err
	}
	return s.try(ctx, func(name string) error {
		for _, err := range s.List(ctx) {
			if err != nil {
				return err
			}
			break
		}
		return s.place.look(ctx, name)
	})
}

// alone waits for whoever goes through the whole storage now. In a large folder that takes longer than the place itself
// waits for a turn, and the storage works all the same.
func (s *Store) alone(ctx context.Context) (leave func(), err error) {
	select {
	case s.whole <- struct{}{}:
		return func() { <-s.whole }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// try stores a file, reads it, does more with it and removes it.
func (s *Store) try(ctx context.Context, more func(name string) error) error {
	probe := make([]byte, 32)
	_, _ = rand.Read(probe) // never fails
	name := nameOf(probe)
	err := s.place.put(ctx, name, probe)
	if err == nil {
		err = s.Verify(ctx, name)
	}
	if err == nil {
		err = more(name)
	}
	// Also when the server stops meanwhile, or when put failed and may have stored it all the same.
	ctx, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer stop()
	if left := s.Remove(ctx, name); left != nil && (err == nil || errors.Is(err, ErrUnchecked)) {
		return left
	}
	return err
}

var names = regexp.MustCompile(`^[0-9a-f]{64}$`)

func nameOf(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// maxStored is more than any file here. Reading stops after it, and then the name does not match.
const maxStored = MaxSize + 1<<20

func readAll(from io.Reader) ([]byte, error) { return io.ReadAll(io.LimitReader(from, maxStored)) }
