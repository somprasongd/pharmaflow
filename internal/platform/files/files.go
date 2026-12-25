// Package files keeps pictures and PDFs outside the database, in a folder or in a storage with the S3 protocol
// (docs/adr/0017-file-storage.md). What it does not do is in docs/design/08-tech-stack.md section 11: the row of a
// file, who may open it, and who did.
//
// The caller first puts the file and then saves its row. Nothing here may hold up a sale: call it outside the
// transaction of a sale, and when it gives ErrUnavailable keep the picture and try again later.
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
)

// Why a storage cannot be used.
var (
	errNoFolder  = errors.New("ไม่มีโฟลเดอร์นี้ ให้ดูว่าดิสก์ต่ออยู่ หรือสร้างโฟลเดอร์ก่อน")
	errRight     = errors.New("บัญชีของโปรแกรมไม่มีสิทธิ์อ่าน เขียน หรือดูรายการในที่เก็บนี้")
	errFull      = errors.New("ที่เก็บเต็ม")
	errDisk      = errors.New("อ่านหรือเขียนโฟลเดอร์นี้ไม่ได้")
	errOpen      = errors.New("คนอื่นเปิดไฟล์ในที่เก็บนี้ได้ ให้ปิดสิทธิ์อ่านของบัญชีอื่น หรือของคนที่ไม่ได้เข้าใช้")
	errNoAnswer  = errors.New("ติดต่อ S3 ไม่ได้ หรือไม่มีคำตอบในเวลาที่กำหนด ดูว่าเปิดอยู่ และเครื่องกับพอร์ตถูก")
	errCertified = errors.New("ใบรับรอง HTTPS ของ S3 ใช้ไม่ได้")
	errLogin     = errors.New("S3 ไม่รับบัญชีหรือรหัสนี้")
	errNoBucket  = errors.New("S3 ไม่มี bucket ชื่อนี้")
	errClock     = errors.New("เวลาของเครื่องนี้กับของ S3 ต่างกันเกินไป")
	errRegion    = errors.New("S3 บอกให้ไปที่อื่น ที่อยู่หรือ region ไม่ตรงกับ bucket นี้")
	errBusy      = errors.New("S3 ขัดข้องหรือมีงานเต็ม ให้ลองใหม่")
	errStrange   = errors.New("S3 ตอบในแบบที่โปรแกรมไม่รู้จัก")
)

// KnownToLog lets the log say it too.
func KnownToLog() {
	log.Known(ErrUnavailable, "files: the storage cannot be used now")
	log.Known(ErrMissing, "files: the file is not in the storage")
	log.Known(ErrDamaged, "files: the file is not what was stored")
	log.Known(ErrKey, "files: the key does not open this file")
	log.Known(ErrName, "files: not a name of a stored file")
	log.Known(ErrSize, "files: larger than 10 MB")
	log.Known(ErrPixels, "files: a picture of more than 50 million pixels")
	log.Known(ErrType, "files: not a JPEG, PNG, WebP or PDF")
	log.Known(ErrBroken, "files: the end is missing or it cannot be read")
	log.Known(ErrMoving, "files: a moving picture")
	log.Known(ErrAddress, "files: the address of the S3 storage is wrong")
	log.Known(ErrPlain, "files: http is only for this machine and a private network")
	log.Known(ErrAccount, "files: the account, the secret or the region of S3 is wrong")
	log.Known(errNoFolder, "files: there is no such folder, look whether the disk is there or create it")
	log.Known(errRight, "files: the account of the program may not read, write or list there")
	log.Known(errFull, "files: the storage is full")
	log.Known(errDisk, "files: the folder cannot be read or written")
	log.Known(errOpen, "files: others can read the files there, take that right away")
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
	remove(ctx context.Context, name string) error
	list(ctx context.Context) iter.Seq2[Kept, error]
	// look is for what only this kind of place has to look after. A file with this name was just put there.
	look(ctx context.Context, name string) error
}

// Store is where files are kept. Many may use it at the same time.
type Store struct{ place place }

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
	content, mime, err := accept(from)
	if err != nil {
		return File{}, err
	}
	return s.keep(ctx, content, File{MIME: mime, Size: int64(len(content))})
}

// PutSecret is Put for a file with health information, such as a prescription. Only the key opens it. The key belongs in
// the row and nowhere else: without it the file is lost, and removing it is enough to make the file unreadable.
func (s *Store) PutSecret(ctx context.Context, from io.Reader) (File, Key, error) {
	content, mime, err := accept(from)
	if err != nil {
		return File{}, Key{}, err
	}
	sealed, key, err := seal(content)
	if err != nil {
		return File{}, Key{}, err
	}
	file, err := s.keep(ctx, sealed, File{MIME: mime, Size: int64(len(content))})
	if err != nil {
		return File{}, Key{}, err
	}
	return file, key, nil
}

func (s *Store) keep(ctx context.Context, data []byte, file File) (File, error) {
	file.Name = nameOf(data)
	if err := s.place.put(ctx, file.Name, data); err != nil {
		return File{}, err
	}
	return file, nil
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

// Remove takes a file away. One that is not there is no error.
func (s *Store) Remove(ctx context.Context, name string) error {
	if !names.MatchString(name) {
		return ErrName
	}
	return s.place.remove(ctx, name)
}

// List goes through all files, in no order, and ends with the first error. A file without a row may be one whose row
// comes in a moment: look at Modified.
func (s *Store) List(ctx context.Context) iter.Seq2[Kept, error] { return s.place.list(ctx) }

// Check tries everything that the program does with the storage, with a file that it removes again, and cleans up after
// writes that were interrupted. Call it at the start, and before comparing rows with files.
func (s *Store) Check(ctx context.Context) error {
	probe := make([]byte, 32)
	_, _ = rand.Read(probe) // never fails
	name := nameOf(probe)
	if err := s.place.put(ctx, name, probe); err != nil {
		return err
	}
	err := s.Verify(ctx, name)
	if err == nil {
		err = s.place.look(ctx, name)
	}
	if err == nil {
		for _, err = range s.List(ctx) {
			break
		}
	}
	if left := s.place.remove(ctx, name); err == nil {
		err = left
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
