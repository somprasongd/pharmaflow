package sale

import (
	"context"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// bySeller are the reasons that say whether who sold used the device. No device hears of them, not even how many there are: they hang on a PIN.
var bySeller = []string{SellerNotUnlocked, SellerPINWrong, SellerInPause, SellerUnproven}

// whoUsed asks org who used the device when it sold a bill. Nil: the bill does not say who sold or when, which has a reason of its own.
func whoUsed(ctx context.Context, tx *db.Tx, b Bill, row saledb.AddSentParams) (*org.UsedBy, error) {
	at, isMoment := moment(time.RFC3339, b.SoldAt)
	if b.Seller == nil || !isMoment || at.After(time.Now().Add(fastClock)) {
		return nil, nil
	}
	use := org.Use{Device: tx.Actor().Device, Staff: *b.Seller, Series: row.Series, At: at, Slack: fastClock}
	if row.Seq != nil {
		use.Seq = *row.Seq
	}
	is, err := org.WhoUsed(ctx, tx, use)
	return &is, err
}

// sellerWhy is the reason of a new bill for what whoUsed found, or empty. isVague: the number, the series, the clock or the database of the bill is not
// one that can be compared. Then, and while something that the device numbered in between did not come, nobody can tell, and nobody is said to have done anything.
func sellerWhy(ctx context.Context, tx *db.Tx, is org.UsedBy, row saledb.AddSentParams, isVague bool) (string, error) {
	if is.Proof == org.Proven && (is.IsSure || isVague) {
		return "", nil
	}
	if !isVague {
		lacks, err := lacksNumbers(ctx, tx, is, *row.Series, *row.Seq)
		if err != nil {
			return "", err
		}
		isVague = lacks
	}
	switch {
	case isVague || is.Proof == org.NotProven:
		return SellerUnproven, nil
	case is.Proof == org.Proven:
		return "", nil
	case is.Proof == org.ProofPaused:
		return SellerInPause, nil
	case is.Proof == org.ProofWrong:
		return SellerPINWrong, nil
	}
	return SellerNotUnlocked, nil
}

// lacksNumbers is whether something did not come that the device numbered before seq, and after what is tells of.
func lacksNumbers(ctx context.Context, tx *db.Tx, is org.UsedBy, series string, seq int64) (bool, error) {
	q, shop, device, after := saledb.New(tx), tx.Actor().Shop, tx.Actor().Device, is.After
	if !is.Since.IsZero() {
		sold, err := q.NumberSoldBefore(ctx, saledb.NumberSoldBeforeParams{Shop: shop, Device: device, Series: series, Seq: seq, At: pgtype.Timestamptz{Time: is.Since, Valid: true}})
		if err != nil {
			return false, err
		}
		after = max(after, sold)
	}
	if seq-after <= 1 {
		return false, nil
	}
	_, others, err := org.EventNumbers(ctx, tx, org.Spans{Devices: []int64{device}, Series: []string{series}, Seqs: []int64{after + 1}, Untils: []int64{seq - 1}})
	if err != nil {
		return false, err
	}
	return q.LacksNumbers(ctx, saledb.LacksNumbersParams{Shop: shop, Device: device, Series: series, After: after, Until: seq, Others: slices.Concat([]int64{}, others)})
}
