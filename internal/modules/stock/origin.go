package stock

import (
	"cmp"
	"context"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Source is what goods may have been that KeepApart moved: some of these lots, of the receipts before.
type Source struct {
	Lots   []int64
	IsSure bool // false: or something else, as nobody could tell the line
}

// Place is one part of the lot that a line of a receipt brought in.
type Place struct {
	Line int64 // the number in its Ref
	Part Status
}

// Sources gives that for these lines of receipts. A line that is not there kept nothing apart.
type Sources func(ctx context.Context, r db.Reader, lines []int64) (map[Place]Source, error)

// SourcesOf is StaysApart for goods that are here already, and says what each part came from.
func SourcesOf(ctx context.Context, r db.Reader, corrections []Correction) (map[Place]Source, error) {
	placings, err := placeAll(ctx, r, corrections)
	all := map[Place]Source{}
	for i, p := range placings {
		for at, source := range p.from {
			all[Place{receiptLine(corrections[i].Goods[at.line].Ref), at.status}] = source
		}
	}
	return all, err
}

// Nobody corrects a receipt so often. Past any of these it says that there may be other causes, or that nobody knows, and never takes longer.
const (
	mostCauses = 20   // that are told of one move
	mostTimes  = 20   // corrections, one after the other
	mostPlaces = 5000 // that are worked out for one answer
)

// receiptLine is the number of the line of a receipt that a movement came with. 0: another document.
func receiptLine(ref string) int64 {
	line, _ := strconv.ParseInt(strings.TrimPrefix(ref, "purchase.goods_receipt_line:"), 10, 64)
	return line
}

// placeOf is where a move of KeepApart put its goods. Line 0: it is another move.
func placeOf(m stockapi.LotMove) (at Place) {
	if m.From == nil && m.To != nil {
		at = Place{receiptLine(m.Document), Status(*m.To)}
	}
	return at
}

// explain fills in the origin of each move that KeepApart made, also when the receipt before was corrected too, and so on.
func (s *Service) explain(ctx context.Context, r db.Reader, moves map[int64][]stockapi.LotMove) error {
	if s.sources == nil {
		return nil
	}
	h := history{sources: map[Place]Source{}, moves: map[int64][]stockapi.LotMove{}, known: map[Place]*stockapi.LotMoveOrigin{}}
	for next, times := moves, 0; times < mostTimes && len(h.sources) < mostPlaces; times++ {
		lines, lots := []int64{}, []int64{}
		for _, its := range next {
			for _, m := range its {
				if at := placeOf(m); at.Line > 0 {
					lines = append(lines, at.Line)
				}
			}
		}
		if len(lines) == 0 {
			break
		}
		found, err := s.sources(ctx, r, lines)
		if err != nil {
			return err
		}
		maps.Copy(h.sources, found)
		for _, source := range found {
			lots = append(lots, source.Lots...)
		}
		slices.Sort(lots) // one may be the source of two parts, and each comes once
		if next, err = s.movesOf(ctx, r, slices.Compact(lots), nil, movesOnPage+1); err != nil {
			return err
		}
		maps.Copy(h.moves, next)
	}
	for _, its := range moves {
		for i, m := range its {
			if at := placeOf(m); at.Line > 0 {
				its[i].Origin = h.origin(at)
			}
		}
	}
	return nil
}

// history is what is known of the lots of before.
type history struct {
	sources map[Place]Source
	moves   map[int64][]stockapi.LotMove // the newest first
	known   map[Place]*stockapi.LotMoveOrigin
	worked  int // how many of those it worked out
}

// origin is every move that may have put there what came to this place. Nil: nobody knows of one. Many lines may come from the same place, and it is
// worked out once.
func (h *history) origin(at Place) *stockapi.LotMoveOrigin {
	out, is := h.known[at]
	if !is && h.worked < mostPlaces {
		h.worked++
		out = h.find(at) // a receipt only comes in place of an older one, so this does not ask for the same again
		h.known[at] = out
	}
	return out
}

func (h *history) find(at Place) *stockapi.LotMoveOrigin {
	source := h.sources[at]
	out := stockapi.LotMoveOrigin{IsSure: source.IsSure}
	for _, lot := range source.Lots {
		its, isAll := stayed(h.moves[lot], at.Part)
		out.HasMore = out.HasMore || !isAll
		for _, m := range its {
			before := placeOf(m)
			if before.Line == 0 {
				out.Causes = append(out.Causes, m)
			} else if o := h.origin(before); o != nil {
				out.Causes, out.IsSure, out.HasMore = append(out.Causes, o.Causes...), out.IsSure && o.IsSure, out.HasMore || o.HasMore
			} else {
				out.HasMore = true // something that nobody knows of
			}
		}
	}
	slices.SortFunc(out.Causes, func(a, b stockapi.LotMove) int { return cmp.Compare(b.Id, a.Id) })
	out.Causes = slices.CompactFunc(out.Causes, func(a, b stockapi.LotMove) bool { return a.Id == b.Id })
	came := 0
	for _, m := range out.Causes {
		if m.From == nil || *m.From == string(Sellable) {
			came++
		}
	}
	if len(out.Causes) == 0 {
		return nil
	} else if len(out.Causes) > mostCauses {
		out.Causes, out.HasMore = out.Causes[:mostCauses], true
	}
	out.IsSure = out.IsSure && came == 1 && !out.HasMore
	return &out
}

// stayed is what may have put into a part what was there when the receipt was voided. Whatever came before the part was empty is gone.
func stayed(moves []stockapi.LotMove, part Status) (its []stockapi.LotMove, isAll bool) {
	is := func(of *string, status Status) bool { return of != nil && *of == string(status) }
	other := Quarantined
	if part == Quarantined {
		other = ToDestroy
	}
	// What came over from the other part may be what was put there first.
	isBoth := slices.ContainsFunc(moves, func(m stockapi.LotMove) bool { return is(m.From, other) && is(m.To, part) })
	isIn := func(of *string) bool { return is(of, part) || isBoth && is(of, other) }
	isAll = len(moves) <= movesOnPage
	left := int32(0)
	for _, m := range slices.Backward(moves) {
		if m.To == nil && receiptLine(m.Document) > 0 { // voided
			break
		}
		if isIn(m.To) {
			its = append(its, m)
			if !isIn(m.From) {
				left += m.Qty
			}
		} else if isIn(m.From) {
			if left -= m.Qty; left == 0 && isAll {
				its = nil
			}
		}
	}
	return its, isAll
}
