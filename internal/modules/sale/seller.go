package sale

import (
	"context"
	"reflect"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// bySeller are the reasons that say whether who sold used the device. No device hears of them, not even how many there are: they hang on a PIN.
var bySeller = []string{SellerNotUnlocked, SellerPINWrong, SellerInPause, SellerUnproven}

// proof is what the unlocks of a device say about who sold a bill.
type proof struct {
	paper *prescription                                               // what came next to the bill
	why   string                                                      // one of bySeller, or empty
	users []int64                                                     // who used it, when that was somebody else. Not told with SellerUnproven: then nobody knows
	duty  func(context.Context, db.Reader, []int64) ([]string, error) // see onDuty. Nil: nobody asks, as nothing says from where the bill came
	// isClockOther: the clock of the device was not that of the server when it sent the bill.
	isClockOther bool
	isUnknown    bool // nobody can tell who used it, or nobody asked: it does not say who, or when
	isRestored   bool // the server was restored since the bill was sold, or nobody can tell
	isUnsure     bool // it fits so far, but what is wrong with the number or the clock hides whether more is to come
	isWaiting    bool // SellerUnproven until more comes: see byNow
}

// whoSold compares a bill with the unlocks of its device, before it is recorded and after LockDevice. It takes no lock of org, as a PIN is slow to check and
// no bill waits for one. So an event can come at any moment here: it counts as if it came before the bill, or as one that did not come yet.
func whoSold(ctx context.Context, tx *db.Tx, b Bill, with SoldWith, row saledb.AddSentParams, isClockOther bool) (proof, error) {
	at, isMoment := moment(time.RFC3339, b.SoldAt)
	if b.Seller == nil || !isMoment || at.After(time.Now().Add(fastClock)) { // each has a reason of its own
		return proof{isUnknown: true}, nil
	}
	unproven, use := proof{why: SellerUnproven, isUnknown: true}, org.Use{Device: tx.Actor().Device, Staff: *b.Seller, Series: row.Series, At: at, Slack: fastClock}
	if row.Seq != nil {
		use.Seq = *row.Seq
	}
	is, err := org.WhoUsed(ctx, tx, use)
	if err != nil || is.Proof == org.Proven && is.IsSure {
		return proof{}, err
	}
	isGood := !isClockOther && row.Seq != nil && row.Series != nil
	if isGood {
		if isGood, err = saledb.New(tx).IsNumberGood(ctx, saledb.IsNumberGoodParams{Shop: tx.Actor().Shop, Device: use.Device, Series: *row.Series, Seq: use.Seq, Event: row.Event}); err != nil {
			return proof{}, err
		}
	}
	if !isGood && is.Proof == org.Proven {
		return proof{isUnsure: true}, nil // people look at the bill for what is wrong with its number or clock
	}
	if before, err := with.before(ctx, tx); err != nil || !isGood || before != nil {
		return unproven, err
	}
	return byNow(ctx, tx, use, is)
}

// byNow is what all that came until now says of a use with a good number and clock, of which is may not be sure. It says something else once more came.
func byNow(ctx context.Context, r db.Reader, use org.Use, is org.UsedBy) (proof, error) {
	for range 3 {
		if is.Proof == org.NotProven {
			break
		}
		if lacks, err := lacksNumbers(ctx, r, is, use); err != nil {
			return proof{}, err
		} else if lacks {
			break
		}
		again, err := org.WhoUsed(ctx, r, use) // all that was counted is in this answer
		if err != nil {
			return proof{}, err
		}
		if reflect.DeepEqual(is, again) {
			why := map[org.Proof]string{org.ProofOther: SellerNotUnlocked, org.ProofWrong: SellerPINWrong, org.ProofPaused: SellerInPause}[is.Proof]
			return proof{why: why, users: is.Others}, nil
		}
		is = again
	}
	return proof{why: SellerUnproven, isUnknown: true, isWaiting: true}, nil
}

// lacksNumbers is whether something did not come that the device numbered before use, and after what is tells of.
func lacksNumbers(ctx context.Context, r db.Reader, is org.UsedBy, use org.Use) (bool, error) {
	after := is.After
	if !is.Since.IsZero() {
		sold, err := saledb.New(r).NumberSoldBefore(ctx, saledb.NumberSoldBeforeParams{Shop: r.Actor().Shop, Device: use.Device, Series: *use.Series, Seq: use.Seq, At: pgtype.Timestamptz{Time: is.Since, Valid: true}})
		if err != nil {
			return false, err
		}
		after = max(after, sold)
	}
	return lacksBetween(ctx, r, use.Device, *use.Series, after, use.Seq)
}

// lacksBetween is whether nothing came of a number that a device gave after one and before another of a series, or only what nobody could read.
func lacksBetween(ctx context.Context, r db.Reader, device int64, series string, after, until int64) (bool, error) {
	if until-after <= 1 {
		return false, nil
	}
	others, err := org.EventsBetween(ctx, r, device, series, after, until)
	if err != nil {
		return false, err
	}
	return saledb.New(r).LacksNumbers(ctx, saledb.LacksNumbersParams{Shop: r.Actor().Shop, Device: device, Series: series, After: after, Until: until, Others: slices.Concat([]int64{}, others)})
}

// parties are who is part of a bill, with who used the device, and whether that is all of them.
func (by proof) parties(others []int64, content []byte) (all []int64, isAll bool) {
	all, isAll = partiesBut(others, content)
	for _, one := range by.users {
		if !slices.Contains(all, one) {
			all = append(all, one)
		}
	}
	return all, isAll && by.why != SellerUnproven
}
