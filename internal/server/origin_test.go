package server

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/api"
)

// receipts has a shop with receipts to correct, and what of them is kept apart.
type receipts struct {
	*client
	owner *pgxpool.Pool
	keys  int
}

// ask is one request of who, with a key of its own.
func (r *receipts) ask(t *testing.T, who *client, method, path string, body, out any) {
	t.Helper()
	text, _ := json.Marshal(body)
	r.keys++
	status, got := r.send(t, at(1, who.who.Staff, fmt.Sprintf("00000000-0000-4000-9000-%012d", r.keys)), method, "/api"+path, string(text))
	if status >= 300 || out != nil && json.Unmarshal([]byte(got), out) != nil {
		t.Fatalf("%s %s: %d %s", method, path, status, got)
	}
}

func (r *receipts) exec(t *testing.T, sql string) {
	t.Helper()
	if _, err := r.owner.Exec(t.Context(), sql); err != nil {
		t.Fatal(err)
	}
}

// lot is the one that a line of the receipt, from 1, brought in.
func (r *receipts) lot(t *testing.T, receipt int64, line int) (id int64) {
	t.Helper()
	if err := r.owner.QueryRow(t.Context(), `select m.lot_id from stock.stock_movement m join purchase.goods_receipt_line l on m.ref = 'purchase.goods_receipt_line:' || l.id
		where m.type = 'receive' and l.receipt_id = $1 order by l.position offset $2 limit 1`, receipt, line-1).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

type typedLines []map[string]any

// typed is a line of tablets. "": nobody knows the number.
func typed(no string, qty int, made any) map[string]any {
	l := map[string]any{"productId": 1, "unitId": 1, "unitName": "เม็ด", "unitFactor": 1, "baseUnit": "เม็ด", "qty": qty, "freeQty": 0, "unitPrice": nil, "lineTotal": qty * 1000, "lineDiscount": 0, "lotNo": nil, "madeOn": made, "expiresOn": nil}
	if no != "" {
		l["lotNo"] = no
	}
	return l
}

// comes is a receipt of these lines.
func (r *receipts) comes(t *testing.T, lines ...map[string]any) int64 {
	t.Helper()
	var made struct{ ID int64 }
	r.ask(t, r.as(boss), "POST", "/goods-receipts", map[string]any{"details": map[string]any{"supplierId": 1, "billNo": fmt.Sprint("MADE-UP ", r.keys), "receivedOn": "2026-01-31", "dueOn": nil, "taxMode": "none", "vatRate": nil,
		"billDiscount": 0, "billTotal": nil, "lines": lines}}, &made)
	r.ask(t, r.as(boss), "POST", fmt.Sprintf("/goods-receipts/%d/confirm", made.ID), map[string]any{"version": 1, "sameBills": []int{}}, nil)
	return made.ID
}

// again corrects a receipt, with other lines when change is there, and confirms what comes in its place.
func (r *receipts) again(t *testing.T, id int64, isThrownFirst bool, change func(typedLines) typedLines) int64 {
	t.Helper()
	correct := func() int64 {
		var out struct{ Draft struct{ ID int64 } }
		r.ask(t, r.as(boss), "POST", fmt.Sprintf("/goods-receipts/%d/correct", id), map[string]any{"staffId": boss, "reason": "สมมติ แก้ใบ"}, &out)
		return out.Draft.ID
	}
	draft, version := correct(), 1
	if isThrownFirst {
		r.ask(t, r.as(boss), "POST", fmt.Sprintf("/goods-receipts/%d/discard", draft), map[string]any{"version": 1}, nil)
		draft = correct()
	}
	path := fmt.Sprintf("/goods-receipts/%d", draft)
	if change != nil {
		var now struct{ Details map[string]any }
		r.ask(t, r.as(boss), "GET", path, nil, &now)
		all := typedLines{}
		for _, l := range now.Details["lines"].([]any) {
			all = append(all, l.(map[string]any))
		}
		now.Details["lines"] = change(all)
		r.ask(t, r.as(boss), "POST", path+"/change", map[string]any{"version": 1, "details": now.Details}, nil)
		version = 2
	}
	r.ask(t, r.as(boss), "POST", path+"/confirm", map[string]any{"version": version, "sameBills": []int{}}, nil)
	return draft
}

func (r *receipts) move(t *testing.T, lot int64, from, to string, qty int, reason string) {
	t.Helper()
	r.ask(t, r.as(boss), "POST", fmt.Sprintf("/lots/%d/move", lot), map[string]any{"staffId": boss, "from": from, "to": to, "qty": qty, "reason": reason}, nil)
}

// comesBack is one of the lot that was sold and came back in this condition.
func (r *receipts) comesBack(t *testing.T, lot int64, condition string) {
	t.Helper()
	r.exec(t, fmt.Sprintf(`with s as (insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id) values (1, 1, gen_random_uuid(), 1, '{}', 'BILL-%[1]d', 1) returning id),
			l as (insert into sale.sale_line (shop_id, sale_id, position, printed_name, unit_name, factor, qty) select 1, id, 1, 'สมมติ', 'สมมติ', 1, 1 from s returning id)
			insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) select 1, %[1]d, 'sellable', -1, 'sale', 'sale.sale_line:' || id from l;
		select set_config('pf.staff_id', '1', true), set_config('pf.shop_id', '1', true), set_config('pf.action', 'bill.returned', true);
		with b as (insert into sale.sale_return (shop_id, legal_entity_id, sale_id, n, return_no, event_id, content_hash, reason, amount, device_id)
				select 1, 1, id, 1, 'RF-%[1]d', gen_random_uuid(), '', 'typed', 0, 1 from sale.sale where bill_no = 'BILL-%[1]d' returning id, sale_id),
			l as (insert into sale.sale_return_line (shop_id, return_id, line_id, lot_id, qty_base, condition, amount) select 1, b.id, s.id, %[1]d, 1, '%[2]s', 0 from b join sale.sale_line s on s.sale_id = b.sale_id returning id)
			insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) select 1, %[1]d, 'quarantined', 1, 'return', 'sale.sale_return_line:' || id, 'ลูกค้าคืนสินค้า' from l`, lot, condition))
}

type tracedMove struct {
	At             string
	To             *string
	ByName         *string
	Reason         string
	CustomerReturn *struct{ Condition, Reason string }
	Origin         *struct {
		Causes          []tracedMove
		IsSure, HasMore bool
	}
}

func (m tracedMove) String() string {
	if back := m.CustomerReturn; back != nil {
		return "return " + back.Condition + " " + back.Reason
	} else if m.ByName == nil {
		return "nobody: " + m.Reason
	}
	return *m.ByName + ": " + m.Reason
}

// told is where each move that a correction made says that it came from. It is the same on the page of what is kept apart as for the lot alone.
func (r *receipts) told(t *testing.T, who *client, lot int64) string {
	t.Helper()
	type moves struct{ Moves []tracedMove }
	text := func(all moves) string {
		said := []string{}
		for _, m := range all.Moves {
			if o := m.Origin; o != nil {
				said = append(said, fmt.Sprint(*m.To, " ", map[bool]string{true: "sure", false: "unsure"}[o.IsSure], map[bool]string{true: " and more"}[o.HasMore], " ", o.Causes))
			} else if strings.Contains(m.Reason, "มาจากการแก้ใบรับ") {
				said = append(said, *m.To+" unknown")
			}
		}
		return strings.Join(said, ", ")
	}
	var one moves
	r.ask(t, who, "GET", fmt.Sprintf("/lots/%d/moves", lot), nil, &one)
	for page := "/held-lots"; page != ""; {
		var held struct {
			Lots []struct {
				ID int64
				moves
			}
			Next *string
		}
		r.ask(t, who, "GET", page, nil, &held)
		if page = ""; held.Next != nil {
			page = "/held-lots?page=" + *held.Next
		}
		for _, l := range held.Lots {
			if l.ID == lot && text(l.moves) != text(one) {
				t.Errorf("BUY-05/S50 lot %d: %s on the page, and %s alone", lot, text(l.moves), text(one))
			}
		}
	}
	return text(one)
}

func (r *receipts) last(t *testing.T, lot int64) tracedMove {
	t.Helper()
	var page struct{ Moves []tracedMove }
	r.ask(t, r.as(boss), "GET", fmt.Sprintf("/lots/%d/moves", lot), nil, &page)
	return page.Moves[0]
}

func receiving(t *testing.T) *receipts {
	t.Helper()
	c, owner := start(t, api.Spec)
	if status, body := c.send(t, c.as(boss), "POST", "/api/products", madeUpDrug); status != http.StatusCreated {
		t.Fatal(status, body)
	}
	r := &receipts{client: c, owner: owner}
	r.exec(t, madeUpGoods+`; insert into org.staff (organization_id, name) values (1, 'สมมติ คืนเงินไม่ได้'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 6, 'owner');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 6, 'refund', false)`)
	return r
}

func TestWhyItWasKeptApart(t *testing.T) {
	r := receiving(t)
	var name string
	if err := r.owner.QueryRow(t.Context(), "select name from org.staff where id = 1").Scan(&name); err != nil {
		t.Fatal(err)
	}
	for _, cause := range []struct {
		name string
		do   func(lot int64)
		want string
	}{
		{"by hand", func(lot int64) { r.move(t, lot, "sellable", "quarantined", 3, "ถูกเรียกคืน") }, "quarantined sure [" + name + ": ถูกเรียกคืน]"},
		{"unchecked", func(lot int64) { r.comesBack(t, lot, "unchecked") }, "quarantined sure [return unchecked typed]"},
		{"unsellable", func(lot int64) { r.comesBack(t, lot, "unsellable") }, "quarantined sure [return unsellable typed]"},
		{"to destroy", func(lot int64) { r.move(t, lot, "sellable", "to_destroy", 2, "เสียหาย") }, "to_destroy sure [" + name + ": เสียหาย]"},
	} {
		for _, no := range []string{"MADE-UP A", ""} {
			for _, times := range []struct {
				name     string
				n        int
				isThrown bool
			}{{"not corrected", 0, false}, {"corrected", 1, false}, {"corrected twice", 2, false}, {"a draft thrown away", 1, true}} {
				id := r.comes(t, typed(no, 10, nil), typed("MADE-UP B", 10, nil))
				cause.do(r.lot(t, id, 1))
				first := r.last(t, r.lot(t, id, 1)).At
				r.move(t, r.lot(t, id, 2), "sellable", "quarantined", 1, "ของอีกล็อต")
				for range times.n {
					id = r.again(t, id, times.isThrown, nil)
				}
				want, other := cause.want, "quarantined sure ["+name+": ของอีกล็อต]"
				if times.n == 0 {
					want, other = "", ""
				}
				if got, beside := r.told(t, r.as(boss), r.lot(t, id, 1)), r.told(t, r.as(boss), r.lot(t, id, 2)); got != want || beside != other {
					t.Errorf("BUY-05/S50 %s, lot %q, %s: %q and %q, want %q and %q", cause.name, no, times.name, got, beside, want, other)
				}
				if o := r.last(t, r.lot(t, id, 1)).Origin; times.n > 0 && (o == nil || len(o.Causes) != 1 || o.Causes[0].At != first) {
					t.Errorf("BUY-05/S50 %s, %s: %v, want the time %s", cause.name, times.name, o, first)
				}
			}
		}
	}
}

// A lot was recalled and its receipt is void. Somebody takes back that goods were of another lot with the number: they may be sold only when what came in place of the recalled ones was released.
func TestWhichReleaseCountsForTheSameLot(t *testing.T) {
	r := receiving(t)
	r.exec(t, "update org.staff set license_no = 'ภ.0' where id = 1; update org.staff_shop set role = 'pharmacist' where staff_id = 1")
	hold := func(id int64, qty int) { r.move(t, r.lot(t, id, 1), "sellable", "quarantined", qty, "สมมติ") }
	release := func(id int64, line, qty int) {
		r.move(t, r.lot(t, id, line), "quarantined", "sellable", qty, "สมมติ")
	}
	void := func(id int64) {
		r.ask(t, r.as(boss), "POST", fmt.Sprintf("/goods-receipts/%d/void", id), map[string]any{"reason": "สมมติ"}, nil)
	}
	with := func(fields map[string]any) func(typedLines) typedLines {
		return func(l typedLines) typedLines { maps.Copy(l[0], fields); return l }
	}
	another := func(isBefore bool) func(string, int64) {
		return func(no string, d int64) {
			a := r.comes(t, typed(no, 4, nil))
			if hold(a, 4); isBefore {
				a = r.again(t, a, false, nil)
			}
			if void(d); !isBefore {
				a = r.again(t, a, false, nil)
			}
			release(a, 1, 1)
		}
	}
	later := func(held, out int, isTwice bool) func(string, int64) {
		return func(_ string, d int64) {
			d = r.again(t, d, false, with(map[string]any{"qty": 10, "lineTotal": 10000}))
			if hold(d, held); isTwice {
				d = r.again(t, d, false, nil)
			}
			release(d, 1, out)
		}
	}
	const free, was = "sellable ", "quarantined same_lot_was_held"
	for n, c := range []struct {
		name string
		do   func(no string, d int64) // d: 4 of the lot, all of them recalled
		want string
	}{
		{"corrected twice", func(_ string, d int64) { release(r.again(t, r.again(t, d, false, nil), false, nil), 1, 1) }, free},
		{"another number, and then another day", func(no string, d int64) {
			release(r.again(t, r.again(t, d, false, with(map[string]any{"lotNo": no + "x"})), false, with(map[string]any{"expiresOn": "2099-01-01"})), 1, 1)
		}, free},
		{"another number and price", func(no string, d int64) {
			release(r.again(t, d, false, with(map[string]any{"lotNo": no + "x", "lineTotal": 4001})), 1, 1)
		}, was},
		{"two lines that may be it", func(no string, d int64) {
			d = r.again(t, d, false, func(typedLines) typedLines { return typedLines{typed(no+"x", 4, nil), typed(no+"y", 4, nil)} })
			release(d, 1, 4)
			release(d, 2, 4)
		}, was},
		{"another receipt, corrected before", another(true), was},
		{"another receipt, corrected after", another(false), was},
		{"what was held later", later(2, 2, false), was},
		{"more than what was held later", later(2, 3, false), free},
		{"what was held between two corrections", later(3, 3, true), was},
		{"more than that", later(3, 4, true), free},
	} {
		no := fmt.Sprint("MADE-UP ", n)
		r.exec(t, fmt.Sprintf("insert into stock.backorder (shop_id, ref, product_id, qty, why, sold_at) values (1, 'sale.sale_line:%d', 1, 3, 'short', '2026-02-01T03:00Z')", 1000+n))
		r.comes(t, typed(no, 3, nil))
		d := r.comes(t, typed(no, 4, nil))
		hold(d, 4)
		c.do(no, d)
		var page struct {
			Fills []struct{ LotNo, UndoesTo, HeldBecause string }
		}
		r.ask(t, r.as(boss), "GET", "/backorder-fills", nil, &page)
		if got := page.Fills[0]; got.LotNo != no || got.UndoesTo+" "+got.HeldBecause != c.want {
			t.Errorf("BUY-04/S118 %s: %v, want %s", c.name, got, c.want)
		}
	}
}

func TestWhyItMayHaveBeenKeptApart(t *testing.T) {
	r := receiving(t)
	id := r.comes(t, typed("MADE-UP A", 10, nil), typed("MADE-UP B", 10, nil))
	r.move(t, r.lot(t, id, 1), "sellable", "quarantined", 3, "ถูกเรียกคืน")
	r.comesBack(t, r.lot(t, id, 2), "unsellable")
	id = r.again(t, id, false, func(l typedLines) typedLines { // two lots in one, of another number
		l[0] = typed("MADE-UP C", 20, nil)
		return l[:1]
	})
	for range 2 {
		lot := r.lot(t, id, 1)
		if got := r.told(t, r.as(boss), lot); !strings.HasPrefix(got, "quarantined unsure [") || strings.Count(got, "ถูกเรียกคืน") != 1 || strings.Count(got, "return unsellable typed") != 1 {
			t.Errorf("BUY-05/S51 both, and not sure: %s", got)
		}
		if got := r.told(t, r.as(6), lot); strings.Contains(got, "typed") || !strings.Contains(got, "return unsellable") {
			t.Errorf("BUY-05/S50 who may not give money back does not read what was typed: %s", got)
		}
		for who, want := range map[*client]int{in(2, 4): http.StatusNotFound, r.as(helper): http.StatusForbidden, r.as(0): http.StatusUnauthorized} {
			if status, body := r.send(t, who, "GET", fmt.Sprintf("/api/lots/%d/moves", lot), ""); status != want || strings.Contains(body, "เรียกคืน") {
				t.Errorf("BUY-05/S50 %v: %d %s, want %d", who.who.Actor, status, body, want)
			}
		}
		if status, body := r.send(t, in(2, 4), "GET", "/api/held-lots", ""); status != http.StatusOK || !strings.HasPrefix(body, `{"lots":[]`) {
			t.Errorf("BUY-05/S50 the page of another shop: %d %s", status, body)
		}
		id = r.again(t, id, false, nil) // what was not sure stays so
	}
}

func TestLinesThatNobodyCanTellApart(t *testing.T) {
	r := receiving(t)
	const recalled, damaged = "ถูกเรียกคืน", "เสียหาย"
	swap := func(fields ...string) func(typedLines) typedLines {
		return func(l typedLines) typedLines {
			for _, k := range fields {
				l[0][k], l[1][k] = l[1][k], l[0][k]
			}
			return l
		}
	}
	for _, change := range []struct {
		name       string
		qty, other int
		do         func(typedLines) typedLines // nil: nothing is changed
	}{
		{"two quantities changed places", 10, 5, swap("qty", "lineTotal")},
		{"the days on which they were made changed places", 10, 10, swap("madeOn")},
		{"the price of one", 10, 10, func(l typedLines) typedLines { l[1]["lineTotal"] = l[1]["lineTotal"].(float64) + 1; return l }},
		{"one taken out and typed again after the other", 10, 10, func(l typedLines) typedLines { return typedLines{l[1], l[0]} }},
		{"nothing", 10, 5, nil},
	} {
		for _, no := range []string{"", "MADE-UP A"} {
			for _, isBoth := range []bool{false, true} {
				what := fmt.Sprintf("%s, lot %q, both apart %v", change.name, no, isBoth)
				id := r.comes(t, typed(no, change.qty, "2025-01-01"), typed(no, change.other, "2025-02-01"))
				r.move(t, r.lot(t, id, 1), "sellable", "quarantined", 3, recalled)
				if isBoth {
					r.move(t, r.lot(t, id, 2), "sellable", "quarantined", 2, damaged)
				}
				for range 2 {
					id = r.again(t, id, false, change.do)
					for line := range 2 {
						var qty int
						lot := r.lot(t, id, line+1)
						if err := r.owner.QueryRow(t.Context(), "select coalesce(sum(qty), 0) from stock.stock_balance where lot_id = $1 and status = 'quarantined'", lot).Scan(&qty); err != nil {
							t.Fatal(err)
						}
						got := r.told(t, r.as(boss), lot)
						if change.do == nil { // its own, and as much as before
							if want := []int{3, map[bool]int{true: 2}[isBoth]}[line]; qty != want || want > 0 && (!strings.Contains(got, " sure [") || !strings.Contains(got, []string{recalled, damaged}[line])) {
								t.Errorf("BUY-05/S43 BUY-05/S50 %s, line %d: %d %s, want %d", what, line+1, qty, got, want)
							}
						} else if least := 3 + map[bool]int{true: 2}[isBoth]; qty < least || !strings.Contains(got, " unsure") || !strings.Contains(got, recalled) || strings.Contains(got, damaged) != isBoth {
							t.Errorf("BUY-05/S44 BUY-05/S51 %s, line %d: %d %s, want %d and every reason", what, line+1, qty, got, least)
						}
					}
				}
			}
		}
	}
}
