package sale

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strconv"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	mostBody    = 256 << 10 // bytes of a bill, without what comes next to it
	mostSent    = 2 * mostBody
	mostParts   = 1000      // lines, lots, payments and new products together
	longestText = 1000      // letters
	mostKept    = 100       // things of one device that wait for people, apart from its bills. A device cannot fill the disk with them
	mostSeq     = 1<<53 - 1 // what a browser can count
)

// errNotKept: sent again it is refused again, until somebody has looked at what waits.
var errNotKept = problem.New(problem.Conflict, "bill_not_kept", "เซิร์ฟเวอร์รับบิลนี้ไว้ไม่ได้ บิลยังอยู่ในเครื่องนี้เท่านั้น อย่าล้างข้อมูลของเครื่อง และแจ้งผู้ดูแลร้าน")

// Sent is SentBill in openapi.yaml. It has no cost, no lot and nothing of a bill: the device may be locked. Checks leaves
// out BelowCost, which would say something about costs, and what told leaves out.
type Sent struct {
	Result string `json:"result"`
	Bill   *int64 `json:"billId"`
	Checks int    `json:"checks"`
}

// Send takes one bill of the device of who. Without an error the server has all that came. event and seq are as the device
// wrote them, and so is series, or empty when it did not say one. Of who only the shop and the device count: nobody has to stand there, and who sold is in the bill.
// clock: when the device sends it, by its own clock. Empty: it does not say.
func (s *Service) Send(ctx context.Context, who db.Actor, event, series, seq string, with SoldWith, clock string, body []byte) (Sent, error) {
	if len(body) > mostSent {
		return Sent{}, errNotKept
	}
	all := body
	body, paper := takePrescription(all) // before anything else looks at it
	if len(body) > mostBody {
		return Sent{}, errNotKept
	}
	who = db.Actor{Shop: who.Shop, Device: who.Device, Job: "send-bill"}
	var row saledb.AddSentParams
	if n, err := strconv.ParseInt(seq, 10, 64); err == nil && n >= 1 && n <= mostSeq {
		row.Seq = &n
	}
	if series != "" {
		said := []rune(*text(&series))
		row.Series = new(string(said[:min(len(said), longestSeries)]))
	}
	at, isMoment := moment(time.RFC3339, clock)
	isClockOther := clock != "" && (!isMoment || time.Since(at).Abs() > fastClock)
	body, reasons := takeReasons(body)
	body = tidy(body)
	b, why := understand(body)
	if row.Event.Scan(event) != nil {
		row.Event, why = pgtype.UUID{}, EventWrong
	}
	if paper != nil && !json.Valid(all) { // what is left may look like a whole bill
		why = Cut
	}
	if why == "" || why == UnknownFields {
		out, err := s.add(ctx, who, b, with, row, isClockOther, why, body, reasons, paper)
		_, isBusy := errors.AsType[*db.Unavailable](err)
		if err == nil || isBusy || errors.Is(err, errNotKept) || ctx.Err() != nil {
			return out, err
		}
		log.Error(ctx, "a bill could not be recorded", log.Err(err)) // the next one of the device has to get through
		why = Failed
	}
	row.Why, row.Body = &why, body
	return Sent{Result: "kept", Checks: 1}, s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := saledb.New(tx).LockDevice(ctx, saledb.LockDeviceParams{Shop: who.Shop, Device: who.Device}); err != nil {
			return err
		}
		before, err := with.before(ctx, tx)
		if err != nil {
			return err
		}
		others, err := strangers(ctx, tx, before, body)
		if err != nil {
			return err
		}
		if err := keepReasons(ctx, tx, row.Event, reasons, b.Approvals, others, false); err != nil {
			return err
		}
		if err := keepPrescription(ctx, tx, row.Event, paper, b.Seller, others, false); err != nil {
			return err
		}
		return keep(ctx, tx, row, others)
	})
}

// add records a bill that could be read.
func (s *Service) add(ctx context.Context, who db.Actor, b Bill, with SoldWith, row saledb.AddSentParams, isClockOther bool, why string, body []byte, reasons []reason, paper *prescription) (out Sent, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = log.Caught(r)
		}
	}()
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		q := saledb.New(tx)
		if err := q.LockDevice(ctx, saledb.LockDeviceParams{Shop: who.Shop, Device: who.Device}); err != nil {
			return err
		}
		if len(b.NewProducts) > 0 {
			if err := audit.Do(ctx, tx, productsAdded, ""); err != nil {
				return err
			}
		}
		by, err := whoSold(ctx, tx, b, with, row, isClockOther)
		if err != nil {
			return err
		}
		by.duty, by.isClockOther = onDuty(b, with, row, isClockOther), isClockOther
		if by.paper, err = canKeep(ctx, tx, row.Event, paper); err != nil {
			return err
		}
		did, err := s.record(ctx, tx, row.Event.Bytes, b, with, by)
		if err != nil {
			return err
		}
		before, err := q.SentBefore(ctx, saledb.SentBeforeParams{Shop: who.Shop, Device: who.Device, Sale: did.ID, Series: row.Series, Seq: row.Seq})
		if err != nil {
			return err
		}
		out = Sent{"same", &did.ID, did.told()}
		switch hasOther := !did.isNew && !isSame(before.First, body, why); {
		case did.IsOther || hasOther:
			if out.Result, out.Checks = "other", 1; hasOther { // sale.sale_other has only what a Bill can hold
				if row.Why, row.Body = new(OtherFields), body; did.IsOther {
					row.Why = new(OtherContent)
				}
			}
		case did.isNew:
			isReplaced, err := q.IsSeriesReplaced(ctx, saledb.IsSeriesReplacedParams{Shop: who.Shop, Device: who.Device, Series: row.Series})
			if err != nil {
				return err
			}
			more := saledb.AddChecksParams{Sale: did.ID}
			look := func(is bool, reason string) {
				if is {
					more.Lines, more.Whys = append(more.Lines, 0), append(more.Whys, reason)
				}
			}
			look(row.Seq == nil, SeqWrong)
			look(before.IsSeqUsed, SeqUsed)
			look(row.Series == nil, SeriesMissing)
			look(row.Series != nil && !before.SeriesGiven.Valid, SeriesUnknown)
			look(row.Series != nil && !isOfSeries(b.No, *row.Series), SeriesOther)
			look(isReplaced, SeriesReplaced)
			look(why != "", UnknownFields)
			look(isClockOther, ClockOther)
			if at := before.SoldAt.Time; !slices.Contains(did.Checks, Check{0, SoldAtWrong}) {
				look(before.SoldBefore.Valid && at.Before(before.SoldBefore.Time.Add(-fastClock)) || before.SoldAfter.Valid && at.After(before.SoldAfter.Time.Add(fastClock)), SoldBackwards)
				look(before.SoldInOther.Valid && at.Before(before.SoldInOther.Time.Add(-fastClock)), SoldBeforeOther)
				look(before.SeriesGiven.Valid && at.Before(before.SeriesGiven.Time.Add(-fastClock)), SoldBeforeSeries)
				look(at.Before(before.CreatedAt.Time.Add(-longestHeld)), SoldLongAgo)
			}
			out.Result, out.Checks = "recorded", out.Checks+len(more.Whys)
			look(by.why != "" && !slices.Contains(did.others, *b.Seller), by.why) // else SellerNotHere says it. Not counted for the device
			if len(more.Whys) > 0 {
				if err := q.AddChecks(ctx, more); err != nil {
					return err
				}
			}
			if why != "" {
				row.Why, row.Body = &why, body
			}
		}
		if err := keepReasons(ctx, tx, row.Event, reasons, b.Approvals, did.others, did.isNew); err != nil {
			return err
		}
		if err := keepPrescription(ctx, tx, row.Event, paper, b.Seller, did.others, did.isNew); err != nil {
			return err
		}
		return keep(ctx, tx, row, did.others)
	})
	return out, err
}

// isSame compares what a Bill has no field for. first is all of what came first, or nil when a Bill could hold it.
func isSame(first, body []byte, why string) bool {
	return first == nil && why == "" || first != nil && reflect.DeepEqual(tree(first), tree(body))
}

// keep writes that something came, and refuses what would be too much. The caller holds the lock of the device.
func keep(ctx context.Context, tx *db.Tx, row saledb.AddSentParams, others []int64) error {
	row.Parties, row.HasAllParties = partiesBut(others, row.Body)
	row.HasAllParties = row.HasAllParties && (row.Why == nil || *row.Why != Cut) // somebody else may be in what was cut off
	return addKept(ctx, tx, row)
}

func addKept(ctx context.Context, tx *db.Tx, row saledb.AddSentParams) error {
	q := saledb.New(tx)
	row.Shop, row.Device = tx.Actor().Shop, tx.Actor().Device
	if err := q.AddSent(ctx, row); err != nil {
		return err
	}
	if n, err := q.CountKept(ctx, saledb.CountKeptParams{Shop: tx.Actor().Shop, Device: tx.Actor().Device}); err != nil {
		return err
	} else if n > mostKept {
		return errNotKept
	}
	return nil
}

// understand reads a bill. why is UnknownFields when it says more than a Bill can hold, and else why it is none.
func understand(body []byte) (b Bill, why string) {
	var count struct { // first, because a Bill of very many lines takes much memory
		Lines                 []struct{ Picked []struct{} }
		Payments, NewProducts []struct{}
	}
	_ = json.Unmarshal(body, &count)                                                    // what is wrong with it is wrong for a Bill too
	parts, isShort := len(count.Lines)+len(count.Payments)+len(count.NewProducts), true // tidy counted the approvals
	for _, l := range count.Lines {
		parts += len(l.Picked)
	}
	if parts > mostParts {
		return b, TooMuch
	}
	if !utf8.Valid(body) || json.Unmarshal(body, &b) != nil {
		return b, Unreadable
	}
	again, _ := json.Marshal(b) // of numbers and texts, which cannot fail
	read := tree(again).(map[string]any)
	for _, name := range []string{"payments", "rounding"} { // not there when they are null
		if _, isThere := read[name]; !isThere {
			read[name] = nil
		}
	}
	said := tree(body)
	if fields, isObject := said.(map[string]any); isObject { // tidy wrote them, and one may be long
		delete(fields, "approvals")
		delete(read, "approvals")
	}
	isAll, hasMore := compare(said, read, &isShort)
	switch {
	case !isAll:
		return b, Unreadable
	case !isShort:
		return b, TooMuch
	case hasMore:
		return b, UnknownFields
	}
	return b, ""
}

// tree is all that a text of JSON says. What is given here could be read before.
func tree(text []byte) (all any) {
	d := json.NewDecoder(bytes.NewReader(text))
	d.UseNumber()
	_ = d.Decode(&all)
	return all
}

// compare looks at what a device said and what a Bill holds of it. isAll: every value came, so none is 0 or empty only
// because it was left out. hasMore: it said something that a Bill has no field for.
func compare(said, read any, isShort *bool) (isAll, hasMore bool) {
	isAll = true
	and := func(said, read any) {
		all, more := compare(said, read, isShort)
		isAll, hasMore = isAll && all, hasMore || more
	}
	switch read := read.(type) {
	case map[string]any:
		fields, _ := said.(map[string]any) // null is an object without any
		for name, value := range read {
			and(fields[name], value)
		}
		for name := range fields {
			_, isKnown := read[name]
			hasMore = hasMore || !isKnown
		}
	case []any:
		list, _ := said.([]any)
		if len(list) != len(read) {
			return false, false
		}
		for i := range read {
			and(list[i], read[i])
		}
	case string:
		*isShort = *isShort && utf8.RuneCountInString(read) <= longestText
		return said == read, false
	default: // a number, true, false or null
		return said == read, false
	}
	return isAll, hasMore
}
