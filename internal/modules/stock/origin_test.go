package stock

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// went is a move of what is kept apart; "" is outside the shop. All of these are written the oldest first.
func went(id int64, from, to Status, qty int32) stockapi.LotMove {
	m := stockapi.LotMove{Id: id, Qty: qty, Document: fmt.Sprintf("stock.lot_move:%d", id)}
	if from != "" {
		m.From = new(string(from))
	}
	if to != "" {
		m.To = new(string(to))
	}
	return m
}

func ofReceipt(m stockapi.LotMove, line int) stockapi.LotMove {
	m.Document = fmt.Sprintf("purchase.goods_receipt_line:%d", line)
	return m
}

func knowing(sources map[Place]Source, moves map[int64][]stockapi.LotMove) *history {
	return &history{sources: sources, moves: moves, known: map[Place]*stockapi.LotMoveOrigin{}}
}

func TestOriginOfOneLot(t *testing.T) {
	voided := ofReceipt(went(90, Quarantined, "", 1), 1)
	many := []stockapi.LotMove{}
	for i := range int64(movesOnPage + 1) {
		many = append(many, went(i+1, Sellable, Quarantined, 1))
	}
	for _, one := range []struct {
		name  string
		part  Status
		moves []stockapi.LotMove
		want  string
	}{
		{"held once", Quarantined, []stockapi.LotMove{went(1, Sellable, Quarantined, 2), voided}, "[1] sure"},
		{"nobody knows", Quarantined, []stockapi.LotMove{voided}, "none"},
		{"held twice", Quarantined, []stockapi.LotMove{went(1, Sellable, Quarantined, 2), went(2, "", Quarantined, 1), voided}, "[2 1] unsure"},
		{"all released, and held again", Quarantined, []stockapi.LotMove{went(1, Sellable, Quarantined, 2), went(2, Quarantined, Sellable, 2), went(3, Sellable, Quarantined, 1), voided}, "[3] sure"},
		{"some released, and held again", Quarantined, []stockapi.LotMove{went(1, Sellable, Quarantined, 2), went(2, Quarantined, Sellable, 1), went(3, Sellable, Quarantined, 1), voided}, "[3 1] unsure"},
		{"the other part", ToDestroy, []stockapi.LotMove{went(1, Sellable, Quarantined, 2), went(2, Sellable, ToDestroy, 1), voided}, "[2] sure"},
		{"from one part to the other", ToDestroy, []stockapi.LotMove{went(1, Sellable, Quarantined, 2), went(2, Quarantined, ToDestroy, 2), voided}, "[2 1] sure"},
		{"after it was voided", Quarantined, []stockapi.LotMove{went(1, Sellable, Quarantined, 2), voided, went(91, "", Quarantined, 1)}, "[1] sure"},
		{"too many to read", Quarantined, many, "[51 50 49 48 47 46 45 44 43 42 41 40 39 38 37 36 35 34 33 32] unsure and more"},
	} {
		slices.Reverse(one.moves)
		at := Place{5, one.part}
		equal(t, "BUY-05/S50 BUY-05/S51 "+one.name, causesOf(knowing(map[Place]Source{at: {[]int64{1}, true}}, map[int64][]stockapi.LotMove{1: one.moves}).origin(at)), one.want)
	}
}

func TestOriginLeavesOutReturnsFirst(t *testing.T) {
	its := []stockapi.LotMove{}
	for id := int64(mostCauses + 5); id > 1; id-- {
		its = append(its, stockapi.LotMove{Id: id, To: new(string(Quarantined)), Qty: 1, Document: fmt.Sprint("sale.sale_return_line:", id)})
	}
	its = append(its, went(1, Sellable, Quarantined, 1))
	got := knowing(map[Place]Source{{5, Quarantined}: {[]int64{1}, true}}, map[int64][]stockapi.LotMove{1: its}).origin(Place{5, Quarantined})
	equal(t, "BUY-04/S118 the recall is still there", fmt.Sprint(got.Causes[0].Id, len(got.Causes), got.HasMore), "1 20 true")
}

func causesOf(o *stockapi.LotMoveOrigin) string {
	if o == nil {
		return "none"
	}
	ids := []int64{}
	for _, m := range o.Causes {
		ids = append(ids, m.Id)
	}
	return fmt.Sprint(ids, map[bool]string{true: " sure", false: " unsure"}[o.IsSure], map[bool]string{true: " and more"}[o.HasMore])
}

func TestOriginThroughTwoCorrections(t *testing.T) {
	at, before := Place{9, Quarantined}, Place{5, Quarantined}
	hold := map[int64][]stockapi.LotMove{1: {went(1, Sellable, Quarantined, 2)}, 2: {ofReceipt(went(3, "", Quarantined, 2), 5)}, 3: {went(4, Sellable, Quarantined, 2)}}
	for _, one := range []struct {
		name    string
		sources map[Place]Source
		want    string
	}{
		{"both sure", map[Place]Source{at: {[]int64{2}, true}, before: {[]int64{1}, true}}, "[1] sure"},
		{"the first was not", map[Place]Source{at: {[]int64{2}, true}, before: {[]int64{1}, false}}, "[1] unsure"},
		{"the last was not", map[Place]Source{at: {[]int64{2}, false}, before: {[]int64{1}, true}}, "[1] unsure"},
		{"two lots in one", map[Place]Source{at: {[]int64{2, 3}, true}, before: {[]int64{1}, true}}, "[4 1] unsure"},
		{"one hold in two ways", map[Place]Source{at: {[]int64{1, 2}, true}, before: {[]int64{1}, true}}, "[1] sure"},
		{"nobody knows of the first", map[Place]Source{at: {[]int64{2}, true}}, "none"},
		{"nobody knows of one of two", map[Place]Source{at: {[]int64{2, 3}, true}}, "[4] unsure and more"},
	} {
		equal(t, "BUY-05/S50 BUY-05/S51 "+one.name, causesOf(knowing(one.sources, hold).origin(at)), one.want)
	}
}

// Ten lines that may each be any of the ten before, ten times: 10,000,000,000 ways back to one move.
func TestOriginIsWorkedOutOnce(t *testing.T) {
	h := knowing(map[Place]Source{}, map[int64][]stockapi.LotMove{1: {went(1, Sellable, Quarantined, 1)}})
	lots := []int64{1}
	for times := range 10 {
		next := []int64{}
		for i := range 10 {
			id := int64(100 + times*10 + i)
			h.sources[Place{id, Quarantined}], h.moves[id] = Source{lots, false}, []stockapi.LotMove{ofReceipt(went(id, "", Quarantined, 1), int(id))}
			next = append(next, id)
		}
		lots = next
	}
	for _, line := range lots {
		equal(t, "BUY-05/S51 ten corrections", causesOf(h.origin(Place{line, Quarantined})), "[1] unsure")
	}
	equal(t, "BUY-05/S51 each place once", strconv.Itoa(h.worked), "100")
	h = knowing(h.sources, h.moves)
	h.worked = mostPlaces - 5
	equal(t, "BUY-05/S51 it stops, and does not say that it is sure", causesOf(h.origin(Place{lots[0], Quarantined})), "none")
	equal(t, "BUY-05/S51 it stops there", strconv.Itoa(h.worked), strconv.Itoa(mostPlaces))
}

// A made-up module that always knows of one more receipt before.
func TestOriginStopsAsking(t *testing.T) {
	s, pool := holding(t, in(1, 1, 10, nil))
	run(t, pool, "insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, 1, 'quarantined', 1, 'quarantine_in', 'purchase.goods_receipt_line:9', 'x')")
	asked := 0
	s = s.Tracing(func(_ context.Context, _ db.Reader, lines []int64) (map[Place]Source, error) {
		asked++
		return map[Place]Source{{lines[0], Quarantined}: {[]int64{1}, true}, {int64(1000 + asked), Quarantined}: {}}, nil
	})
	_ = s.heldPage(t, owner, nil)
	equal(t, "BUY-05/S51 how often it asks", strconv.Itoa(asked), strconv.Itoa(mostTimes))
}
