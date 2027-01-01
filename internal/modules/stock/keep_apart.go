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
	Product int64 // these four from NameKept
	LotNo   *string
	Made    *string
	Expires *string
	said    string // as Receipt.Said, for a whole line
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
		name := names[k.Lot]
		all[i].Product, all[i].LotNo, all[i].Made, all[i].Expires = name.ProductID, name.LotNo, known(name.Made), known(name.Expires)
	}
	return all, err
}

// StaysApart says what of goods, which come in place of the voided lines was, has to be kept apart: as much as was when those were voided, and
// still, which had no place before. rest has no place now either.
func StaysApart(ctx context.Context, r db.Reader, was []Receipt, still []Kept, goods []Receipt) (apart []Apart, rest []Kept, err error) {
	all, err := placeAll(ctx, r, []Correction{{was, still, goods}})
	if err != nil {
		return nil, nil, err
	}
	return all[0].apart, all[0].rest, nil
}

// Correction is what StaysApart gets for one receipt.
type Correction struct {
	Was   []Receipt // only Ref and Said: the lots tell the rest
	Still []Kept
	Goods []Receipt
}

// placing is where what was kept apart went. from: the lots that each piece may be.
type placing struct {
	apart []Apart
	from  map[piece]Source
	rest  []Kept

	renumbered map[int]int64 // as renumbered says: the lot, by the line
}

func placeAll(ctx context.Context, r db.Reader, corrections []Correction) ([]placing, error) {
	refs, at, said := []string{}, map[string]int{}, map[string]string{}
	before, held := make([][]Kept, len(corrections)), make([][]Kept, len(corrections))
	for i, c := range corrections {
		held[i] = slices.Clone(c.Still)
		for _, l := range c.Was {
			refs, at[l.Ref], said[l.Ref] = append(refs, l.Ref), i, l.Said
		}
	}
	rows, err := stockdb.New(r).MovedBefore(ctx, stockdb.MovedBeforeParams{Shop: r.Actor().Shop, Refs: refs})
	if err != nil {
		return nil, err
	}
	for _, m := range rows {
		i := at[m.Ref]
		if Type(m.Type) == received {
			before[i] = append(before[i], Kept{Lot: m.LotID, Qty: m.QtyDelta, said: said[m.Ref]})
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

// isTwin says whether two whole lines say the same of everything.
func (k Kept) isTwin(o Kept) bool {
	return k.isSame(o) && text(k.Made) == text(o.Made) && k.Qty == o.Qty && k.said == o.said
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
	out := placing{from: map[piece]Source{}, renumbered: map[int]int64{}}
	now, products := []Kept{}, []int64{}
	for i, g := range goods {
		now = append(now, Kept{Lot: int64(i), Qty: g.Qty, Product: g.Product, LotNo: g.LotNo, Made: g.Made, Expires: g.Expires, said: g.Said})
	}
	for _, k := range held {
		products = append(products, k.Product)
	}
	slices.Sort(products)
	for _, product := range slices.Compact(products) {
		of := func(all []Kept) []Kept {
			return slices.DeleteFunc(slices.Clone(all), func(k Kept) bool { return k.Product != product })
		}
		if line, lot, is := renumbered(of(before), of(now)); is {
			out.renumbered[int(line)] = lot
		}
		some, none := placeOne(of(held), of(before), of(now), out.from)
		out.apart, out.rest = append(out.apart, some...), append(out.rest, none...)
	}
	return out
}

// renumbered is the line and the lot when all lines of a product stayed as they were but one, and somebody changed only the number or the days of that.
func renumbered(before, now []Kept) (line, lot int64, is bool) {
	was, left := slices.Clone(before), []Kept{}
	for _, n := range now {
		if at := slices.IndexFunc(was, n.isTwin); at >= 0 {
			was = slices.Delete(was, at, at+1)
		} else {
			left = append(left, n)
		}
	}
	if len(was) != 1 || len(left) != 1 || was[0].Qty != left[0].Qty || was[0].said != left[0].said {
		return 0, 0, false
	}
	return left[0].Lot, was[0].Lot, true
}

// placeOne does it for one product. The Lot of now is the number of a line.
//  1. What is known: the same line when nobody changed the lines of the product, or those of that number and last day, and otherwise the only one
//     with a number and last day that only one had.
//  2. The rest goes to the lines that may be it: all of that number and last day, and those of mayBeAnother. What finds no room there is rest.
//  3. Nobody can tell which line it is, so each of those keeps as much as all of the rest: better too many wait for a pharmacist than one is sold.
//
// from gets the lots that a piece may be, of 1 for sure.
func placeOne(held, before, now []Kept, from map[piece]Source) (apart []Apart, rest []Kept) {
	own := ownLines(before, now)
	isUnchanged := slices.EqualFunc(before, now, Kept.isTwin)
	// From here not in the order in which somebody typed them, as what is left says nothing. What waits to be destroyed comes first.
	for _, all := range [][]Kept{held, now} {
		slices.SortStableFunc(all, func(a, b Kept) int {
			return cmp.Or(cmp.Compare(b.Status, a.Status), cmp.Compare(b.Qty, a.Qty), cmp.Compare(text(a.LotNo), text(b.LotNo)), cmp.Compare(text(a.Expires), text(b.Expires)))
		})
	}
	open, free := []int{}, []int32{}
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
	mayBe := func(line int64, k Kept, isSure bool) {
		at := piece{int(line), k.Status}
		s, isNext := from[at]
		if !slices.Contains(s.Lots, k.Lot) {
			s.Lots = append(s.Lots, k.Lot)
		}
		from[at] = Source{s.Lots, isSure && (s.IsSure || !isNext)}
	}
	lines, want, got := make([][]int, len(held)), map[Apart]int32{}, map[Apart]int32{}
	for h := range held {
		k, its := &held[h], []int{}
		if line, is := own[k.Lot]; is {
			was := before[slices.IndexFunc(before, func(b Kept) bool { return b.Lot == k.Lot })]
			for _, b := range before { // nobody would see it if two lines that say the same had changed places
				if at, is := own[b.Lot]; is && b.isTwin(was) {
					mayBe(at, *k, true)
				}
			}
			k.Qty -= keep(slices.IndexFunc(now, func(n Kept) bool { return n.Lot == line }), k.Status, k.Qty)
		} else if !isUnchanged && k.LotNo != nil {
			for i := range now {
				if k.isSame(now[i]) {
					its = append(its, i)
				}
			}
			if len(its) == 1 && len(slices.DeleteFunc(slices.Clone(before), func(b Kept) bool { return !b.isSame(*k) })) < 2 {
				mayBe(now[its[0]].Lot, *k, true)
				k.Qty -= keep(its[0], k.Status, k.Qty)
				its = nil
			}
		}
		if k.Qty > 0 {
			its = append(its, open...)
			slices.Sort(its)
			lines[h] = slices.Compact(its)
		}
		for _, i := range lines[h] {
			want[Apart{Line: i, Status: k.Status}] += k.Qty
		}
	}
	isLone := func(all []Kept) bool {
		return len(slices.DeleteFunc(slices.Clone(all), func(k Kept) bool { return k.LotNo != nil })) == 1
	}
	isOnly := isLone(before) && isLone(now)
	for h := range held {
		k := &held[h]
		for _, i := range lines[h] {
			mayBe(now[i].Lot, *k, isOnly && k.LotNo == nil && k.isSame(now[i]))
			n := keep(i, k.Status, k.Qty)
			k.Qty -= n
			got[Apart{Line: i, Status: k.Status}] += n
		}
	}
	for _, status := range []Status{ToDestroy, Quarantined} {
		for i := range now {
			at := Apart{Line: i, Status: status}
			keep(i, status, want[at]-got[at])
		}
	}
	return apart, slices.DeleteFunc(held, func(k Kept) bool { return k.Qty == 0 })
}

// ownLines gives each lot the line that it still is: nobody changed anything of the lines, or of those with its number and last day, nor their order.
func ownLines(before, now []Kept) map[int64]int64 {
	own := map[int64]int64{}
	pair := func(before, now []Kept) {
		if slices.EqualFunc(before, now, Kept.isTwin) {
			for i, b := range before {
				own[b.Lot] = now[i].Lot
			}
		}
	}
	pair(before, now)
	for _, k := range before {
		if _, is := own[k.Lot]; !is && k.LotNo != nil {
			others := func(o Kept) bool { return !o.isSame(k) }
			pair(slices.DeleteFunc(slices.Clone(before), others), slices.DeleteFunc(slices.Clone(now), others))
		}
	}
	return own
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
