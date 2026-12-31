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
	all, err := placeAll(ctx, r, []Correction{{refs, still, goods}})
	if err != nil {
		return nil, nil, err
	}
	return all[0].apart, all[0].rest, nil
}

// Correction is what StaysApart gets for one receipt.
type Correction struct {
	Refs  []string
	Still []Kept
	Goods []Receipt
}

// placing is where what was kept apart went. from: the lots that each piece may be.
type placing struct {
	apart []Apart
	from  map[piece]Source
	rest  []Kept
}

func placeAll(ctx context.Context, r db.Reader, corrections []Correction) ([]placing, error) {
	refs, at := []string{}, map[string]int{}
	before, held := make([][]Kept, len(corrections)), make([][]Kept, len(corrections))
	for i, c := range corrections {
		held[i], refs = slices.Clone(c.Still), append(refs, c.Refs...)
		for _, ref := range c.Refs {
			at[ref] = i
		}
	}
	rows, err := stockdb.New(r).MovedBefore(ctx, stockdb.MovedBeforeParams{Shop: r.Actor().Shop, Refs: refs})
	if err != nil {
		return nil, err
	}
	for _, m := range rows {
		i := at[m.Ref]
		if Type(m.Type) == received {
			before[i] = append(before[i], Kept{Lot: m.LotID, Qty: m.QtyDelta})
		} else if Type(m.Type) == Void && Status(m.Status) != Sellable {
			held[i] = append(held[i], Kept{Lot: m.LotID, Status: Status(m.Status), Qty: -m.QtyDelta})
		}
	}
	named := []Kept{}
	for i := range corrections {
		if len(held[i]) > 0 {
			named = slices.Concat(named, before[i], held[i])
		}
	}
	out := make([]placing, len(corrections))
	if len(named) == 0 {
		return out, nil
	}
	if named, err = NameKept(ctx, r, named); err != nil {
		return nil, err
	}
	for i, c := range corrections {
		if n, all := len(before[i]), len(before[i])+len(held[i]); len(held[i]) > 0 {
			out[i], named = placeFrom(named[n:all], named[:n], c.Goods), named[all:]
		}
	}
	return out, nil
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
	p := placeFrom(held, before, goods)
	return p.apart, p.rest
}

// piece is what of a line is kept apart in one way.
type piece struct {
	line   int
	status Status
}

// placeFrom is place, and says which lots each piece may be.
func placeFrom(held, before []Kept, goods []Receipt) placing {
	out := placing{from: map[piece]Source{}}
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
		some, none := placeOne(of(held), of(before), of(now), out.from)
		out.apart, out.rest = append(out.apart, some...), append(out.rest, none...)
	}
	return out
}

// placeOne does it for one product. The Lot of now is the number of a line.
//  1. What is known: the same line when nobody changed the lines of the product, and otherwise one with the same number and last day.
//  2. The rest goes to the lines that may be it. What finds no room there is rest.
//  3. Nobody can tell which line it is, so each of those keeps as much as all of the rest: better too many wait for a pharmacist than one is sold.
//
// from gets the lots that a piece may be, of 1 for sure. Two lots with one number may both be it, whichever is written to the line first.
func placeOne(held, before, now []Kept, from map[piece]Source) (apart []Apart, rest []Kept) {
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
	mayBe := func(i int, k Kept, isSure bool) {
		at := piece{int(now[i].Lot), k.Status}
		s, isNext := from[at]
		if !slices.Contains(s.Lots, k.Lot) {
			s.Lots = append(s.Lots, k.Lot)
		}
		from[at] = Source{s.Lots, isSure && (s.IsSure || !isNext)}
	}
	for h := range held {
		k := &held[h]
		for i := range now {
			if isUnchanged && before[i].Lot == k.Lot || !isUnchanged && k.LotNo != nil && k.isSame(now[i]) {
				mayBe(i, *k, true)
				k.Qty -= keep(i, k.Status, k.Qty)
			}
		}
		lost[k.Status] += k.Qty
	}
	for h := range held {
		k := &held[h]
		isLost := k.Qty > 0
		for _, i := range open {
			if isLost {
				mayBe(i, *k, false)
			}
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
