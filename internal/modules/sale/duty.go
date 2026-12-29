package sale

import (
	"context"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// byDuty are the reasons that say whether a pharmacist was on duty (gate 3). As bySeller no device hears of them: they hang on a PIN.
var byDuty = []string{NoPharmacist, DutyUnproven}

// onDuty is how to find out whether a pharmacist was on duty when a bill was sold, by what its number and its time say. Nobody can tell when one of the two cannot be
// compared, or it is of a database of before: people look at the bill for that already, and it does not say that somebody was there.
func onDuty(b Bill, with SoldWith, row saledb.AddSentParams, isClockOther bool) func(context.Context, db.Reader) (org.DutyState, error) {
	return func(ctx context.Context, r db.Reader) (org.DutyState, error) {
		at, isMoment := moment(time.RFC3339, b.SoldAt)
		if isClockOther || !isMoment || row.Series == nil || row.Seq == nil {
			return org.DutyUnknown, nil
		}
		q, shop := saledb.New(r), r.Actor().Shop
		use := org.Use{Device: r.Actor().Device, Series: row.Series, Seq: *row.Seq, At: at}
		isGood, err := q.IsNumberGood(ctx, saledb.IsNumberGoodParams{Shop: shop, Device: use.Device, Series: *row.Series, Seq: use.Seq, Event: row.Event})
		if err != nil || !isGood {
			return org.DutyUnknown, err
		}
		if before, err := with.before(ctx, r); err != nil || before != nil {
			return org.DutyUnknown, err
		}
		// A device gets another series when it was cleared, and then nobody is on duty on it any more although nobody left. So only its last series tells of anybody.
		hasAll := func(device int64, series string, after int64) (bool, error) {
			last, until, isFromStart := *row.Series, use.Seq, series == "" && after == 0
			if device != use.Device {
				var err error
				if last, err = q.LastSeries(ctx, saledb.LastSeriesParams{Shop: shop, Device: device}); db.NoRow(err) {
					return isFromStart, nil // it never numbered anything, so nobody was on duty on it
				} else if err != nil {
					return false, err
				}
				if until, err = org.NextAfter(ctx, r, device, last, after, at.Add(fastClock)); err != nil {
					return false, err
				}
			}
			if series != last && !isFromStart || until == 0 {
				return false, nil
			}
			lacks, err := lacksBetween(ctx, r, device, last, after, until)
			return !lacks, err
		}
		if first, err := org.PharmacistAt(ctx, r, use, hasAll); err != nil || first == org.DutyUnknown {
			return first, err
		}
		return org.PharmacistAt(ctx, r, use, hasAll) // all that was counted is in this answer
	}
}

// ofDuty is what people have to look at then. When it fails the bill stays: an error is only that the transaction is lost.
func (by proof) ofDuty(ctx context.Context, tx *db.Tx) (all []ask, err error) {
	var is org.DutyState
	failed, err := tx.Try(ctx, func() (err error) {
		is, err = by.duty(ctx, tx)
		return err
	})
	if failed != nil {
		log.Error(ctx, "a bill could not be compared with the duties", log.Err(failed))
		is = org.DutyUnknown
	}
	all = addTo(all, is == org.DutyOff, 0, NoPharmacist)
	return addTo(all, is == org.DutyUnknown, 0, DutyUnproven), err
}
