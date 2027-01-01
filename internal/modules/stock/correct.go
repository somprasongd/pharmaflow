package stock

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const lotCorrected = "lot.corrected"

// Sentences say in Thai what each action in the audit log means, for the page that shows it.
var Sentences = map[string]string{lotCorrected: "แก้เลข Lot หรือวันของล็อต", lotMoved: "ย้ายของเข้าหรือออกจากที่กัก หรือรอทำลาย", backorderEnded: "เลิกค้างรับเข้า เพราะไม่มีใบรับมา", backorderEndUndone: "ย้อนการเลิกค้างรับเข้า"}

var (
	errLotChanged    = problem.New(problem.Conflict, "changed", "มีคนแก้ล็อตนี้ไปก่อน ยังไม่ได้บันทึก ตรวจค่าตอนนี้แล้วแก้อีกครั้ง")
	errLotExpired    = problem.New(problem.Conflict, "lot_expired", "วันหมดอายุที่ใส่ผ่านไปแล้ว ยังไม่ได้บันทึก ถ้าบันทึก จะขายล็อตนี้ไม่ได้ ตรวจกับกล่องแล้วยืนยันวันนี้อีกครั้ง")
	errLotVoided     = problem.New(problem.Conflict, "lot_voided", "ล็อตนี้มาจากใบรับที่ยกเลิกไปแล้ว แก้ไม่ได้ ถ้าเริ่มร่างใหม่จากใบนั้นแล้ว ให้แก้ในร่าง")
	errSellableAgain = problem.New(problem.Conflict, "lot_sellable_again", "ล็อตนี้หมดอายุแล้ว ยังไม่ได้บันทึก ถ้าบันทึก ล็อตนี้จะกลับมาขายได้ ตรวจกับกล่องแล้วยืนยันวันหมดอายุเดิมอีกครั้ง")
)

const mostSame, changesOnPage = 50, 50

// facts are what a correction may change. Empty: not known.
type facts struct{ lotNo, made, expires string }

func factsOf(l stockdb.ReadLotRow) facts { return facts{l.LotNo, l.Made, l.Expires} }

func (f facts) shown() stockapi.LotValues {
	return stockapi.LotValues{LotNo: known(f.lotNo), MadeOn: known(f.made), ExpiresOn: known(f.expires)}
}

// after is what a lot becomes. What was not sent stays, so a request that forgets a field takes nothing away.
func after(in stockapi.LotCorrection, f facts) facts {
	for _, one := range []struct {
		field stockapi.LotField
		typed *string
		into  *string
	}{{stockapi.LotNumber, in.LotNo, &f.lotNo}, {stockapi.LotMade, in.MadeOn, &f.made}, {stockapi.LotExpires, in.ExpiresOn, &f.expires}} {
		if one.typed != nil {
			*one.into = *one.typed
		} else if slices.Contains(in.Clear, one.field) {
			*one.into = ""
		}
	}
	return f
}

// clean makes what was typed what is saved, and says everything that is wrong with it at once.
func clean(in *stockapi.LotCorrection) (wrong []problem.Field) {
	add := func(field, message string) { wrong = append(wrong, problem.Field{Name: field, Message: message}) }
	if reason, ok := org.Detail(&in.Reason, 200); !ok || reason == nil {
		add("reason", "ใส่เหตุผลที่แก้ ไม่เกิน 200 ตัวอักษร")
	} else {
		in.Reason = *reason
	}
	if in.LotNo != nil {
		no, ok := org.Detail(in.LotNo, 50)
		if in.LotNo = no; !ok || no == nil {
			add("lotNo", "ใส่ข้อความที่มีตัวอักษรหรือตัวเลข ไม่เกิน 50 ตัวอักษร ถ้าไม่ทราบให้เลือกล้างช่องนี้")
		}
	}
	day := func(field string, typed *string) {
		if typed == nil {
			return
		} else if at, err := time.Parse(time.DateOnly, *typed); err != nil || at.Year() < 2000 {
			add(field, "ใส่วันที่ เช่น 2026-12-31 ถ้าไม่ทราบให้เลือกล้างช่องนี้")
		} else if at.Year() >= 2400 {
			add(field, "ดูเหมือนปี พ.ศ. ต้องเป็นปี ค.ศ.")
		}
	}
	day("madeOn", in.MadeOn)
	day("expiresOn", in.ExpiresOn)
	typed := map[stockapi.LotField]bool{stockapi.LotNumber: in.LotNo != nil, stockapi.LotMade: in.MadeOn != nil, stockapi.LotExpires: in.ExpiresOn != nil}
	for i, field := range in.Clear {
		if isTyped, isKnown := typed[field]; !isKnown || isTyped {
			add(fmt.Sprintf("clear.%d", i), "ล้างได้เฉพาะเลข Lot วันผลิต หรือวันหมดอายุ ที่ไม่ได้ใส่ค่าใหม่มาด้วย")
		}
	}
	return wrong
}

// correct changes the number and dates of a lot. Locks as everybody who moves the product: the product, and then the lot. The
// lot comes too with errLotChanged, errLotVoided, errLotExpired and errSellableAgain, as it is now.
func (s *Service) correct(ctx context.Context, who db.Actor, id int64, in stockapi.LotCorrection) (out stockapi.LotCorrected, err error) {
	wrong := clean(&in)
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ReceiveGoods); err != nil {
			return err
		}
		q, lots := stockdb.New(tx), []int64{id}
		found, err := q.ProductsOfLots(ctx, stockdb.ProductsOfLotsParams{Shop: who.Shop, Lots: lots})
		if err != nil {
			return err
		} else if len(found) == 0 {
			return ErrNoLot
		} else if len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		if err := Lock(ctx, tx, []int64{found[0].ProductID}); err != nil {
			return err
		}
		if err := q.LockLots(ctx, stockdb.LockLotsParams{Shop: who.Shop, Lots: lots}); err != nil {
			return err
		}
		read := stockdb.ReadLotParams{Shop: who.Shop, ID: id}
		now, err := q.ReadLot(ctx, read)
		if err != nil {
			return err
		}
		out = stockapi.LotCorrected{Lot: lotOf(now), IsChanged: true}
		next := after(in, factsOf(now))
		if in.Version != now.Version {
			if isAgain, err := sentBefore(ctx, tx, id, in); err != nil {
				return err
			} else if !isAgain {
				return errLotChanged
			}
		} else if out.IsChanged = next != factsOf(now); out.IsChanged {
			if isVoided, err := q.IsLotVoided(ctx, stockdb.IsLotVoidedParams{Shop: who.Shop, Lot: id}); err != nil {
				return err
			} else if isVoided {
				return errLotVoided
			}
			if err := allows(ctx, tx, next, now, in); err != nil {
				return err
			}
			if err := audit.Do(ctx, tx, lotCorrected, ""); err != nil { // the history of the lot has the reason
				return err
			}
			if err := q.CorrectLot(ctx, stockdb.CorrectLotParams{Lot: id, Version: now.Version + 1, LotNo: known(next.lotNo), Made: known(next.made), Expires: known(next.expires), Reason: in.Reason}); err != nil {
				return err
			}
			if now, err = q.ReadLot(ctx, read); err != nil {
				return err
			}
			out.Lot = lotOf(now)
		}
		out.SameLots, out.HasMoreSameLots, err = sameLots(ctx, tx, now)
		return err
	})
	return out, err
}

// allows refuses dates in the wrong order, and a year that the lot has had since before the database refused it. Unless the
// person saw that very day, it also refuses a new last day that is over, and to sell again what was over on the old one.
func allows(ctx context.Context, tx *db.Tx, next facts, now stockdb.ReadLotRow, in stockapi.LotCorrection) error {
	for _, day := range [][2]string{{"madeOn", next.made}, {"expiresOn", next.expires}} {
		if day[1] != "" && day[1] < "2000" {
			return problem.Wrong(problem.Field{Name: day[0], Message: "วันนี้ของล็อตผิดปีอยู่ก่อนแล้ว ใส่วันที่ถูกจากกล่องด้วย"})
		}
	}
	if next.made != "" && next.expires != "" && next.made > next.expires { // both are such as 2026-12-31
		field := "expiresOn"
		if next.expires == now.Expires {
			field = "madeOn"
		}
		return problem.Wrong(problem.Field{Name: field, Message: "วันหมดอายุอยู่ก่อนวันผลิต"})
	}
	if next.expires == now.Expires {
		return nil
	}
	isOver := false
	if next.expires != "" {
		var err error
		if isOver, err = stockdb.New(tx).IsExpired(ctx, next.expires); err != nil {
			return err
		}
	}
	if isOver && (in.ExpiredSeen == nil || *in.ExpiredSeen != next.expires) {
		return errLotExpired
	} else if !isOver && now.IsExpired && (in.SellableAgainSeen == nil || *in.SellableAgainSeen != now.Expires) {
		return errSellableAgain
	}
	return nil
}

// sentBefore says whether this person saved this very request already, and the answer was lost.
func sentBefore(ctx context.Context, tx *db.Tx, id int64, in stockapi.LotCorrection) (bool, error) {
	was, err := stockdb.New(tx).ListLotChanges(ctx, stockdb.ListLotChangesParams{Shop: tx.Actor().Shop, Lot: id, Before: new(in.Version + 2), Most: 1})
	if err != nil || len(was) == 0 || was[0].Version != in.Version+1 {
		return false, err
	}
	c := was[0]
	return c.CreatedBy == tx.Actor().Staff && c.Reason == in.Reason && after(in, facts{c.OldLotNo, c.OldMade, c.OldExpires}) == facts{c.LotNo, c.Made, c.Expires}, nil
}

func lotOf(l stockdb.ReadLotRow) stockapi.Lot {
	return stockapi.Lot{Id: l.ID, ProductId: l.ProductID, LotNo: known(l.LotNo), MadeOn: known(l.Made), ExpiresOn: known(l.Expires), IsExpired: l.IsExpired, ReceivedAt: l.CreatedAt.Time, Version: l.Version}
}

func sameLots(ctx context.Context, r db.Reader, l stockdb.ReadLotRow) (same []stockapi.SameLot, hasMore bool, err error) {
	same = []stockapi.SameLot{}
	if l.LotNo == "" {
		return same, false, nil
	}
	rows, err := stockdb.New(r).SameLots(ctx, stockdb.SameLotsParams{Shop: r.Actor().Shop, Product: l.ProductID, But: l.ID, LotNo: l.LotNo, Most: mostSame + 1})
	if hasMore = len(rows) > mostSame; hasMore {
		rows = rows[:mostSame]
	}
	for _, row := range rows {
		one := stockapi.SameLot{Id: row.ID, LotNo: row.LotNo, ExpiresOn: known(row.Expires), ReceivedAt: row.CreatedAt.Time}
		if row.Expires != "" && l.Expires != "" {
			one.IsExpiryDifferent = new(row.Expires != l.Expires)
		}
		same = append(same, one)
	}
	return same, hasMore, err
}

// lot is a lot and one page of its history: what was corrected before that version, or the last of all.
func (s *Service) lot(ctx context.Context, who db.Actor, id int64, before *int32) (out stockapi.LotWithHistory, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := stockdb.New(r)
		now, err := q.ReadLot(ctx, stockdb.ReadLotParams{Shop: who.Shop, ID: id})
		if db.NoRow(err) {
			return ErrNoLot
		} else if err != nil {
			return err
		}
		rows, err := q.ListLotChanges(ctx, stockdb.ListLotChangesParams{Shop: who.Shop, Lot: id, Before: before, Most: changesOnPage + 1})
		if err != nil {
			return err
		}
		out = stockapi.LotWithHistory{Lot: lotOf(now), Changes: []stockapi.LotChange{}}
		if len(rows) > changesOnPage {
			rows = rows[:changesOnPage]
			out.Next = &rows[changesOnPage-1].Version
		}
		names := map[int64]*string{}
		for _, c := range rows {
			if _, ok := names[c.CreatedBy]; !ok {
				if names[c.CreatedBy], err = org.NameOf(ctx, r, c.CreatedBy); err != nil {
					return err
				}
			}
			out.Changes = append(out.Changes, stockapi.LotChange{Version: c.Version, At: c.CreatedAt.Time, By: names[c.CreatedBy], Reason: c.Reason,
				Before: facts{c.OldLotNo, c.OldMade, c.OldExpires}.shown(), After: facts{c.LotNo, c.Made, c.Expires}.shown()})
		}
		return nil
	})
	return out, err
}
