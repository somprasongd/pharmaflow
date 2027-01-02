package server_test

import (
	"cmp"
	"slices"
	"time"
)

// What TestRandomSales expects (test/scenarios/random.md). It says the rules of docs/design/02 once more, and may never call the program or its queries:
// when the two differ, one of them is wrong. Goods are in the base unit and money in satang. Every lot has a number of its own, and none is out of date.

const sellable, held = 0, 1

func dayOf(at time.Time) string { return at.In(time.FixedZone("", 7*60*60)).Format(time.DateOnly) }

func only[T any](of []T, is func(T) bool) []T {
	return slices.DeleteFunc(slices.Clone(of), func(x T) bool { return !is(x) })
}

type branch struct {
	lots     []*lot
	receipts []*receipt // without those that were voided
	bills    []*bill    // that came, in the order in which they did
}

type lot struct {
	id, goods, came int
	no, expires, on string
	has             [2]int // sellable and held
	fills           []*fill
}

type receipt struct {
	id   int
	no   string
	lots []*lot
}

type bill struct {
	event, no       string
	id, device      int
	at              time.Time
	lines           []*line
	total, refunded int // total is also what was paid
}

type line struct {
	bill            *bill
	goods, qty, net int
	picked          []part
	lots            []*part // that it has now, and what came back of each
	waits           []*wait
}

// part is some of a lot, or without one of what had none.
type part struct {
	line      *line
	lot       *lot
	qty, back int
	direct    int // of qty, taken when the bill came
}

// wait is what was sold and had no lot then: open + filled + back is always qty.
type wait struct {
	id, qty, open, back int
	line                *line
	named               *lot   // by who sold it
	wasHeld             bool   // some of named was kept apart
	not                 []*lot // somebody said that it was none of these
}

type fill struct {
	wait        *wait
	lot         *lot
	qty, undone int // undone: 1 when somebody did
}

func (l *line) of(x *lot) *part {
	for _, p := range l.lots {
		if p.lot == x {
			return p
		}
	}
	l.lots = append(l.lots, &part{line: l, lot: x})
	return l.lots[len(l.lots)-1]
}

func (l *line) cameBack() int {
	n := l.qty
	for _, p := range (&bill{lines: []*line{l}}).rest() {
		n -= p.qty
	}
	return n
}

// inOrder is the lots of the goods as they are sold and as they fill: what expires first, a day that nobody knows last, and then what came first.
func inOrder(lots []*lot, goods int) []*lot {
	its := only(lots, func(x *lot) bool { return x.goods == goods })
	slices.SortStableFunc(its, func(a, b *lot) int { return cmp.Compare(cmp.Or(a.expires, "9"), cmp.Or(b.expires, "9")) })
	return its
}

// sell takes the goods of a bill that came: first for the lines whose lots the seller named, and nothing that is kept apart.
func (b *branch) sell(s *bill) {
	b.bills = append(b.bills, s)
	take := func(l *line, named *lot, qty int) {
		for _, x := range inOrder(b.lots, l.goods) {
			if some := min(qty, x.has[sellable]); some > 0 && (named == nil || x == named) {
				p := l.of(x)
				x.has[sellable], qty, p.qty, p.direct = x.has[sellable]-some, qty-some, p.qty+some, p.direct+some
			}
		}
		if qty > 0 {
			l.waits = append(l.waits, &wait{line: l, named: named, wasHeld: named != nil && named.has[held] > 0, qty: qty, open: qty})
		}
	}
	for _, l := range s.lines {
		for _, p := range l.picked {
			take(l, p.lot, p.qty)
		}
	}
	for _, l := range s.lines {
		if len(l.picked) == 0 {
			take(l, nil, l.qty)
		}
	}
}

func (b *branch) waits() (all []*wait) {
	for _, s := range b.bills {
		for _, l := range s.lines {
			all = append(all, l.waits...)
		}
	}
	return all
}

// unfit is why a lot may not be what was sold. Without any it fills by itself.
func (w *wait) unfit(x *lot) []string {
	all := []string{}
	for _, why := range []struct {
		said string
		is   bool
	}{{"received_after_sale", x.on > dayOf(w.line.bill.at)}, {"named_other_lot", w.named != nil && w.named != x}, {"named_lot_was_held", w.named == x && w.wasHeld}, {"undone_by_hand", slices.Contains(w.not, x)}} {
		if why.is {
			all = append(all, why.said)
		}
	}
	return all
}

func (w *wait) fill(x *lot, qty int) {
	x.has[sellable], w.open = x.has[sellable]-qty, w.open-qty
	w.line.of(x).qty += qty
	x.fills = append(x.fills, &fill{wait: w, lot: x, qty: qty})
}

// canUndo is what of it no customer brought back. What the line took of the lot with the bill came back first, then what was undone before, and then what filled its first backorder.
func (f *fill) canUndo() (n int) {
	its := only(f.lot.fills, func(o *fill) bool { return o.wait.line == f.wait.line })
	slices.SortStableFunc(its, func(a, b *fill) int { return cmp.Or(b.undone-a.undone, a.wait.id-b.wait.id) })
	p := f.wait.line.of(f.lot)
	back := max(0, p.back-p.direct)
	for _, o := range its[:slices.Index(its, f)+1] {
		n = max(0, o.qty-back)
		back = max(0, back-o.qty)
	}
	return n
}

func (f *fill) undo(to int) {
	n := f.canUndo()
	f.lot.has[to], f.qty, f.wait.open, f.undone = f.lot.has[to]+n, f.qty-n, f.wait.open+n, 1
	f.wait.line.of(f.lot).qty -= n
}

// receive brings in the lots of a receipt, which fill what waits: what was sold first before the rest.
func (b *branch) receive(r *receipt) (filled int) {
	b.lots, b.receipts = append(b.lots, r.lots...), append(b.receipts, r)
	for _, x := range r.lots {
		x.has[sellable] = x.came
	}
	all := b.waits()
	slices.SortFunc(all, func(a, b *wait) int { return cmp.Or(a.line.bill.at.Compare(b.line.bill.at), a.id-b.id) })
	for _, w := range all {
		for _, x := range inOrder(r.lots, w.line.goods) {
			if some := min(w.open, x.has[sellable]); some > 0 && len(w.unfit(x)) == 0 {
				w.fill(x, some)
				filled++
			}
		}
	}
	return filled
}

// void takes out all that a receipt brought in, also what filled backorders. When some of it is gone nothing happens.
func (b *branch) void(r *receipt) bool {
	for _, x := range r.lots {
		left := x.has[sellable] + x.has[held]
		for _, f := range x.fills {
			left += f.canUndo()
		}
		if left < x.came {
			return false
		}
	}
	for _, x := range r.lots {
		for _, f := range x.fills {
			f.undo(sellable)
		}
		x.has = [2]int{}
	}
	b.receipts = only(b.receipts, func(o *receipt) bool { return o != r })
	return true
}

// rest is all of a bill that can still come back.
func (s *bill) rest() (all []part) {
	for _, l := range s.lines {
		lacks := 0
		for _, w := range l.waits {
			lacks += w.open
		}
		for _, p := range l.lots {
			if p.qty > p.back {
				all = append(all, part{line: l, lot: p.lot, qty: p.qty - p.back})
			}
		}
		if lacks > 0 {
			all = append(all, part{line: l, qty: lacks})
		}
	}
	return all
}

// worth is what the customer gets when these come back too: by all that came back so far, and with the last of it all that is left of the money.
func (s *bill) worth(parts []part) int {
	sum, isAll := 0, true
	for _, l := range s.lines {
		back := l.cameBack()
		for _, p := range only(parts, func(p part) bool { return p.line == l }) {
			back += p.qty
		}
		sum, isAll = sum+l.net*back/l.qty, isAll && back == l.qty
	}
	if isAll {
		sum = s.total
	}
	return max(0, min(sum, s.total)-s.refunded)
}

// comeBack takes it back. What has no lot waits no longer.
func (p part) comeBack(to int) {
	if rest := p.qty; p.lot == nil {
		for _, w := range p.line.waits {
			some := min(rest, w.open)
			w.open, w.back, rest = w.open-some, w.back+some, rest-some
		}
		return
	}
	p.line.of(p.lot).back += p.qty
	p.lot.has[to] += p.qty
}
