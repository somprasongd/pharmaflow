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
			before = append(before, Kept{Lot: m.LotID, Qty: m.QtyDelta})
		} else if Type(m.Type) == Void && Status(m.Status) != Sellable {
			held = append(held, Kept{Lot: m.LotID, Status: Status(m.Status), Qty: -m.QtyDelta})
		}
	}
	if len(held) == 0 {
		return nil, nil, nil
	}
	all, err := NameKept(ctx, r, append(before, held...))
	if err != nil {
		return nil, nil, err
	}
	apart, rest = place(all[len(before):], all[:len(before)], goods)
	return apart, rest, nil
}

// isSame says whether both say the same of the lot, also when neither knows its number.
func (k Kept) isSame(o Kept) bool {
	return text(k.LotNo) == text(o.LotNo) && text(k.Expires) == text(o.Expires)
}

func text(of *string) string {
	if of == nil {
		return ""
	}
	return *of
}

// place finds the lines for what was kept apart, held. before is every lot that there was, with all that came in.
func place(held, before []Kept, goods []Receipt) (apart []Apart, rest []Kept) {
	now, products := []Kept{}, []int64{}
	for i, g := range goods {
		now = append(now, Kept{Lot: int64(i), Qty: g.Qty, Product: g.Product, LotNo: g.LotNo, Expires: g.Expires})
	}
	for _, k := range held {
		products = append(products, k.Product)
	}
	slices.Sort(products)
	for _, product := range slices.Compact(products) {
		// Not in the order in which somebody typed them, as that says nothing. What waits to be destroyed comes first.
		of := func(all []Kept) []Kept {
			all = slices.DeleteFunc(slices.Clone(all), func(k Kept) bool { return k.Product != product })
			slices.SortStableFunc(all, func(a, b Kept) int {
				return cmp.Or(cmp.Compare(b.Status, a.Status), cmp.Compare(b.Qty, a.Qty), cmp.Compare(text(a.LotNo), text(b.LotNo)), cmp.Compare(text(a.Expires), text(b.Expires)))
			})
			return all
		}
		some, none := placeOne(of(held), of(before), of(now))
		apart, rest = append(apart, some...), append(rest, none...)
	}
	return apart, rest
}

// placeOne does it for one product. The Lot of now is the number of a line.
//  1. What is known: the same line when nobody changed the lines of the product, and otherwise one with the same number and last day.
//  2. The rest goes to the lines that may be it. What finds no room there is rest.
//  3. Nobody can tell which line it is, so each of those keeps as much as all of the rest: better too many wait for a pharmacist than one is sold.
func placeOne(held, before, now []Kept) (apart []Apart, rest []Kept) {
	isUnchanged := slices.EqualFunc(before, now, func(a, b Kept) bool { return a.isSame(b) && a.Qty == b.Qty })
	open, free, lost, got := []int{}, []int32{}, map[Status]int32{}, map[Apart]int32{}
	for i, line := range now {
		free = append(free, line.Qty)
		if !isUnchanged && line.mayBeAnother(before, now) {
			open = append(open, i)
		}
	}
	keep := func(i int, status Status, qty int32) int32 {
		if qty = min(qty, free[i]); qty <= 0 {
			return 0
		}
		free[i] -= qty
		line := int(now[i].Lot)
		if at := slices.IndexFunc(apart, func(a Apart) bool { return a.Line == line && a.Status == status }); at >= 0 {
			apart[at].Qty += qty
		} else {
			apart = append(apart, Apart{line, status, qty})
		}
		return qty
	}
	for h := range held {
		k := &held[h]
		for i := range now {
			if isUnchanged && before[i].Lot == k.Lot || !isUnchanged && k.LotNo != nil && k.isSame(now[i]) {
				k.Qty -= keep(i, k.Status, k.Qty)
			}
		}
		lost[k.Status] += k.Qty
	}
	for h := range held {
		k := &held[h]
		for _, i := range open {
			n := keep(i, k.Status, k.Qty)
			k.Qty -= n
			got[Apart{Line: i, Status: k.Status}] += n
		}
	}
	for _, status := range []Status{ToDestroy, Quarantined} {
		for _, i := range open {
			keep(i, status, lost[status]-got[Apart{Line: i, Status: status}])
		}
	}
	return apart, slices.DeleteFunc(held, func(k Kept) bool { return k.Qty == 0 })
}

// mayBeAnother says whether a line may be another lot than it says: nobody knows its number, or there is more of that lot than there was, in
// quantity or in lines, as when the number of one lot was corrected to that of another.
func (k Kept) mayBeAnother(before, now []Kept) bool {
	more, lines := int32(0), 0
	for _, n := range now {
		if n.isSame(k) {
			more, lines = more+n.Qty, lines+1
		}
	}
	for _, b := range before {
		if b.isSame(k) {
			more, lines = more-b.Qty, lines-1
		}
	}
	return k.LotNo == nil || more > 0 || lines > 0
}

// KeepApart moves some of what just came in, before anybody can sell it. lots are those of the lines.
func (s *Service) KeepApart(ctx context.Context, tx *db.Tx, goods []Receipt, lots []Received, apart []Apart, reason string) error {
	moves := []Movement{}
	for _, a := range apart {
		moves = append(moves, Movement{Ref: goods[a.Line].Ref, Type: wayOf(Sellable, a.Status), Lot: lots[a.Line].Lot, From: Sellable, To: a.Status, Qty: a.Qty, Reason: reason})
	}
	return s.Move(ctx, tx, moves)
}
