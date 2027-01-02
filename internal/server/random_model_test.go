package server_test

import (
	"cmp"
	"fmt"
	"slices"
	"time"
)

// What TestRandomSales expects (test/scenarios/random.md). It says the rules of docs/design/02 once more, and may never call the program or its queries:
// when the two differ, one of them is wrong. Goods are in the base unit and money in satang. Every lot has a number of its own.

const sellable, held, toDestroy, unknown = 0, 1, 2, -1

// Goods that nobody ever received. While they are merged, one of them counts as so many of some other goods.
const fromTill, main, ofMain = 3, 0, 10

var bangkok = time.FixedZone("", 7*60*60)

func dayOf(at time.Time) string { return at.In(bangkok).Format(time.DateOnly) }

// isOver says it of today: the last days here are some days ago or long after it, whenever this runs.
func isOver(day string) bool { return day != "" && day < "2090" }

func only[T any](of []T, is func(T) bool) []T {
	return slices.DeleteFunc(slices.Clone(of), func(x T) bool { return !is(x) })
}

type branch struct {
	lots     []*lot
	receipts []*receipt // without those that were voided
	bills    []*bill    // that came, in the order in which they did
	step     int        // to which cash is rounded down
	isMerged bool
}

type lot struct {
	id, goods, came int
	cost            int // of one, or unknown
	no, expires, on string
	has             [3]int // sellable, held and toDestroy
	fills           []*fill
}

type receipt struct {
	id   int
	no   string
	lots []*lot
}

type bill struct {
	event, no             string
	id, device            int
	at                    time.Time
	lines                 []*line
	total, paid, refunded int // paid: total, less what was rounded off
	cash                  int // of paid
}

type line struct {
	bill            *bill
	goods, qty, net int
	each            int    // so many of qty are one of what the till sold
	box             string // the last day on it, as the seller typed it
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
	factor    int // so many of the lot are one of qty
}

// wait is what was sold and had no lot then: open + filled + back + ended is always qty.
type wait struct {
	id, qty, open, back int
	line                *line
	named               *lot   // by who sold it
	wasHeld             bool   // some of named was kept apart
	not                 []*lot // somebody said that it was none of these
	ends                []*end
}

// end is what no lot will come for, less what people took back of that or customers brought.
type end struct{ id, left int }

type fill struct {
	wait        *wait
	lot         *lot
	qty, undone int // undone: 1 when somebody did
	factor      int // as of part
}

func (l *line) of(x *lot) *part {
	for _, p := range l.lots {
		if p.lot == x {
			return p
		}
	}
	l.lots = append(l.lots, &part{line: l, lot: x, factor: 1})
	return l.lots[len(l.lots)-1]
}

func (w *wait) ended() (n int) {
	for _, e := range w.ends {
		n += e.left
	}
	return n
}

func (l *line) cameBack() int {
	n := l.qty
	for _, p := range (&bill{lines: []*line{l}}).rest() {
		n -= p.qty
	}
	return n
}

// cost is what the line cost the shop. What came back before it had a lot cost nothing.
func (l *line) cost() string {
	known, satang := 0, 0
	for _, w := range l.waits {
		known += w.back
	}
	for _, p := range l.lots {
		if p.lot.cost != unknown {
			known, satang = known+p.qty, satang+p.qty*p.factor*p.lot.cost
		}
	}
	if known != l.qty {
		return "?"
	}
	return fmt.Sprint(satang)
}

// inOrder is the lots of the goods as they are sold and as they fill: what expires first, a day that nobody knows last, and then what came first.
func inOrder(lots []*lot, goods int) []*lot {
	its := only(lots, func(x *lot) bool { return x.goods == goods })
	slices.SortStableFunc(its, func(a, b *lot) int { return cmp.Compare(cmp.Or(a.expires, "9"), cmp.Or(b.expires, "9")) })
	return its
}

// lotsOf is the goods whose lots what was sold can be of now, and how many of those are one of it.
func (b *branch) lotsOf(l *line) (goods, factor int) {
	if l.goods == fromTill && b.isMerged {
		return main, ofMain
	}
	return l.goods, 1
}

// sell takes the goods of a bill that came: first for the lines whose lots the seller named, and nothing that is kept apart. What was over by then only when they named it.
func (b *branch) sell(s *bill) {
	b.bills = append(b.bills, s)
	take := func(l *line, named *lot, qty int) {
		for _, x := range inOrder(b.lots, l.goods) {
			if some := min(qty, x.has[sellable]); some > 0 && (x == named || named == nil && (x.expires == "" || x.expires >= dayOf(s.at))) {
				p := l.of(x)
				x.has[sellable], qty, p.qty, p.direct = x.has[sellable]-some, qty-some, p.qty+some, p.direct+some
			}
		}
		if qty > 0 {
			l.waits = append(l.waits, &wait{line: l, named: named, wasHeld: named != nil && named.has[held]+named.has[toDestroy] > 0, qty: qty, open: qty})
		}
	}
	for _, l := range s.lines {
		l.goods, l.each = b.lotsOf(l) // and it stays so when they are split
		l.qty *= l.each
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
	}{{"undone_by_hand", slices.Contains(w.not, x)}, {"named_other_lot", w.named != nil && w.named != x}, {"named_lot_was_held", w.named == x && w.wasHeld},
		{"box_day_differs", w.line.box != "" && x.expires != "" && w.line.box != x.expires}, {"lot_day_unknown", w.line.box != "" && x.expires == ""},
		{"expired_before_sale", x.expires != "" && x.expires < dayOf(w.line.bill.at)}, {"received_after_sale", x.on > dayOf(w.line.bill.at)}} {
		if why.is {
			all = append(all, why.said)
		}
	}
	return all
}

func (w *wait) fill(x *lot, qty, factor int) {
	x.has[sellable], w.open = x.has[sellable]-qty*factor, w.open-qty
	p := w.line.of(x)
	p.qty, p.factor = p.qty+qty, factor
	x.fills = append(x.fills, &fill{wait: w, lot: x, qty: qty, factor: factor})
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

// undoesTo is where it goes: nobody may sell what is over, and when all that is left of the lot is kept apart so is this.
func (f *fill) undoesTo() int {
	if isOver(f.lot.expires) || f.lot.has[sellable] == 0 && f.lot.has != [3]int{} {
		return held
	}
	return sellable
}

func (f *fill) undo(to int) {
	n := f.canUndo()
	f.lot.has[to], f.qty, f.wait.open, f.undone = f.lot.has[to]+n*f.factor, f.qty-n, f.wait.open+n, 1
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
		goods, factor := b.lotsOf(w.line)
		for _, x := range inOrder(r.lots, goods) {
			if some := min(w.open, x.has[sellable]/factor); some > 0 && len(w.unfit(x)) == 0 {
				w.fill(x, some, factor)
				filled++
			}
		}
	}
	return filled
}

// void takes out all that a receipt brought in, also what filled backorders. When some of it is gone nothing happens.
func (b *branch) void(r *receipt) bool {
	for _, x := range r.lots {
		left := x.has[sellable] + x.has[held] + x.has[toDestroy]
		for _, f := range x.fills {
			left += f.canUndo() * f.factor
		}
		if left < x.came {
			return false
		}
	}
	for _, x := range r.lots {
		for _, f := range x.fills {
			f.undo(sellable)
		}
		x.has = [3]int{}
	}
	b.receipts = only(b.receipts, func(o *receipt) bool { return o != r })
	return true
}

// rest is all of a bill that can still come back.
func (s *bill) rest() (all []part) {
	for _, l := range s.lines {
		lacks := 0
		for _, w := range l.waits {
			lacks += w.open + w.ended()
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
		sum = s.paid
	}
	return max(0, min(sum, s.paid)-s.refunded)
}

// isOver: nobody may sell it again. What had no lot is as old as the first day that the seller said of the line.
func (p part) isOver() bool {
	if p.lot != nil {
		return isOver(p.lot.expires)
	}
	return isOver(p.line.box) || slices.ContainsFunc(p.line.waits, func(w *wait) bool { return w.named != nil && isOver(w.named.expires) })
}

// comeBack takes it back. What has no lot waits no longer: first what still did, and then what ended.
func (p part) comeBack(to int) {
	if p.lot == nil {
		take := func(w *wait, from *int) {
			some := min(p.qty, *from)
			*from, w.back, p.qty = *from-some, w.back+some, p.qty-some
		}
		ends, of := []*end{}, map[*end]*wait{}
		for _, w := range p.line.waits {
			take(w, &w.open)
			for _, e := range w.ends {
				ends, of[e] = append(ends, e), w
			}
		}
		slices.SortFunc(ends, func(a, b *end) int { return a.id - b.id })
		for _, e := range ends {
			take(of[e], &e.left)
		}
		return
	}
	its := p.line.of(p.lot)
	its.back += p.qty
	p.lot.has[to] += p.qty * its.factor
}

// comeBackOffline is for what a till took back on its own and nobody checked, so it is kept apart. What is more than was left goes nowhere.
func (l *line) comeBackOffline(qty int) {
	for _, p := range slices.SortedFunc(slices.Values(l.lots), func(a, b *part) int { return a.lot.id - b.lot.id }) {
		some := min(qty, p.qty-p.back)
		part{line: l, lot: p.lot, qty: some}.comeBack(held)
		qty -= some
	}
	part{line: l, qty: qty}.comeBack(held)
}

// shift is the cash of a till from one opening to the next.
type shift struct {
	began         time.Time
	float, closed int // or unknown: nobody said
	in, out       int
}

// String is what the program has to say of it. Nobody knows what has to be there when nobody knows what was in it at first.
func (s *shift) String() string {
	expected, off := "?", "?"
	if s.float != unknown {
		if expected = fmt.Sprint(s.float + s.in - s.out); s.closed != unknown {
			off = fmt.Sprint(s.closed - s.float - s.in + s.out)
		}
	}
	return fmt.Sprintf("%s: in %d, out %d, expected %s, off by %s", s.began.In(bangkok).Format(time.DateTime), s.in, s.out, expected, off)
}
