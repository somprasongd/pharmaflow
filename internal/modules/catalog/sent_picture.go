package catalog

import (
	"context"
	"errors"
	"io"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// handlesGoods has the rights of those who have the box in their hand. Any one of them is enough to send a picture.
var handlesGoods = []org.Right{org.ReceiveGoods, org.CountStock}

var errWaitingChanged = problem.New(problem.Conflict, "waiting_picture_changed", "รูปที่เห็นไม่ได้รอกดรับแล้ว อาจมีรูปใหม่มาแทน หรือมีคนกดรับหรือไม่รับไปก่อน โหลดใหม่แล้วดูรูปตอนนี้")

// errSentBefore only undoes the row of a file that is there already.
var errSentBefore = errors.New("catalog: this picture was sent before")

// SentPicture is what the page hears of a picture that waits for somebody who may edit products.
type SentPicture struct {
	ID      int64 `json:"pictureId"`
	Waiting bool  `json:"isWaiting"`
}

// SendPicture keeps a picture that is not shown until somebody takes it. As ChangePicture it has no transaction open while
// the picture comes in, so nobody who receives or counts the product waits for it. event is one for each picture that
// somebody picks: sent again with it, the answer is about the first one. version is that of the product which the sender saw. When
// the name or the strength changed since, the picture is taken in all the same, because they have the box in their hand, and
// who decides hears it.
func (s *Service) SendPicture(ctx context.Context, who org.Caller, shelf *files.Shelf, id int64, event pgtype.UUID, version int32, picture io.Reader) (SentPicture, error) {
	if !slices.ContainsFunc(handlesGoods, who.May) {
		return SentPicture{}, org.ErrForbidden
	}
	var before SentPicture
	isNew := func(ctx context.Context, r db.Reader) error {
		row, err := catalogdb.New(r).FindSentPicture(ctx, catalogdb.FindSentPictureParams{Product: id, By: who.Staff, Event: event})
		if db.NoRow(err) {
			return nil
		} else if err != nil {
			return err
		}
		before = SentPicture{row.FileID, row.IsWaiting}
		return files.NotUsed{Why: errSentBefore, Has: row.FileID}
	}
	err := s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) error {
		if _, err := pictureOf(ctx, r, id); err != nil {
			return err
		} else if err := isNew(ctx, r); err != nil {
			return err
		}
		return mayAddPicture(ctx, r)
	})
	var file int64
	if err == nil {
		file, err = addPicture(ctx, who.Actor, shelf, picture, pictureSent, func(ctx context.Context, tx *db.Tx, file int64) error {
			if err := org.LockOneRight(ctx, tx, handlesGoods...); err != nil {
				return err
			}
			q := catalogdb.New(tx)
			if err := lockProduct(ctx, tx, id); err != nil {
				return err
			}
			now, err := pictureOf(ctx, tx, id)
			if err != nil {
				return err
			}
			if err := isNew(ctx, tx); err != nil { // both were on their way at once
				return err
			}
			old, err := q.ReplaceWaiting(ctx, catalogdb.ReplaceWaitingParams{Product: id, By: who.Staff})
			if err != nil && !db.NoRow(err) {
				return err
			}
			if err := q.AddSentPicture(ctx, catalogdb.AddSentPictureParams{Product: id, File: file, Event: event, Seen: now.File, By: who.Staff}); err != nil {
				return err
			}
			if version < now.NamedVersion {
				if err := q.RenameWaiting(ctx, id); err != nil {
					return err
				}
			}
			if old == 0 {
				return nil
			}
			return files.Drop(ctx, tx, old)
		})
	}
	if errors.Is(err, errSentBefore) {
		return before, nil
	}
	return SentPicture{file, true}, err
}

// waitingPictures is a page of the pictures that wait in this shop, each next to the one that the product has.
func (s *Service) waitingPictures(ctx context.Context, who db.Actor, after *int64) (out catalogapi.WaitingPicturePage, err error) {
	out.Pictures = []catalogapi.WaitingPicture{}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		rows, err := catalogdb.New(r).ListWaitingPictures(ctx, catalogdb.ListWaitingPicturesParams{Shop: who.Shop, After: after, Most: productsOnPage + 1})
		if err != nil {
			return err
		}
		if len(rows) > productsOnPage {
			rows = rows[:productsOnPage]
			out.Next = &rows[productsOnPage-1].ID
		}
		names := map[int64]*string{}
		for _, p := range rows {
			if _, known := names[p.CreatedBy]; !known {
				if names[p.CreatedBy], err = org.NameOf(ctx, r, p.CreatedBy); err != nil {
					return err
				}
			}
			out.Pictures = append(out.Pictures, catalogapi.WaitingPicture{ProductId: p.ProductID, TradeName: p.TradeName, NameTh: p.NameTh, GenericName: p.GenericName, StrengthText: p.StrengthText,
				Version: p.Version, WaitingPictureId: p.FileID, PictureId: p.PictureFileID, SentAt: p.CreatedAt.Time, SentBy: names[p.CreatedBy], IsProductChanged: p.IsRenamed, IsPictureChanged: p.IsPictureChanged})
		}
		return nil
	})
	return out, err
}

// sentPictures is a page of what somebody sent from this shop. It asks for no right: who lost it still hears what became of theirs.
func (s *Service) sentPictures(ctx context.Context, who db.Actor, in catalogapi.ListSentPicturesParams) (out catalogapi.SentPicturePage, err error) {
	out.Pictures = []catalogapi.SentPicture{}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		rows, err := catalogdb.New(r).ListSentPictures(ctx, catalogdb.ListSentPicturesParams{By: who.Staff, Shop: who.Shop, Product: in.ProductId, Before: in.Before, Most: productsOnPage + 1})
		if err != nil {
			return err
		}
		if len(rows) > productsOnPage {
			rows = rows[:productsOnPage]
			out.Next = &rows[productsOnPage-1].ID
		}
		for _, p := range rows {
			one := catalogapi.SentPicture{ProductId: p.ProductID, TradeName: p.TradeName, NameTh: p.NameTh, GenericName: p.GenericName, StrengthText: p.StrengthText,
				PictureId: p.FileID, SentAt: p.CreatedAt.Time, Outcome: catalogapi.SentPictureOutcome(p.Outcome)}
			if p.EndedAt.Valid {
				one.EndedAt = &p.EndedAt.Time
			}
			out.Pictures = append(out.Pictures, one)
		}
		return nil
	})
	return out, err
}

// decidePicture is for somebody who looked at the picture that waits, at the one that the product has and at the product of
// this version. When any of them is another one now, nothing is saved.
func (s *Service) decidePicture(ctx context.Context, who db.Actor, id int64, in catalogapi.PictureDecision) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		now, err := lockPicture(ctx, tx, id)
		if err != nil {
			return err
		}
		q := catalogdb.New(tx)
		sent, err := q.ReadSentPicture(ctx, catalogdb.ReadSentPictureParams{Product: id, File: in.WaitingPictureId})
		if db.NoRow(err) {
			return errWaitingChanged
		} else if err != nil {
			return err
		}
		action, outcome := pictureDeclined, "declined"
		if in.IsTaken {
			action, outcome = pictureTaken, "taken"
		}
		if sent.Outcome != nil {
			if *sent.Outcome == outcome && (!in.IsTaken || now.File == in.WaitingPictureId) { // also sent again, because the first answer was lost
				return nil
			}
			return errWaitingChanged
		}
		if now.File != in.PictureId {
			return errPictureChanged
		} else if now.Version != in.Version {
			return errChanged
		}
		if err := audit.Do(ctx, tx, action, ""); err != nil {
			return err
		}
		if err := q.EndSentPicture(ctx, catalogdb.EndSentPictureParams{ID: sent.ID, Outcome: outcome, By: who.Staff}); err != nil {
			return err
		}
		if in.IsTaken {
			return savePicture(ctx, tx, id, now.File, in.WaitingPictureId, false)
		}
		return files.Drop(ctx, tx, in.WaitingPictureId)
	})
}

// MayOpenPicture says whether who sees this picture: one that waits is only for who sent it and who may take it. The shelf
// gives nothing of another group.
func (s *Service) MayOpenPicture(ctx context.Context, who org.Caller, file int64) (may bool, err error) {
	if who.May(org.EditGoods) {
		return true, nil
	}
	err = s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) error {
		may, err = catalogdb.New(r).IsPictureFor(ctx, catalogdb.IsPictureForParams{File: file, By: who.Staff})
		return err
	})
	return may, err
}
