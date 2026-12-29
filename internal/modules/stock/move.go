package stock

import (
	"cmp"
	"context"
	"fmt"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Movement moves a part of a lot that the caller names. Lines of one document with the same Ref and Type belong together
// and come in the same call.
type Movement struct {
	Ref      string // such as sale.sale_return_line:17. It must be the same when it is sent again
	Type     Type
	Lot      int64
	From, To Status // empty: not in the shop
	Qty      int32
	Reason   string // cleaned with org.Detail
}

// fits says whether goods can go that way for that reason. Only Take and FillBackorder sell.
func (m Movement) fits() bool {
	switch m.Type {
	case Return:
		return m.From == "" && (m.To == Sellable || m.To == Quarantined)
	case Void:
		return (m.From == "") != (m.To == "")
	case QuarantineIn, QuarantineOut, SetToDestroy:
		return wayOf(m.From, m.To) == m.Type
	}
	return false
}

// wayOf is the type of a movement between two parts of a lot. Empty: nothing goes that way. What waits to be destroyed was given up, so it
// goes back only to be looked at.
func wayOf(from, to Status) Type {
	switch {
	case to == Quarantined && (from == Sellable || from == ToDestroy):
		return QuarantineIn
	case to == Sellable && from == Quarantined:
		return QuarantineOut
	case to == ToDestroy && (from == Sellable || from == Quarantined):
		return SetToDestroy
	}
	return ""
}

// parts are the rows of a movement: what it takes comes first.
func (m Movement) parts() (parts []moved) {
	if m.From != "" {
		parts = append(parts, moved{m.Lot, m.From, -m.Qty})
	}
	if m.To != "" {
		parts = append(parts, moved{m.Lot, m.To, m.Qty})
	}
	return parts
}

// Move does all of the movements, or nothing with a *ShortError when a lot has less than they take. Whether somebody may
// do it, and that not more comes back than was sold, is for the caller to check.
func (s *Service) Move(ctx context.Context, tx *db.Tx, movements []Movement) error {
	refs, lots := []string{}, []int64{}
	asked := map[line][]moved{}
	for _, m := range movements {
		if m.Qty <= 0 {
			return errQuantity
		} else if !m.fits() {
			return fmt.Errorf("stock: %s cannot move from %s to %s", m.Type, m.From, m.To)
		}
		l := line{m.Ref, m.Type}
		refs, lots, asked[l] = append(refs, m.Ref), append(lots, m.Lot), append(asked[l], m.parts()...)
	}
	slices.Sort(lots)
	lots = slices.Compact(lots)
	q, shop := stockdb.New(tx), tx.Actor().Shop
	found, err := q.ProductsOfLots(ctx, stockdb.ProductsOfLotsParams{Shop: shop, Lots: lots})
	if err != nil {
		return err
	} else if len(found) != len(lots) {
		return ErrNoLot
	}
	products := []int64{}
	for _, one := range found {
		products = append(products, one.ProductID)
	}
	before, err := begin(ctx, tx, products, refs)
	if err != nil {
		return err
	}
	for l, want := range asked {
		was := []moved{}
		for _, m := range before[l] {
			was = append(was, moved{m.LotID, Status(m.Status), m.QtyDelta})
		}
		if len(was) > 0 && !slices.Equal(sorted(was), sorted(want)) {
			return ErrOtherContent
		}
	}
	if err := q.LockLots(ctx, stockdb.LockLotsParams{Shop: shop, Lots: lots}); err != nil {
		return err
	}
	rows, err := q.Balances(ctx, stockdb.BalancesParams{Shop: shop, Lots: lots})
	if err != nil {
		return err
	}
	type part struct {
		lot    int64
		status Status
	}
	left := map[part]int32{}
	for _, row := range rows {
		left[part{row.LotID, Status(row.Status)}] = row.Qty
	}
	short := &ShortError{}
	fresh := slices.DeleteFunc(slices.Clone(movements), func(m Movement) bool { return before[line{m.Ref, m.Type}] != nil })
	for _, m := range fresh {
		if there := left[part{m.Lot, m.From}]; m.From != "" && there < m.Qty {
			short.Lines = append(short.Lines, Short{m.Ref, m.Qty - there})
			continue
		}
		for _, p := range m.parts() {
			left[part{p.lot, p.status}] += p.delta
		}
	}
	if len(short.Lines) > 0 {
		return short
	}
	for _, m := range fresh {
		var reason *string // the database says which types need one
		if m.Reason != "" {
			reason = &m.Reason
		}
		if err := write(ctx, tx, line{m.Ref, m.Type}, reason, m.parts()); err != nil {
			return err
		}
	}
	return nil
}

func sorted(all []moved) []moved {
	return slices.SortedFunc(slices.Values(all), func(a, b moved) int {
		return cmp.Or(cmp.Compare(a.lot, b.lot), cmp.Compare(a.status, b.status), cmp.Compare(a.delta, b.delta))
	})
}
