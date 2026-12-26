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

// Picture looks at the first bytes of what is sent, and gives all of it to Add when they are of a picture.
func Picture(from io.Reader) (io.Reader, error) {
	start := make([]byte, 12)
	n, err := io.ReadFull(from, start)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return nil, err
	}
	if mime, _ := pictureOf(start[:n]); mime == "" {
		return nil, ErrPicture
	}
	return io.MultiReader(bytes.NewReader(start[:n]), from), nil
}

// Refused is why Picture or Add does not accept the content, or nil for any other error. Its text is for people.
func Refused(err error) error {
	for _, why := range []error{ErrPicture, ErrSize, ErrPixels, ErrType, ErrBroken, ErrMoving} {
		if errors.Is(err, why) {
			return why
		}
	}
	return nil
}

// Drop lets a logo of this shop go, after the row that referred to it has another one or none, in the same transaction.
// Nobody can open it from then on, and Compare removes the file when its time is over.
func Drop(ctx context.Context, tx *db.Tx, id int64) error { return filesdb.New(tx).DropFile(ctx, id) }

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
