// Package stock looks after the lots of each shop, how many of each there are, and every movement that made it so. A
// module that sells or receives calls it with its own transaction (ADR 0027). Bills and receipts belong to those
// modules, and so do the rights of who works. Counts, disposals and transfers come later.
//
// Every quantity is in the base unit of the product. What nobody knows is null, also a cost, and never 0. The database
// itself keeps the balances the sum of the movements, and never below 0.
package stock

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

type Service struct {
	db      *db.DB
	returns Returns
	sources Sources
	bills   Bills
	back    CameBack

	receipts Receipts
}

func New(d *db.DB) *Service { return &Service{db: d} }

// Returns gives what the bills know about these lines of returns, by their numbers: nothing of a bill that the caller of the request may not open.
type Returns func(ctx context.Context, r db.Reader, lines []int64) (map[int64]CustomerReturn, error)

// CustomerReturn is what somebody said when a customer brought goods back.
type CustomerReturn struct {
	Bill          int64
	BillNo        *string // nil: not known
	No, Condition string
	Reason        *string // nil: the caller may not see it, or it is unknown
	// IsReasonUnknown is nil for who may not see the reason too.
	IsReasonUnknown *bool
}

// Telling is the service that also tells of returns, which belong to a module that this one does not know.
func (s *Service) Telling(returns Returns) *Service {
	return &Service{s.db, returns, s.sources, s.bills, s.back, s.receipts}
}

// Tracing is the service that also tells why goods were kept apart before their receipt was corrected, which only the module of the receipts can follow.
func (s *Service) Tracing(sources Sources) *Service {
	return &Service{s.db, s.returns, sources, s.bills, s.back, s.receipts}
}

// Undoing is the service that can also undo what filled a backorder, for which it has to know what customers brought back.
func (s *Service) Undoing(back CameBack) *Service {
	return &Service{s.db, s.returns, s.sources, s.bills, back, s.receipts}
}

// Status is what may be done with a part of a lot.
type Status string

const (
	Sellable    Status = "sellable"
	Quarantined Status = "quarantined" // kept apart: returned and not looked at, damaged or recalled
	ToDestroy   Status = "to_destroy"
)

// Type is why something moves. The database knows more of them: those of jobs that come later.
type Type string

const (
	received      Type = "receive"
	sold          Type = "sale"
	Return        Type = "return"         // a customer brought it back
	Void          Type = "void"           // the document that moved it does not hold any more
	QuarantineIn  Type = "quarantine_in"  // to Quarantined
	QuarantineOut Type = "quarantine_out" // from Quarantined to Sellable
	SetToDestroy  Type = "to_destroy"     // to ToDestroy. The goods are still here
)

// ErrOtherContent refuses a line of a document that has moved something else already.
var ErrOtherContent = errors.New("stock: this line of a document has moved something else already")

var errQuantity = errors.New("stock: a quantity is above 0")

// ErrNoLot is also for a lot of another shop.
var ErrNoLot = problem.New(problem.NotFound, "lot_not_found", "ไม่พบล็อตนี้ในสาขานี้")

// ShortError says that there is not enough. Nothing at all was moved, and the caller may go on with its transaction, such
// as with fewer.
type ShortError struct{ Lines []Short }

// Short is how many a line of a document lacks.
type Short struct {
	Ref     string
	Missing int32
}

func (e *ShortError) Error() string {
	return fmt.Sprintf("stock: not enough for %d lines of the document", len(e.Lines))
}

// moved is one row of stock.stock_movement: how many a line of a document put into a part of a lot, or took out of it.
type moved struct {
	lot    int64
	status Status
	delta  int32
}

// line is what one line of a document has moved before.
type line struct {
	ref string
	as  Type
}

// Lock makes others who move these products in this shop wait until the transaction ends. It is for who decides something by
// what came in before, and then calls Receive.
func Lock(ctx context.Context, tx *db.Tx, products []int64) error {
	return stockdb.New(tx).LockProducts(ctx, stockdb.LockProductsParams{Shop: tx.Actor().Shop, Products: slices.Compact(slices.Sorted(slices.Values(products)))})
}

// TakenOutSince gives the lots of these products of which some is apart or given up now, or somebody put some there from then on. Others who move them wait from here, so nobody can do it after the answer.
func TakenOutSince(ctx context.Context, tx *db.Tx, products []int64, since time.Time) ([]int64, error) {
	if err := Lock(ctx, tx, products); err != nil {
		return nil, err
	}
	return stockdb.New(tx).LotsTakenOut(ctx, stockdb.LotsTakenOutParams{Shop: tx.Actor().Shop, Products: products, Since: pgtype.Timestamptz{Time: since, Valid: true}})
}

// begin makes others who move these products in this shop wait, and then reads what the same lines of documents have
// moved already. So a request that comes twice, even at the same moment, moves nothing twice.
func begin(ctx context.Context, tx *db.Tx, products []int64, refs []string) (map[line][]stockdb.MovedBeforeRow, error) {
	q, shop := stockdb.New(tx), tx.Actor().Shop
	if err := Lock(ctx, tx, products); err != nil {
		return nil, err
	}
	rows, err := q.MovedBefore(ctx, stockdb.MovedBeforeParams{Shop: shop, Refs: refs})
	before := map[line][]stockdb.MovedBeforeRow{}
	for _, row := range rows {
		before[line{row.Ref, Type(row.Type)}] = append(before[line{row.Ref, Type(row.Type)}], row)
	}
	return before, err
}

func write(ctx context.Context, tx *db.Tx, l line, reason *string, all []moved) error {
	for _, m := range all {
		if err := stockdb.New(tx).AddMovement(ctx, stockdb.AddMovementParams{Lot: m.lot, Status: string(m.status), Delta: m.delta, Type: string(l.as), Ref: l.ref, Reason: reason, By: by(tx)}); err != nil {
			return err
		}
	}
	return nil
}

// by is nil for a job of the system.
func by(tx *db.Tx) *int64 {
	if staff := tx.Actor().Staff; staff > 0 {
		return &staff
	}
	return nil
}

// each checks what the calling module must never send: no quantity, or one line of a document twice.
func each(refs []string, least int32) error {
	slices.Sort(refs)
	if n := len(refs); len(slices.Compact(refs)) != n {
		return errors.New("stock: a line of a document comes twice")
	} else if least <= 0 {
		return errQuantity
	}
	return nil
}

// HasMoved reports whether anything of a product was ever in stock, in any shop of the group. Its base unit keeps its name
// from then on: every lot is counted in it.
func HasMoved(ctx context.Context, r db.Reader, product int64) (bool, error) {
	return stockdb.New(r).HasMoved(ctx, product)
}

// HadLot reports whether any shop of the group ever had a lot of a product, also one of a document that was voided.
func HadLot(ctx context.Context, r db.Reader, product int64) (bool, error) {
	return stockdb.New(r).HadLot(ctx, product)
}
