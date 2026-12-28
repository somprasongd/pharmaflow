package catalog

import (
	"context"
	"io"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// mostPictures is how many the whole group may send in 24 hours: a shop of 5,000 products in one day, each twice. It only
// stops a page or a person gone wrong from filling the storage.
const mostPictures = 10_000

var errPictureChanged = problem.New(problem.Conflict, "picture_changed", "รูปสินค้าไม่ใช่รูปที่เห็นอยู่แล้ว อาจมีคนเปลี่ยนไปก่อน หรือครั้งก่อนของคุณบันทึกแล้ว โหลดใหม่แล้วดูรูปตอนนี้")

// ChangePicture gives a product another picture in place of the file seen, 0 for none. As with the logo of a shop, no
// transaction is open while the picture comes in, so it looks before, to store nothing in vain, and again when it saves.
func (s *Service) ChangePicture(ctx context.Context, who db.Actor, shelf *files.Shelf, id, seen int64, picture io.Reader) error {
	err := s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		if now, err := pictureOf(ctx, r, id); err != nil {
			return err
		} else if now.File != seen {
			return errPictureChanged
		}
		added, err := files.PicturesAdded(ctx, r)
		if err == nil && added.Files >= mostPictures {
			p := problem.New(problem.TooMany, "too_many_pictures", "ส่งรูปสินค้าครบ 10,000 ครั้งใน 24 ชั่วโมงแล้ว รอก่อนแล้วส่งใหม่")
			p.Wait = added.Wait
			return p
		}
		return err
	})
	if err != nil {
		return err
	}
	if picture, err = files.Picture(picture); err == nil {
		_, err = shelf.Add(ctx, who, files.ProductPicture, picture, pictureChanged, "", func(ctx context.Context, tx *db.Tx, file int64) error {
			if now, err := lockPicture(ctx, tx, id); err != nil {
				return err
			} else if now.File != seen {
				return errPictureChanged
			}
			return savePicture(ctx, tx, id, seen, file)
		})
	}
	if why := files.Refused(err); why != nil {
		return problem.Wrong(problem.Field{Name: "picture", Message: why.Error()})
	}
	return err
}

func (s *Service) removePicture(ctx context.Context, who db.Actor, id, seen int64) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		now, err := lockPicture(ctx, tx, id)
		if err != nil || now.File == 0 { // also sent again, because the first answer was lost
			return err
		}
		if now.File != seen {
			return errPictureChanged
		}
		if err := audit.Do(ctx, tx, pictureRemoved, ""); err != nil {
			return err
		}
		return savePicture(ctx, tx, id, seen, 0)
	})
}

// keepPicture is for somebody who looked at the picture and at the product of this version, and says that they fit.
func (s *Service) keepPicture(ctx context.Context, who db.Actor, id, seen int64, version int32) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		now, err := lockPicture(ctx, tx, id)
		if err != nil {
			return err
		}
		if now.File != seen {
			return errPictureChanged
		}
		if !now.PictureToCheck { // also sent again
			return nil
		}
		if now.Version != version {
			return errChanged
		}
		if err := audit.Do(ctx, tx, pictureKept, ""); err != nil {
			return err
		}
		return savePicture(ctx, tx, id, seen, seen)
	})
}

// lockPicture asks for the right again, and lets nobody else change the product until the end.
func lockPicture(ctx context.Context, tx *db.Tx, id int64) (now catalogdb.ReadPictureRow, err error) {
	if err := org.LockRights(ctx, tx, org.EditGoods); err != nil {
		return now, err
	}
	if err := catalogdb.New(tx).LockProduct(ctx, id); err != nil {
		return now, err
	}
	return pictureOf(ctx, tx, id)
}

func pictureOf(ctx context.Context, r db.Reader, id int64) (now catalogdb.ReadPictureRow, err error) {
	if now, err = catalogdb.New(r).ReadPicture(ctx, id); db.NoRow(err) {
		return now, errNoProduct
	}
	return now, err
}

// savePicture lets the old file go only after nothing refers to it.
func savePicture(ctx context.Context, tx *db.Tx, id, old, file int64) error {
	if err := catalogdb.New(tx).SavePicture(ctx, catalogdb.SavePictureParams{ID: id, File: file, By: tx.Actor().Staff}); err != nil || old == 0 || old == file {
		return err
	}
	return files.Drop(ctx, tx, old)
}
