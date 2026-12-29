package stock

import (
	"cmp"
	"context"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Kept is some of a lot that is or was kept apart from what can be sold.
type Kept struct {
	Lot     int64
	Status  Status // Quarantined or ToDestroy
	Qty     int32
	Product int64 // these three from NameKept
	LotNo   *string
	Expires *string
}

// Apart is some of a line of goods that has to be kept apart when it comes in.
type Apart struct {
	Line   int
	Status Status
	Qty    int32
}

// NameKept fills in what tells the lots apart, as it is now.
func NameKept(ctx context.Context, r db.Reader, all []Kept) ([]Kept, error) {
	lots, names := []int64{}, map[int64]stockdb.NamesOfLotsRow{}
	for _, k := range all {
		lots = append(lots, k.Lot)
	}
	rows, err := stockdb.New(r).NamesOfLots(ctx, stockdb.NamesOfLotsParams{Shop: r.Actor().Shop, Lots: lots})
	for _, row := range rows {
		names[row.ID] = row
	}
	for i, k := range all {
		all[i].Product, all[i].LotNo, all[i].Expires = names[k.Lot].ProductID, names[k.Lot].LotNo, known(names[k.Lot].Expires)
	}
	return all, err
}

// StaysApart says what of goods, which come in place of the voided lines refs, has to be kept apart: as much as was when those were voided, and
// still, which had no place before. rest has no place now either.
func StaysApart(ctx context.Context, r db.Reader, refs []string, still []Kept, goods []Receipt) (apart []Apart, rest []Kept, err error) {
	rows, err := stockdb.New(r).MovedBefore(ctx, stockdb.MovedBeforeParams{Shop: r.Actor().Shop, Refs: refs})
	if err != nil {
		return nil, nil, err
	}
	before, held := []Kept{}, slices.Clone(still)
	for _, m := range rows {
		if Type(m.Type) == received {
			before = append(before, Kept{Lot: m.LotID})
		} else if Type(m.Type) == Void && Status(m.Status) != Sellable {
			held = append(held, Kept{Lot: m.LotID, Status: Status(m.Status), Qty: -m.QtyDelta})
		}
	}
	if len(held) == 0 {
		return nil, nil, nil
	}
	if before, err = NameKept(ctx, r, before); err != nil {
		return nil, nil, err
	}
	if held, err = NameKept(ctx, r, held); err != nil {
		return nil, nil, err
	}
	apart, rest = place(held, before, goods)
	return apart, rest, nil
}

// isOf says whether goods are surely of the same lot: only a number that somebody knows says so.
func (k Kept) isOf(r Receipt) bool {
	return k.Product == r.Product && k.LotNo != nil && r.LotNo != nil && *k.LotNo == *r.LotNo && (k.Expires == nil) == (r.Expires == nil) && (k.Expires == nil || *k.Expires == *r.Expires)
}

// place finds the lines for what was kept apart. First those of the same lot. When nobody can tell which it is, each line that may be it keeps as much as
// one lot had: rather too many wait for a pharmacist than that one is sold. before is every lot that there was.
func place(held, before []Kept, goods []Receipt) (apart []Apart, rest []Kept) {
	free, lacks := make([]int32, len(goods)), map[int64]int32{}
	for i, g := range goods {
		free[i] = g.Qty
	}
	keep := func(i int, status Status, qty int32) int32 {
		if qty = min(qty, free[i]); qty <= 0 {
			return 0
		}
		free[i] -= qty
		lacks[goods[i].Product] -= qty
		if at := slices.IndexFunc(apart, func(a Apart) bool { return a.Line == i && a.Status == status }); at >= 0 {
			apart[at].Qty += qty
		} else {
			apart = append(apart, Apart{i, status, qty})
		}
		return qty
	}
	held = slices.SortedFunc(slices.Values(held), func(a, b Kept) int {
		return cmp.Or(cmp.Compare(a.Product, b.Product), cmp.Compare(a.Status, b.Status), cmp.Compare(a.Lot, b.Lot))
	})
	for _, k := range held {
		lacks[k.Product] += k.Qty
	}
	for h := range held {
		for i, g := range goods {
			if held[h].isOf(g) {
				held[h].Qty -= keep(i, held[h].Status, held[h].Qty)
			}
		}
	}
	for from, to := 0, 0; from < len(held); from = to {
		product, status, most, left := held[from].Product, held[from].Status, int32(0), int32(0)
		for ; to < len(held) && held[to].Product == product && held[to].Status == status; to++ {
			most, left = max(most, held[to].Qty), left+held[to].Qty
		}
		for i, g := range goods {
			if g.Product == product && !slices.ContainsFunc(before, func(b Kept) bool { return b.isOf(g) }) {
				left -= keep(i, status, most)
			}
		}
		for i, g := range goods { // it is one of these, whatever they say
			if g.Product == product {
				left -= keep(i, status, left)
			}
		}
	}
	for _, k := range slices.Backward(held) {
		if k.Qty = min(k.Qty, lacks[k.Product]); k.Qty > 0 {
			lacks[k.Product] -= k.Qty
			rest = append(rest, k)
		}
	}
	return apart, rest
}

// KeepApart moves some of what just came in, before anybody can sell it. lots are those of the lines.
func (s *Service) KeepApart(ctx context.Context, tx *db.Tx, goods []Receipt, lots []Received, apart []Apart, reason string) error {
	moves := []Movement{}
	for _, a := range apart {
		moves = append(moves, Movement{Ref: goods[a.Line].Ref, Type: wayOf(Sellable, a.Status), Lot: lots[a.Line].Lot, From: Sellable, To: a.Status, Qty: a.Qty, Reason: reason})
	}
	return s.Move(ctx, tx, moves)
}
