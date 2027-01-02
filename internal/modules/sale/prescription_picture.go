package sale

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"hash"
	"io"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// The pictures of a prescription (test/scenarios/POS-07.md, from S170 on). The prescription names each one, and the device sends it after the bill. No bill waits for one.

const (
	mostPaperPictures  = 4     // of one prescription
	mostPicturesOfADay = 1_000 // of a shop. It only stops a device gone wrong from filling the storage
	paperPictureCame   = "bill.picture_came"
	paperPictureSeen   = "bill.picture_seen" // names the bill. What opens the file adds an entry of its own, which names that
)

var (
	errBillNotHere     = problem.New(problem.Conflict, "bill_not_here", "เซิร์ฟเวอร์ยังไม่ได้รับบิลของรูปนี้จากเครื่องนี้ ส่งรูปใหม่หลังจากส่งบิลแล้ว")
	errPictureNotTaken = problem.New(problem.Conflict, "picture_not_taken", "รูปนี้ไม่ใช่รูปที่ใบสั่งยาของบิลบอกไว้ เซิร์ฟเวอร์จึงไม่รับ")
	errPictureSlow     = problem.New(problem.Unavailable, "upload_slow", "ได้รับรูปไม่ครบ ส่งใหม่ภายหลัง")
	errPictureIsThere  = errors.New("sale: this picture came before") // only undoes the row of a file
)

// namedPicture passes on a picture of so many bytes, and ends with an error when it is not the one that the prescription names.
type namedPicture struct {
	from io.Reader
	hash hash.Hash
	left int64
	name string
}

// pictureHash begins what a prescription with this salt calls a picture of size bytes, which come next. As in seal, each part has its length before it.
func pictureHash(salt string, size int64) hash.Hash {
	h := sha256.New()
	for _, part := range []string{salt, "picture"} {
		h.Write(binary.BigEndian.AppendUint32(nil, uint32(len(part)))) // #nosec G115 -- 64 and 7
		h.Write([]byte(part))
	}
	h.Write(binary.BigEndian.AppendUint32(nil, uint32(size))) // #nosec G115 -- files.MaxSize is far below, and more is refused
	return h
}

func (n *namedPicture) Read(p []byte) (int, error) {
	got, err := n.from.Read(p)
	n.hash.Write(p[:got])
	n.left -= int64(got)
	if !errors.Is(err, io.EOF) {
		return got, err
	}
	if n.left > 0 { // the library does not always say that the line was cut
		return got, errPictureSlow
	}
	if hex.EncodeToString(n.hash.Sum(nil)) != n.name {
		return got, errPictureNotTaken
	}
	return got, err
}

// TakePicture keeps a picture of size bytes that a prescription of this device names so. Nobody has to stand there, as for Send. No transaction is open while it comes in, so it looks before, to store
// nothing in vain. After bill_not_here it may be taken later, and after picture_not_taken never. Sent again, it is there already.
func (s *Service) TakePicture(ctx context.Context, who db.Actor, shelf *files.Shelf, bill pgtype.UUID, name string, size int64, picture io.Reader) error {
	who = db.Actor{Shop: who.Shop, Device: who.Device, Job: "prescription-picture"}
	var of saledb.PictureToComeRow
	err := s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) (err error) {
		q := saledb.New(r)
		if of, err = q.PictureToCome(ctx, saledb.PictureToComeParams{Shop: who.Shop, Device: who.Device, Bill: bill, Picture: name}); db.NoRow(err) {
			isHere, err := q.HasSentBill(ctx, saledb.HasSentBillParams{Shop: who.Shop, Device: who.Device, Bill: bill})
			if err != nil {
				return err
			} else if !isHere {
				return errBillNotHere
			}
			return errPictureNotTaken
		} else if err != nil {
			return err
		}
		if of.FileID != nil {
			return errPictureIsThere
		}
		_, shop, err := files.Added(ctx, r, files.Prescription)
		if err == nil && shop.Files >= mostPicturesOfADay {
			p := problem.New(problem.TooMany, "too_many_pictures", "สาขานี้ส่งรูปใบสั่งยาครบ 1,000 รูปใน 24 ชั่วโมงแล้ว รอก่อนแล้วส่งใหม่")
			p.Wait = shop.Wait
			return p
		}
		return err
	})
	if err == nil {
		picture, err = files.Picture(&namedPicture{picture, pictureHash(*of.SealSalt, size), size, name})
	}
	if err == nil {
		_, err = shelf.Add(ctx, who, files.Prescription, picture, paperPictureCame, "", func(ctx context.Context, tx *db.Tx, file int64) error {
			if err := org.MustNotBeRevoked(ctx, tx); err != nil {
				return err
			}
			added, err := saledb.New(tx).AddPrescriptionPicture(ctx, saledb.AddPrescriptionPictureParams{Prescription: of.ID, N: of.N, File: file})
			if err == nil && added == 0 { // both were on their way at once
				return errPictureIsThere
			}
			return err
		})
	}
	if errors.Is(err, errPictureIsThere) {
		return nil
	}
	if why := files.Refused(err); why != nil {
		return problem.Wrong(problem.Field{Name: "picture", Message: why.Error()})
	}
	return err
}

// pictures are those that the prescription of the bill names, in its order. Of one that is not of the bill there are none.
func (s sheet) pictures(ctx context.Context, r db.Reader) ([]saleapi.PrescriptionPicture, error) {
	if len(s.its.Pictures) == 0 {
		return nil, nil
	}
	came, err := saledb.New(r).PrescriptionPictures(ctx, saledb.PrescriptionPicturesParams{Shop: r.Actor().Shop, Device: s.its.device, Bill: s.EventID})
	out := make([]saleapi.PrescriptionPicture, len(s.its.Pictures))
	for i, name := range s.its.Pictures {
		if at := slices.IndexFunc(came, func(one saledb.PrescriptionPicturesRow) bool { return one.Picture == name }); at >= 0 {
			out[i].FileId = &came[at].FileID
		}
	}
	return out, err
}

// SeePicture says whether who may open this file of a prescription now: whoever may read the prescription of that bill, and only one that is of the bill. It saves that they looked, or nobody opens it.
func (s *Service) SeePicture(ctx context.Context, who db.Actor, file int64) (bool, error) {
	err := s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockOneRight(ctx, tx, org.ViewHealth, org.OpenHealth); err != nil {
			return err
		}
		me, err := seeing(ctx, tx)
		if err != nil {
			return err
		}
		bill, err := saledb.New(tx).BillOfPicture(ctx, saledb.BillOfPictureParams{Shop: who.Shop, File: file})
		if db.NoRow(err) {
			return errNoPaper
		} else if err != nil {
			return err
		}
		of, err := me.sheetOf(ctx, tx, bill)
		if err != nil {
			return err
		}
		its, err := of.pictures(ctx, tx)
		if err != nil {
			return err
		} else if !slices.ContainsFunc(its, func(one saleapi.PrescriptionPicture) bool { return one.FileId != nil && *one.FileId == file }) {
			return errNoPaper
		}
		return audit.Event(ctx, tx, paperPictureSeen, "", audit.Row{Table: "sale.sale", ID: bill})
	})
	if errors.Is(err, org.ErrForbidden) || errors.Is(err, errNoBill) || errors.Is(err, errNoPaper) {
		return false, nil
	}
	return err == nil, err
}
