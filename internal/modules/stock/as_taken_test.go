package stock

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
)

// Three corrections and one sale, in every order, near and far apart, each recorded as of when it began: what it says is never wrong.
func TestWhatALotWasIsNeverAGuess(t *testing.T) {
	start := time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC)
	names := [...]string{"", "A", "B"}
	sure, unsure, same := 0, 0, 0
	for code := range 81 { // the number of the lot at first and after each correction
		states := [4]string{names[code%3], names[code/3%3], names[code/9%3], names[code/27]}
		for place := range 4 { // how many of them came before the sale
			for how := range 256 { // of each of the four in turn: how long after the one before, and how long ago it began
				var sold time.Time
				changes, isFar := []stockdb.ChangesOfLotsRow{}, true
				for i, now := 0, start; i < 4; i++ {
					gap, wait := time.Second, time.Duration(0)
					if how>>i&1 == 1 {
						gap = 90 * time.Second
					}
					if how>>(4+i)&1 == 1 {
						wait = 29 * time.Second
					}
					isFar = isFar && gap > time.Minute
					now = now.Add(gap)
					if i == place {
						sold = now.Add(-wait)
						continue
					}
					n := len(changes)
					changes = append(changes, stockdb.ChangesOfLotsRow{OldLotNo: states[n], LotNo: states[n+1], CreatedAt: pgtype.Timestamptz{Time: now.Add(-wait), Valid: true}})
				}
				out := changeSince(sold, changes)
				switch {
				case out == nil && states[place] == states[3]:
					same++
				case out != nil && out.Was == nil && !isFar:
					unsure++
				case out != nil && out.Was != nil && states[place] != states[3] && (out.Was.LotNo == nil) == (states[place] == "") && (out.Was.LotNo == nil || *out.Was.LotNo == states[place]):
					sure++
				default:
					t.Fatalf("BIL-01/S313 BIL-01/S317 %q, sold after %d of 3, times %08b: %+v", states, place, how, out)
				}
			}
		}
	}
	if sure == 0 || unsure == 0 || same == 0 {
		t.Errorf("BIL-01/S317 sure %d, unsure %d, same %d", sure, unsure, same)
	}
	at := func(minutes int, was, is string) stockdb.ChangesOfLotsRow {
		return stockdb.ChangesOfLotsRow{OldLotNo: was, LotNo: is, CreatedAt: pgtype.Timestamptz{Time: start.Add(time.Duration(minutes) * time.Minute), Valid: true}}
	}
	for _, back := range [][]stockdb.ChangesOfLotsRow{{at(5, "A", "B"), at(-5, "B", "C")}, {at(-9, "", "A"), at(5, "A", "B"), at(0, "B", "C")}} {
		if out := changeSince(start, back); out == nil || out.Was != nil {
			t.Errorf("BIL-01/S317 the clock went back: %+v", out)
		}
	}
	if out := changeSince(start, []stockdb.ChangesOfLotsRow{at(0, "A", "A"), at(5, "A", "B")}); out == nil || out.Was == nil || *out.Was.LotNo != "A" {
		t.Errorf("BIL-01/S317 in either order it was the same: %+v", out)
	}
}
