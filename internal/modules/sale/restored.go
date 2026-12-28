package sale

import (
	"context"
	"slices"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// SoldWith is the set of data that a device sold a bill with, as the device says: its epoch, and the time of the server in it. Empty: it
// does not say.
type SoldWith struct{ Epoch, SetAt string }

// before is until when the numbers were given that a bill can name, when it was sold before the server was restored. Nil: it was sold with
// the database of now, or does not say. It compares no name, as somebody may have changed one, and no clock of the device. The device had
// every number from a set, so each was given before the time of that set. The backup may not have had it yet, and then the database gave
// it to something else, after the server was restored, which was later still. Not so when the server was restored twice, and the second time from
// a later backup than the first: then nothing tells (docs/design/06-offline-printing.md section 2). What the device says can only make this look at more.
func (with SoldWith) before(ctx context.Context, r db.Reader) (*time.Time, error) {
	if with.Epoch == "" {
		return nil, nil
	}
	point, err := db.PointOf(ctx, r)
	if err != nil || point.Epoch == with.Epoch {
		return nil, err
	}
	at, isMoment := moment(time.RFC3339, with.SetAt)
	if !isMoment {
		return new(time.Time{}), nil // nobody can tell, and everything here came later
	}
	return new(at.Add(time.Millisecond)), nil // a device keeps no microseconds, and nobody restores a server within a millisecond
}

// renumbered is what of a bill has a number that stands for something else here.
type renumbered struct{ products, units, lots []int64 }

// goodsAfter comes after catalog.KeepUnits. Nothing here can be added to it before the transaction ends and still be taken from the stock.
func goodsAfter(ctx context.Context, tx *db.Tx, at time.Time, b Bill) (is renumbered, err error) {
	var products, units, lots []int64
	for _, l := range b.Lines {
		products, units = append(products, l.Product), append(units, l.Unit)
		for _, p := range l.Picked {
			lots = append(lots, p.Lot)
		}
	}
	if err := stock.Lock(ctx, tx, products); err != nil {
		return is, err
	}
	if is.products, is.units, err = catalog.AddedAfter(ctx, tx, products, units, at); err != nil {
		return is, err
	}
	is.lots, err = stock.AddedAfter(ctx, tx, lots, at)
	return is, err
}

func (is renumbered) has(l Line) bool {
	return slices.Contains(is.products, l.Product) || slices.Contains(is.units, l.Unit) ||
		slices.ContainsFunc(l.Picked, func(p Picked) bool { return slices.Contains(is.lots, p.Lot) })
}

// known leaves out the units that the bill does not mean.
func (is renumbered) known(units []catalog.Unit) []catalog.Unit {
	return slices.DeleteFunc(units, func(u catalog.Unit) bool {
		return slices.Contains(is.products, u.Product) || slices.Contains(is.units, u.ID)
	})
}

// strangers are the numbers of people in a text of a bill that are not those whom it means. Also those that nobody has yet: the next person
// gets one, and what is kept of a bill never changes. users: more people to look at.
func strangers(ctx context.Context, r db.Reader, before *time.Time, content []byte, users ...int64) ([]int64, error) {
	if before == nil {
		return nil, nil
	}
	all, _ := partiesIn(content)
	return org.NotAddedBy(ctx, r, append(all, users...), *before)
}

// partiesBut is partiesIn without others, who are strangers. Then not all of them are known.
func partiesBut(others []int64, content []byte) (all []int64, isAll bool) {
	all, isAll = partiesIn(content)
	n := len(all)
	all = slices.DeleteFunc(all, func(one int64) bool { return slices.Contains(others, one) })
	return all, isAll && len(all) == n
}
