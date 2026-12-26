package org

import (
	"context"
	"fmt"
	"io"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// How many files of one kind, logos or letters behind an answer, somebody and everybody in a shop may send in 24 hours. Nobody
// needs more to find a logo that looks right, or for the pages of a letter. Each may have 10 MB. An old logo stays for 30 days at least, and the weekly
// job takes no more than 100 files at a time, so a shop that sends 40 every day fills the storage faster than the job empties it. A letter always stays.
const filesOfPerson, filesOfShop = 20, 40

var errLogoChanged = problem.New(problem.Conflict, "logo_changed", "โลโก้ไม่ใช่รูปที่เห็นอยู่แล้ว อาจมีคนเปลี่ยนไปก่อน หรือครั้งก่อนของคุณบันทึกแล้ว โหลดใหม่แล้วดูโลโก้ตอนนี้")

// logo is the number of the file of the logo, 0 when the shop has none.
func (s *Service) logo(ctx context.Context, who db.Actor) (file int64, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		file, err = orgdb.New(r).ReadLogo(ctx)
		return err
	})
	return file, err
}

// ChangeLogo gives the shop of who another logo in place of the file seen, 0 for none. It has no transaction open while
// the picture comes in and is stored, so it asks for the right and for the logo before, to store nothing in vain, and
// again in the transaction that saves.
func (s *Service) ChangeLogo(ctx context.Context, who db.Actor, shelf *files.Shelf, seen int64, picture io.Reader) error {
	err := s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := orgdb.New(r)
		if _, err := readAuthority(ctx, q, who.Staff); err != nil {
			return err
		}
		if now, err := q.ReadLogo(ctx); err != nil {
			return err
		} else if now != seen {
			return errLogoChanged
		}
		return roomFor(ctx, r, files.Logo, 1, tooManyLogos)
	})
	if err != nil {
		return err
	}
	if picture, err = files.Picture(picture); err == nil {
		_, err = shelf.Add(ctx, who, files.Logo, picture, logoChanged, "", func(ctx context.Context, tx *db.Tx, file int64) error {
			now, err := lockLogo(ctx, tx)
			if err != nil {
				return err
			}
			if now != seen {
				return errLogoChanged
			}
			if err := roomFor(ctx, tx, files.Logo, 0, tooManyLogos); err != nil { // this one is counted already
				return err
			}
			return saveLogo(ctx, tx, now, file)
		})
	}
	if why := files.Refused(err); why != nil {
		return problem.Wrong(problem.Field{Name: "picture", Message: why.Error()})
	}
	return err
}

func (s *Service) removeLogo(ctx context.Context, who db.Actor, seen int64) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		now, err := lockLogo(ctx, tx)
		if err != nil || now == 0 { // also sent again, because the first answer was lost
			return err
		}
		if now != seen {
			return errLogoChanged
		}
		if err := audit.Do(ctx, tx, logoRemoved, ""); err != nil {
			return err
		}
		return saveLogo(ctx, tx, now, 0)
	})
}

// lockLogo asks for the right again, and lets nobody else change the shop until the end.
func lockLogo(ctx context.Context, tx *db.Tx) (now int64, err error) {
	if _, err := lockAuthority(ctx, tx); err != nil {
		return 0, err
	}
	q := orgdb.New(tx)
	if err := q.LockShop(ctx); err != nil {
		return 0, err
	}
	return q.ReadLogo(ctx)
}

// saveLogo lets the old file go only after nothing refers to it.
func saveLogo(ctx context.Context, tx *db.Tx, old, file int64) error {
	if err := orgdb.New(tx).SaveLogo(ctx, orgdb.SaveLogoParams{File: file, By: tx.Actor().Staff}); err != nil || old == 0 {
		return err
	}
	return files.Drop(ctx, tx, old)
}

// roomFor refuses when there would be too many files of the kind with so many more.
func roomFor(ctx context.Context, r db.Reader, kind files.Kind, more int64, tooMany func(whose string, most int, n files.Count) error) error {
	mine, shop, err := files.Added(ctx, r, kind)
	switch {
	case err != nil:
		return err
	case shop.Files+more > filesOfShop:
		return tooMany("สาขานี้", filesOfShop, shop)
	case mine.Files+more > filesOfPerson:
		return tooMany("คุณ", filesOfPerson, mine)
	}
	return nil
}

func tooManyLogos(whose string, most int, n files.Count) error {
	p := problem.New(problem.TooMany, "too_many_logos", fmt.Sprintf("%sส่งโลโก้ครบ %d ครั้งใน 24 ชั่วโมงแล้ว รอก่อนแล้วส่งใหม่", whose, most))
	p.Wait = n.Wait
	return p
}
