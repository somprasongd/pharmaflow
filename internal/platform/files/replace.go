package files

import (
	"bytes"
	"context"
	"errors"
	"io"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/files/internal/filesdb"
)

// ErrPicture is for what is shown in a page, where a PDF cannot be.
var ErrPicture = errors.New("รับเฉพาะรูป JPEG, PNG และ WebP")

// ErrLetter is for what an office sends or somebody scans.
var ErrLetter = errors.New("รับเฉพาะไฟล์ PDF และรูป JPEG กับ PNG")

// Picture looks at the first bytes of what is sent, and gives all of it to Add when they are of a picture.
func Picture(from io.Reader) (io.Reader, error) {
	return begins(from, ErrPicture, func(start []byte) bool { mime, _ := pictureOf(start); return mime != "" })
}

// Letter is Picture for a PDF, a JPEG or a PNG.
func Letter(from io.Reader) (io.Reader, error) {
	return begins(from, ErrLetter, func(start []byte) bool {
		mime, _ := pictureOf(start)
		return mime == "image/jpeg" || mime == "image/png" || isPDF(start)
	})
}

func begins(from io.Reader, refusal error, fits func(start []byte) bool) (io.Reader, error) {
	start := make([]byte, 1024)
	n, err := io.ReadFull(from, start)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return nil, err
	}
	if !fits(start[:n]) {
		return nil, refusal
	}
	return io.MultiReader(bytes.NewReader(start[:n]), from), nil
}

// Refused is why Picture, Letter or Add does not accept the content, or nil for any other error. Its text is for people.
func Refused(err error) error {
	for _, why := range []error{ErrPicture, ErrLetter, ErrSize, ErrProductSize, ErrProductSide, ErrPixels, ErrType, ErrBroken, ErrMoving} {
		if errors.Is(err, why) {
			return why
		}
	}
	return nil
}

// Drop lets a logo of this shop, or the picture of a product of its group, go, after the row that referred to it has another one or none, in the same transaction.
// Nobody can open it from then on, and Compare removes the file when its time is over.
func Drop(ctx context.Context, tx *db.Tx, id int64) error { return filesdb.New(tx).DropFile(ctx, id) }

// Same is whether two pictures of products have the same content, which is stored only once. false also when one of them is gone.
func Same(ctx context.Context, r db.Reader, one, other int64) (bool, error) {
	var names [2]string
	for i, id := range []int64{one, other} {
		row, err := filesdb.New(r).OpenFile(ctx, filesdb.OpenFileParams{ID: id, Kind: string(ProductPicture)})
		if db.NoRow(err) {
			return false, nil
		} else if err != nil {
			return false, err
		}
		names[i] = row.StorageKey
	}
	return names[0] == names[1], nil
}

// Count is how many files somebody added in the last 24 hours, and how long until the first of them is a day old.
type Count struct {
	Files int64
	Wait  time.Duration
}

// Added counts the files of one kind that the one who works added in this shop, and those of everybody there.
func Added(ctx context.Context, r db.Reader, kind Kind) (mine, shop Count, err error) {
	n, err := filesdb.New(r).FilesAdded(ctx, string(kind))
	return Count{n.Mine, time.Duration(n.MySeconds) * time.Second}, Count{n.Shop, time.Duration(n.ShopSeconds) * time.Second}, err
}

// PicturesAdded counts the pictures of products that everybody in the group added.
func PicturesAdded(ctx context.Context, r db.Reader) (Count, error) {
	n, err := filesdb.New(r).PicturesAdded(ctx)
	return Count{n.Files, time.Duration(n.Seconds) * time.Second}, err
}
