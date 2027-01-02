package stock

import (
	"context"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// slowest is how long a sale or a correction may wait for the other (statement_timeout). The database keeps when each began, so two that are no further apart may have come in either order.
const slowest = 30 * time.Second

// Took is some of a lot that a line of a bill took.
type Took struct {
	Lot     Lot   // as it is now, without Made
	Qty     int32 // in the base unit of the line
	At      time.Time
	IsLater bool       // it filled what the line lacked. That it did says something about costs: only for who may see them
	Change  *LotChange // nil: its number and last day are what they were
}

// LotChange is that the number or the last day of a lot is, or may be, another one than at some moment.
type LotChange struct {
	At  time.Time // the last one
	Was *Named    // nil: nobody can tell
}

// Named is what is on the box of a lot. Nil: not known.
type Named struct{ LotNo, Expires *string }

// TookBy gives it for each of these lines of bills, what they took when the bill came first. It reads as often for many lines as for one.
func TookBy(ctx context.Context, r db.Reader, refs []string) (map[string][]Took, error) {
	q, shop := stockdb.New(r), r.Actor().Shop
	rows, err := q.TakenLots(ctx, stockdb.TakenLotsParams{Shop: shop, Refs: refs})
	if err != nil {
		return nil, err
	}
	corrected, changes := []int64{}, map[int64][]stockdb.ChangesOfLotsRow{}
	for _, row := range rows {
		if row.IsCorrected {
			corrected = append(corrected, row.LotID)
		}
	}
	if len(corrected) > 0 {
		found, err := q.ChangesOfLots(ctx, stockdb.ChangesOfLotsParams{Shop: shop, Lots: corrected})
		if err != nil {
			return nil, err
		}
		for _, c := range found {
			changes[c.LotID] = append(changes[c.LotID], c)
		}
	}
	all := map[string][]Took{}
	for _, row := range rows {
		all[row.Ref] = append(all[row.Ref], Took{Lot{ID: row.LotID, LotNo: row.LotNo, Expires: known(row.Expires), IsCorrected: row.IsCorrected}, row.Qty, row.At.Time, row.IsLater, changeSince(row.At.Time, changes[row.LotID])})
	}
	return all, nil
}

// changeSince compares a lot now with what it was at a moment. changes: all of its corrections, in their order.
func changeSince(at time.Time, changes []stockdb.ChangesOfLotsRow) *LotChange {
	// Somewhere from first to last is where that moment falls between them. The clock of the server may have gone back, so their times may not be in order.
	first, last := 0, len(changes)
	for i, c := range changes {
		if at.Sub(c.CreatedAt.Time) > slowest {
			first = i + 1
		}
		if last == len(changes) && c.CreatedAt.Time.Sub(at) > slowest {
			last = i
		}
	}
	first, last = min(first, last), max(first, last)
	type name struct{ lotNo, expires string }
	was := func(i int) name { // after i corrections
		if i < len(changes) {
			return name{changes[i].OldLotNo, changes[i].OldExpires}
		}
		return name{changes[i-1].LotNo, changes[i-1].Expires}
	}
	var out *LotChange
	isSure := true
	for i, c := range changes {
		if i >= first && was(i) != was(i+1) {
			out, isSure = &LotChange{At: c.CreatedAt.Time}, isSure && i >= last
		}
	}
	if out == nil || isSure && was(last) == was(len(changes)) {
		return nil
	} else if isSure {
		out.Was = &Named{known(was(last).lotNo), known(was(last).expires)}
	}
	return out
}
