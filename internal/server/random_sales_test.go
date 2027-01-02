package server_test

import (
	"cmp"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

type obj = map[string]any

// till is a device. What it makes has its number at once and may get to the server later, in another order.
type till struct {
	id, seq       int
	token, series string
	branch        *branch
	queue         []func()
	bills         []*bill // that it made, also those that did not come yet
	shift         *shift  // that is open
	shiftID       string
	shifts        []*shift
}

type world struct {
	*testing.T
	*rand.Rand
	d             dbtest.DB
	app           *fiber.App
	seed          uint64
	at            time.Time
	said, returns []string
	unread        []string
	events        []string // of shifts
	isRight       int      // so many of said had happened when all was last as the model says
	done          map[string]int
	tills         []*till
	n, lots       int
	want          string // what should happen now, when it can
}

// What both branches sell, in which units. All but the last is received in the last one: another one than before has to be looked at.
var goods = [][]struct{ id, factor int }{{{1, 1}, {2, 10}}, {{3, 1}, {4, 12}}, {{5, 1}}, {{6, 1}}}

func one[T any](w *world, of []T) T { return of[w.IntN(len(of))] }

// pick is one of these, and the one that is wanted when it is there.
func (w *world) pick(of ...string) string {
	if slices.Contains(of, w.want) {
		return w.want
	}
	return one(w, of)
}

func (w *world) fail(format string, about ...any) {
	w.Helper()
	w.Fatalf("random/S6 seed %d, event %d: %s\nsince all was right, and at least the last 20:\n%s\nagain: PF_TEST_RANDOM=%[1]d go test -count=1 -run '^TestRandomSales$' ./internal/server", w.seed, w.n, fmt.Sprintf(format, about...), strings.Join(w.said[min(w.isRight, max(0, len(w.said)-20)):], "\n"))
}

// does says what happens now, for who reads why it failed.
func (w *world) does(t *till, kind, format string, about ...any) {
	w.done[kind]++
	w.said = append(w.said, fmt.Sprintf("%d %s till %d %s ", w.n, w.at.Format(time.DateTime), t.id, kind)+fmt.Sprintf(format, about...))
}

func (w *world) uuid() string {
	return fmt.Sprintf("%08x-0000-4000-8000-%012x", w.Uint32(), w.Uint64()>>16)
}

func (w *world) rows(sql string, about ...any) []string {
	return only(strings.Split(dbtest.Rows(w, w.d.Owner, fmt.Sprintf(sql, about...)), "\n"), func(row string) bool { return row != "" })
}

// ids is n numbers of the database. Nothing that happens may depend on them.
func (w *world) ids(n int, sql string, about ...any) (all []int) {
	for _, row := range w.rows(sql, about...) {
		id, _ := strconv.Atoi(row)
		all = append(all, id)
	}
	if len(all) != n {
		w.fail("random/S2 %d rows, not %d: "+sql, slices.Concat([]any{len(all), n}, about)...)
	}
	return all
}

// answer has what this test needs of any answer. Status 0: there was none, and text says why.
type answer struct {
	status int
	text   string
	said   struct {
		ID, BillID, ReturnID, FillID, EndID, MoveID int
		Series, Result, At, Code                    string
		Results                                     []string
		IsAgain, IsNew                              *bool
		Draft                                       struct {
			ID    int
			IsNew *bool
		}
	}
}

// did is whether this answer says that its request did it, or that it was done before. Nothing: answers of its kind do not say.
func (a answer) did() string {
	isNew := cmp.Or(a.said.IsNew, a.said.Draft.IsNew)
	if a.said.IsAgain != nil {
		isNew = new(!*a.said.IsAgain)
	}
	switch {
	case isNew == nil:
		return a.said.Result
	case *isNew:
		return "recorded"
	}
	return "same"
}

// rest is all else that it says, which is the same each time.
func (a answer) rest() string {
	all := obj{}
	_ = json.Unmarshal([]byte(a.text), &all) // some have nothing to say
	draft, _ := all["draft"].(map[string]any)
	delete(draft, "isNew")
	for _, name := range []string{"requestId", "result", "isAgain", "isNew"} {
		delete(all, name)
	}
	return text(all)
}

// number is that of the document that it is about.
func (a answer) number() int {
	return a.said.ID + a.said.BillID + a.said.ReturnID + a.said.FillID + a.said.EndID + a.said.MoveID + a.said.Draft.ID
}

// ask sends a request, or only reads when there is nothing to send. Without a key it breaks off midway.
func (w *world) ask(t *till, path, key, body string) (a answer) {
	method := http.MethodPost
	if body == "" {
		method = http.MethodGet
	}
	req := httptest.NewRequestWithContext(w.Context(), method, "http://shop.test/api/"+path, strings.NewReader(body))
	req.Header = http.Header{"Cookie": {"__Host-pharmaflow=" + t.token}, "Content-Type": {"application/json"}, "Idempotency-Key": {key}}
	if strings.HasPrefix(path, "bills?") {
		req.Header.Set("Content-Type", "application/vnd.pharmaflow.bill+json")
	}
	if key == "" {
		req.Header.Set("Content-Length", "20000")
	}
	res, err := w.app.Test(req, patient)
	if err != nil {
		return answer{text: err.Error()}
	}
	defer res.Body.Close()
	text, _ := io.ReadAll(res.Body)
	a.status, a.text = res.StatusCode, string(text)
	_ = json.Unmarshal(text, &a.said) // nothing in it: it does not say what is asked of it then
	return a
}

func text(body any) string {
	all, _ := json.Marshal(body) // of texts and numbers, which cannot fail
	return string(all)
}

// post sends it once, again as if no answer came, twice at the same moment, or after a request that broke off. All of them count once. refused: why it has to be, or nothing when it may not be.
func (w *world) post(t *till, path, body, refused string) answer {
	w.Helper()
	key, way, isBill, all := w.uuid(), w.IntN(8), strings.HasPrefix(path, "bills?"), make(chan answer, 2)
	send := func() { all <- w.ask(t, path, key, body) }
	switch {
	case way == 0 && isBill:
		w.done["broke off"]++
		if a := w.ask(t, path, "", body+strings.Repeat(" ", 12000)); a.status != http.StatusServiceUnavailable {
			w.fail("random/S4 a bill that broke off: %v", a)
		}
	case strings.HasSuffix(path, "/confirm") || way > 2: // the first has no key
		way = 0
	case way == 1:
		w.done["two at once"]++
		go send()
	case way == 2:
		w.done["sent again"]++
		send()
	}
	send()
	a, last := <-all, path[strings.LastIndex(path, "/")+1:]
	got, want := []string{a.did()}, []string{""}
	if isBill || refused == "" && slices.Contains([]string{"goods-receipts", "confirm", "void", "correct"}, last) {
		if want[0] = "recorded"; !json.Valid([]byte(body)) {
			want[0] = "kept"
		}
	}
	if way > 0 {
		b := <-all
		if got, want = append(got, b.did()), append(want, want[0]); want[0] == "recorded" {
			want[1] = "same"
		}
		if a.status != b.status || a.rest() != b.rest() {
			w.fail("random/S4 %s %s: two answers, %v and %v", path, body, a, b)
		}
	}
	slices.Sort(got)
	hasNone := want[0] == "kept" || slices.Contains([]string{"bill-series", "shift-events", "offline-returns", "void", "undo", "change", "confirm", "merge", "split"}, last)
	if !slices.Equal(got, want) || a.status == 200 && !hasNone && a.number() == 0 {
		w.fail("random/S4 %s %s: %v, %q and not %q", path, body, a, got, want)
	}
	status := http.StatusOK
	if refused != "" {
		status = http.StatusConflict
	} else if last == "split" { // as api/openapi.yaml says, which has 200 for all others here
		status = http.StatusNoContent
	}
	if a.status != status || a.said.Code != refused {
		w.fail("random/S5 random/S15 %s %s: %v, not %d %q", path, body, a, status, refused)
	}
	return a
}

// later sends it now, or leaves it in the queue of the till.
func (w *world) later(t *till, send func()) bool {
	if w.IntN(4) > 0 {
		send()
		return true
	}
	t.queue = append(t.queue, send)
	w.done["late"]++
	return true
}

func (w *world) connect(t *till) bool {
	was := t.queue
	t.queue = nil
	for _, i := range w.Perm(len(was)) {
		was[i]()
	}
	return len(was) > 0
}

// number is the next of what the till makes, whose cash goes into the drawer or out of it.
func (t *till) number(in, out int) int {
	if t.shift != nil {
		t.shift.in, t.shift.out = t.shift.in+in, t.shift.out+out
	}
	t.seq++
	return t.seq
}

// pay is in cash, by transfer, or half of each, and the cash is as round gives it. A return does not read all of it.
func (w *world) pay(satang int, name string, round func(cash int) int) (ways []obj, cash, rounded int) {
	cash, ways = one(w, []int{satang, 0, satang / 2}), []obj{}
	transfer := satang - cash
	rounded = round(cash) - cash
	cash += rounded
	for i, some := range []int{cash, transfer} {
		if some > 0 {
			ways = append(ways, obj{"method": []string{"cash", "transfer"}[i], "channel": nil, name: some, "reference": nil, "confirmedBy": nil, "tendered": nil, "change": nil})
		}
	}
	return ways, cash, rounded
}

func (w *world) sale(t *till) bool {
	s, lines, said := &bill{event: w.uuid(), device: t.id, at: w.at}, []obj{}, ""
	for range 1 + w.IntN(3) {
		l := &line{bill: s, goods: w.IntN(len(goods)), each: 1}
		u, known, picked := one(w, goods[l.goods]), inOrder(t.branch.lots, l.goods), []obj(nil)
		count := 1 + w.IntN(12/min(u.factor, 6))
		l.qty, l.net = count*u.factor, count*u.factor*100
		if w.IntN(3) == 0 {
			l.box = w.lastDay()
		}
		said += fmt.Sprintf("; %d of goods %d %s", l.qty, l.goods, l.box)
		if w.Shuffle(len(known), func(i, j int) { known[i], known[j] = known[j], known[i] }); len(known) > 1 && l.qty > 1 && w.IntN(2) == 0 {
			some := 1 + w.IntN(l.qty-1)
			for i, n := range []int{some, l.qty - some} {
				l.picked, picked = append(l.picked, part{lot: known[i], qty: n}), append(picked, obj{"lot": known[i].id, "qty": n})
				said += fmt.Sprintf(", %d of %s", n, known[i].no)
			}
		}
		s.lines, s.total = append(s.lines, l), s.total+l.net
		lines = append(lines, obj{"product": l.goods + 1, "name": "ของสมมติ", "unit": u.id, "unitName": fmt.Sprint("หน่วย", u.factor), "factor": u.factor, "qty": count, "from": "retail", "normal": l.net, "override": nil, "overrideBy": nil, "total": l.net, "picked": picked, "onBox": orNull(l.box)})
	}
	off, rest := w.IntN(2)*w.IntN(100), s.total
	content := obj{"soldAt": s.at.Format(time.RFC3339), "seller": 1, "rulesVersion": 1, "discount": obj{"satang": off, "share": nil, "by": 1}, "total": s.total - off, "lines": lines,
		"shop": obj{"name": "ร้านสมมติ", "legalName": nil, "addressShort": nil, "taxAddress": nil, "phone": nil, "licenseNo": nil, "taxId": nil, "taxBranch": nil, "vatRegistered": false, "vatRate": nil}}
	s.total -= off
	for i, l := range s.lines { // the last one gets what is left
		its := off * l.net / rest
		off, rest, l.net, lines[i]["discount"] = off-its, rest-l.net, l.net-its, its
	}
	kind := w.pick(slices.Concat([]string{"unreadable bill"}, slices.Repeat([]string{"sale"}, 39))...)
	ways, cash, rounded := w.pay(s.total, "amount", func(cash int) int {
		if cash < t.branch.step { // nothing would be left to pay
			return cash
		}
		return cash - cash%t.branch.step
	})
	if s.paid, s.cash = s.total+rounded, cash; kind != "sale" {
		cash = 0 // nobody can tell
	}
	seq := t.number(cash, 0)
	s.no = fmt.Sprintf("RX-2569-12-%s-%06d", t.series, seq)
	content["no"], content["payments"], content["rounding"] = s.no, ways, rounded
	all, path := text(content), fmt.Sprintf("bills?event=%s&seq=%d&series=%s", s.event, seq, t.series)
	if kind != "sale" {
		w.does(t, "unreadable bill", "%s", s.no)
		return w.later(t, func() {
			body := all[:len(all)/2]
			w.unread = append(w.unread, fmt.Sprintf("branch %d device %d %s %d %s unreadable: %x", 1+t.id/3, t.id, t.series, seq, s.event, sha256.Sum256([]byte(body))))
			w.post(t, path, body, "")
		})
	}
	w.does(t, "sale", "%s%s; %d satang, %d in cash, %d rounded", s.no, said, s.total, cash, rounded)
	if t.bills = append(t.bills, s); rounded != 0 {
		w.done["rounded sale"]++
	}
	return w.later(t, func() {
		w.post(t, path, all, "")
		s.id = w.ids(1, "select id::text from sale.sale where event_id = '%s'", s.event)[0]
		t.branch.sell(s)
		waits := (&branch{bills: []*bill{s}}).waits()
		for i, id := range w.ids(len(waits), "select b.id::text from stock.backorder b join sale.sale_line l on b.ref = 'sale.sale_line:' || l.id where l.sale_id = %d order by l.position, b.id", s.id) {
			waits[i].id = id
		}
	})
}

func (w *world) giveBack(t *till) bool {
	bills := only(t.branch.bills, func(s *bill) bool { return len(s.rest()) > 0 })
	kind := w.pick("return", "return", "whole return", "void bill", "return too much", "return to sell what is over")
	if kind == "return to sell what is over" {
		bills = only(bills, func(s *bill) bool { return slices.ContainsFunc(s.rest(), part.isOver) })
	}
	if len(bills) == 0 {
		return false
	}
	s := one(w, bills)
	all := s.rest()
	if kind == "return" {
		all = all[:1+w.IntN(len(all))]
		all[0].qty = 1 + w.IntN(all[0].qty)
	}
	w.takeBack(t, s, kind, all)
	return true
}

func (w *world) takeBack(t *till, s *bill, kind string, all []part) {
	lines, to, refused, satang := []obj{}, []int{}, "", s.worth(all)
	if kind == "return too much" {
		all[0].qty, refused = all[0].qty+1, "returned_too_many"
	}
	for i, p := range all {
		id := 0
		if p.lot != nil {
			id = p.lot.id
		}
		if to = append(to, w.IntN(2)); p.isOver() {
			if to[i] = held; kind == "return to sell what is over" {
				to[i], refused = sellable, "lot_expired"
			}
		}
		lines = append(lines, obj{"line": slices.Index(s.lines, p.line) + 1, "lotId": id, "qty": p.qty, "condition": []string{"sellable", "unchecked"}[to[i]]})
	}
	ways, cash, up := w.pay(satang, "amountSatang", func(cash int) int { // up to what there are coins for, and never to more than they paid
		if off := cash % t.branch.step; off > 0 {
			return cash + min(t.branch.step-off, s.paid-s.refunded-satang)
		}
		return cash
	})
	satang += up
	w.does(t, kind, "%s: %v, %d satang, %d in cash, %d of it rounded", s.no, lines, satang, cash, up)
	w.post(t, fmt.Sprintf("bills/%d/returns", s.id), text(obj{"reason": "สมมติ", "amountSatang": satang, "isVoid": kind == "void bill", "lines": lines, "payments": ways, "staffId": 1, "series": t.series, "seq": t.seq + 1}), refused)
	if refused == "" {
		t.number(0, cash)
		s.refunded += satang
		w.returns = append(w.returns, fmt.Sprintf("bill %d device %d now void %t %d, cash %d, transfer %d", s.id, t.id, kind == "void bill", satang, cash, satang-cash))
		for i, p := range all {
			p.comeBack(to[i])
		}
	}
}

// giveBackOffline is without the server: the till knows what it sold, and not of what lot it was or what came back since.
func (w *world) giveBackOffline(t *till) bool {
	if len(t.bills) == 0 {
		return false
	}
	s := one(w, t.bills[max(0, len(t.bills)-10):])
	i := w.IntN(len(s.lines))
	l := s.lines[i]
	qty, day := 1+w.IntN(l.qty/l.each), dayOf(w.at)
	satang := l.net * qty * l.each / l.qty
	ways := []obj{{"method": "cash", "channel": nil, "amountSatang": satang}}
	body := text(obj{"returns": []string{text(obj{"eventId": w.uuid(), "billEventId": s.event, "billNo": s.no, "series": t.series, "seq": t.number(0, satang), "at": w.at.Format(time.RFC3339), "staffId": 1, "epoch": nil, "setAt": nil, "reason": "สมมติ",
		"amountSatang": satang, "isVoid": false, "lines": []obj{{"line": i + 1, "lotId": nil, "qty": qty, "condition": "unchecked"}}, "payments": ways})}})
	w.does(t, "offline return", "%s: %d of line %d, %d satang", s.no, qty, i+1, satang)
	var send func()
	send = func() {
		want := "ok"
		if s.id == 0 { // it goes again after the bill
			want, t.queue = "no_bill", append(t.queue, send)
			w.done["offline return before its bill"]++
		}
		if a := w.post(t, "offline-returns", body, ""); !slices.Equal(a.said.Results, []string{want}) {
			w.fail("random/S11 a return of %s: %v, not %s", s.no, a, want)
		}
		if s.id > 0 {
			s.refunded += satang
			w.returns = append(w.returns, fmt.Sprintf("bill %d device %d %s void false %[4]d, cash %[4]d, transfer 0", s.id, t.id, day, satang))
			l.comeBackOffline(qty * l.each)
		}
	}
	return w.later(t, send)
}

func orNull(said string) any {
	if said == "" {
		return nil
	}
	return said
}

// lastDay is what a box says: a few days that many have, or one that is over by now, and by the day of a sale or not.
func (w *world) lastDay() string {
	return one(w, []string{"2090-01-31", "2090-01-31", "2090-06-30", "2091-01-31", dayOf(w.at.AddDate(0, 0, w.IntN(4)-1))})
}

// details is a new receipt, and what people type of it.
func (w *world) details() (*receipt, obj, string) {
	w.lots++
	r, lines, said := &receipt{no: fmt.Sprintf("สมมติ-%d", w.lots)}, []obj{}, ""
	for range 1 + w.IntN(3) {
		w.lots++
		x := &lot{no: fmt.Sprintf("L%d", w.lots), goods: w.IntN(fromTill), on: dayOf(w.at), cost: 50 + w.IntN(10)}
		u := goods[x.goods][len(goods[x.goods])-1]
		count, free := (2+w.IntN(3))*max(1, 10/u.factor), w.IntN(2)
		x.came = (count + free) * u.factor
		satang := any(x.cost*x.came + 500)
		if w.IntN(6) == 0 {
			satang, x.cost = nil, unknown
		}
		if w.IntN(4) > 0 {
			x.expires = w.lastDay()
		}
		r.lots, said = append(r.lots, x), said+fmt.Sprintf("; %s: %d of goods %d until %q", x.no, x.came, x.goods, x.expires)
		lines = append(lines, obj{"productId": x.goods + 1, "unitId": u.id, "unitName": fmt.Sprint("หน่วย", u.factor), "unitFactor": u.factor, "baseUnit": "หน่วย1", "qty": count, "freeQty": free, "unitPrice": nil, "lineTotal": satang, "lineDiscount": 500, "lotNo": x.no, "madeOn": nil, "expiresOn": orNull(x.expires)})
	}
	return r, obj{"details": obj{"supplierId": 1, "billNo": r.no, "receivedOn": dayOf(w.at), "dueOn": nil, "taxMode": "none", "vatRate": nil, "billDiscount": 0, "billTotal": nil, "lines": lines}}, said
}

func (w *world) receive(t *till) bool {
	r, details, said := w.details()
	w.does(t, "receipt", "%s%s", r.no, said)
	r.id = w.post(t, "goods-receipts", text(details), "").said.ID
	w.confirm(t, r, 1)
	return true
}

func (w *world) confirm(t *till, r *receipt, version int) {
	w.post(t, fmt.Sprintf("goods-receipts/%d/confirm", r.id), text(obj{"version": version, "sameBills": []int{}}), "")
	for _, x := range r.lots {
		x.id = w.ids(1, "select id::text from stock.lot where lot_no = '%s'", x.no)[0]
	}
	w.done["filled by a receipt"] += t.branch.receive(r)
}

// voids takes a receipt out of the stock, and brings another one in when somebody corrects it.
func (w *world) voids(t *till) bool {
	some, kind, path, refused := t.branch.receipts[max(0, len(t.branch.receipts)-4):], w.pick("void receipt", "correct receipt"), "void", ""
	if kind == "correct receipt" { // what is kept apart would have to be so in the next one too
		path, some = "correct", only(some, func(r *receipt) bool {
			return !slices.ContainsFunc(r.lots, func(x *lot) bool { return x.has[held]+x.has[toDestroy] > 0 })
		})
	}
	if len(some) == 0 {
		return false
	}
	r := one(w, some)
	if !t.branch.void(r) {
		kind, refused = "void receipt without its goods", "goods_gone"
	}
	w.does(t, kind, "%s", r.no)
	draft := w.post(t, fmt.Sprintf("goods-receipts/%d/%s", r.id, path), text(obj{"reason": "สมมติ"}), refused).said.Draft.ID
	if kind == "correct receipt" {
		again, details, said := w.details()
		again.id, details["version"] = draft, 1
		w.does(t, "receipt", "%s%s", again.no, said)
		w.post(t, fmt.Sprintf("goods-receipts/%d/change", draft), text(details), "")
		w.confirm(t, again, 2)
	}
	return true
}

var parts = []string{"sellable", "quarantined", "to_destroy"}

// move is between the parts of a lot: kept apart, released, or to be destroyed.
func (w *world) move(t *till) bool {
	kind := w.pick("move to sellable", "move to quarantined", "move to to_destroy", "move too much", "release what is over")
	to, from, refused := slices.Index(parts, strings.TrimPrefix(kind, "move to ")), w.IntN(3), ""
	switch kind {
	case "move too much":
		to, refused = w.IntN(3), "not_enough"
	case "release what is over":
		to, refused = sellable, "lot_expired"
	}
	if to == sellable {
		from = held
	}
	lots := only(t.branch.lots, func(x *lot) bool {
		return x.has[from] > 0 && (to != sellable || isOver(x.expires) == (refused == "lot_expired"))
	})
	if from == to || len(lots) == 0 {
		return false
	}
	x := one(w, lots)
	qty := 1 + w.IntN(x.has[from])
	if refused == "not_enough" {
		qty = x.has[from] + 1
	}
	w.does(t, kind, "%d of %s from %s to %s", qty, x.no, parts[from], parts[to])
	w.post(t, fmt.Sprintf("lots/%d/move", x.id), text(obj{"staffId": 1, "reason": "สมมติ", "from": parts[from], "to": parts[to], "qty": qty}), refused)
	if refused == "" {
		x.has[from], x.has[to] = x.has[from]-qty, x.has[to]+qty
	}
	return true
}

// backorder is what people do with one: say what lot it was, or that it was not that one, or that none will come, and take that back.
func (w *world) backorder(t *till) bool {
	open, fills, can := only(t.branch.waits(), func(b *wait) bool { return b.open > 0 }), []*fill{}, []string{}
	waits := only(open, func(b *wait) bool { return len(w.toFill(t, b)) > 0 })
	merged := only(waits, func(b *wait) bool { return b.line.goods == fromTill })
	ended := only(t.branch.waits(), func(b *wait) bool { return b.ended() > 0 })
	for _, x := range t.branch.lots { // not two of one backorder, as only the numbers of the database tell which came back first
		fills = append(fills, only(x.fills, func(f *fill) bool {
			return f.canUndo() > 0 && len(only(x.fills, func(o *fill) bool { return o.wait == f.wait && o.qty > 0 })) == 1
		})...)
	}
	for i, n := range []int{len(open), len(ended), len(waits), len(fills), len(merged)} {
		if n > 0 {
			can = append(can, []string{"end", "undo end", "fill", "undo fill", "random/S17 fill of what was merged"}[i])
		}
	}
	if len(can) == 0 {
		return false
	}
	switch kind := w.pick(can...); kind {
	case "fill", "random/S17 fill of what was merged":
		if kind != "fill" {
			waits = merged
		}
		b := one(w, waits)
		x := one(w, w.toFill(t, b))
		_, factor := t.branch.lotsOf(b.line)
		w.fill(t, b, x, 1+w.IntN(min(b.open, x.has[sellable]/factor)))
	case "undo fill":
		w.undo(t, one(w, fills))
	case "end":
		b := one(w, open)
		qty := 1 + w.IntN(b.open)
		w.does(t, "end", "%d of backorder %d", qty, b.id)
		b.ends = append(b.ends, &end{w.post(t, fmt.Sprintf("backorders/%d/end", b.id), text(obj{"staffId": 1, "qty": qty, "reason": "สมมติ"}), "").said.EndID, qty})
		b.open -= qty
	case "undo end":
		b := one(w, ended)
		e := one(w, only(b.ends, func(e *end) bool { return e.left > 0 }))
		w.does(t, "undo end", "%d of backorder %d", e.left, b.id)
		w.post(t, fmt.Sprintf("backorder-ends/%d/undo", e.id), text(obj{"staffId": 1, "reason": "สมมติ"}), "")
		b.open, e.left = b.open+e.left, 0
	}
	return true
}

// toFill is the lots that somebody could say it was.
func (w *world) toFill(t *till, b *wait) []*lot {
	its, factor := t.branch.lotsOf(b.line)
	return only(t.branch.lots, func(x *lot) bool { return x.goods == its && x.has[sellable] >= factor })
}

func (w *world) fill(t *till, b *wait, x *lot, qty int) {
	w.does(t, "fill", "%d of backorder %d from %s", qty, b.id, x.no)
	w.post(t, fmt.Sprintf("backorders/%d/fill", b.id), text(obj{"staffId": 1, "lotId": x.id, "qty": qty, "unfit": b.unfit(x)}), "")
	_, factor := t.branch.lotsOf(b.line)
	if b.fill(x, qty, factor); factor > 1 {
		w.done["random/S17 fill of what was merged"]++
	}
}

func (w *world) undo(t *till, f *fill) {
	its, to, qty := only(f.lot.fills, func(o *fill) bool { return o.wait == f.wait }), f.undoesTo(), f.canUndo()
	id := w.ids(len(its), "select m.id::text from stock.stock_movement m where backorder_id = %d and lot_id = %d and type = 'sale' order by m.id", f.wait.id, f.lot.id)[slices.Index(its, f)]
	w.does(t, "undo fill", "%d of backorder %d from %s", qty, f.wait.id, f.lot.no)
	w.post(t, fmt.Sprintf("backorder-fills/%d/undo", id), text(obj{"staffId": 1, "reason": "สมมติ", "qty": qty, "to": parts[to]}), "")
	f.undo(to)
	f.wait.not = append(f.wait.not, f.lot)
}

var ofOther = []string{"bills/%d", "goods-receipts/%d", "goods-receipts/%d/void", "lots/%d/move", "backorders/%d/end", "backorders/%d/fill", "bills/%d/returns"}

// elsewhere asks for what only the other branch has. It gets what anybody gets who asks for what nobody has, so that tells them nothing.
func (w *world) elsewhere(t *till) bool {
	other := w.tills[2-t.id/3*2].branch
	if len(other.waits()) == 0 || len(other.receipts) == 0 {
		return false
	}
	s, r, b := one(w, other.bills), one(w, other.receipts), one(w, other.waits())
	x, path, why := one(w, r.lots), w.pick(ofOther...), text(obj{"reason": "สมมติ"})
	i := slices.Index(ofOther, path)
	id := []int{s.id, r.id, r.id, x.id, b.id, b.id, s.id}[i]
	body := []string{"", "", why, text(obj{"staffId": 1, "reason": "สมมติ", "qty": 1, "from": "sellable", "to": "quarantined"}), text(obj{"staffId": 1, "qty": 1, "reason": "สมมติ"}), text(obj{"staffId": 1, "lotId": x.id, "qty": 1, "unfit": []string{}}),
		text(obj{"reason": "สมมติ", "amountSatang": 100, "isVoid": false, "lines": []obj{{"line": 1, "lotId": x.id, "qty": 1, "condition": "unchecked"}}, "payments": []obj{{"method": "cash", "channel": nil, "amountSatang": 100}}, "staffId": 1, "series": t.series, "seq": t.seq + 1})}[i]
	w.done[path]++
	w.does(t, "ask of the other branch", path, id)
	said := []string{}
	for _, id := range []int{id, 1_000_000_000} {
		a := w.ask(t, fmt.Sprintf(path, id), w.uuid(), body)
		if said = append(said, a.rest()); a.status != http.StatusNotFound || !json.Valid([]byte(a.text)) {
			w.fail("random/S14 %s %d: %v", path, id, a)
		}
	}
	if said[0] != said[1] {
		w.fail("random/S14 %s: %s", path, said)
	}
	return true
}

// merge says that what only tills know is ten of other goods, in both branches, or that it is not. What was sold before waits for those lots then, and what came meanwhile stays of them.
func (w *world) merge(t *till) bool {
	if t.branch.isMerged {
		id := w.ids(1, "select id::text from catalog.product_merge where undone_at is null")[0]
		w.does(t, "split", "")
		w.post(t, "products/4/split", text(obj{"mergeId": id}), "")
	} else {
		v := w.ids(2, "select version::text from catalog.product where id in (1, 4) order by id")
		w.does(t, "merge", "")
		w.post(t, "products/4/merge", text(obj{"version": v[1], "intoId": 1, "intoVersion": v[0], "unitId": 2}), "")
	}
	now := !t.branch.isMerged
	w.tills[0].branch.isMerged, w.tills[2].branch.isMerged = now, now
	return true
}

// twice fills two backorders of one line from a lot, and some of that comes back. It is of the first one only, so people can undo all of the other.
func (w *world) twice(t *till) bool {
	for _, b := range t.branch.waits() {
		waits := only(b.line.waits, func(b *wait) bool { return b.open > 0 })
		if len(waits) < 2 {
			continue
		}
		for _, x := range w.toFill(t, b) {
			if x.has[sellable] < 2 || slices.ContainsFunc(b.line.lots, func(p *part) bool { return p.lot == x }) {
				continue
			}
			w.fill(t, waits[0], x, 1)
			w.fill(t, waits[1], x, 1)
			w.takeBack(t, b.line.bill, "return", []part{{line: b.line, lot: x, qty: 1}})
			w.undo(t, x.fills[len(x.fills)-1])
			w.done["random/S12 two fills of a line from one lot"]++
			return true
		}
	}
	return false
}

// drawer is what people do with the cash. The program cuts a shift that nobody closed.
func (w *world) drawer(t *till) bool {
	kind, s, satang, in, out := "open", t.shift, 100*(1+w.IntN(50)), 0, 0
	about := obj{"eventId": w.uuid(), "series": t.series, "at": w.at.Format(time.RFC3339), "amountSatang": satang, "staffId": 1}
	begin := func(float int) {
		t.shiftID, t.shift = w.uuid(), &shift{began: w.at, float: float, closed: unknown}
		t.shifts = append(t.shifts, t.shift)
	}
	if s == nil {
		begin(satang)
	} else {
		kind = w.pick("cash_in", "cash_out", "count", "close", "cut")
	}
	about["kind"], about["shiftId"] = kind, t.shiftID
	switch kind {
	case "cash_in":
		in, about["reason"] = satang, "สมมติ"
	case "cash_out":
		out, about["reason"] = satang, "สมมติ"
	case "count": // from which follows what was in it at first, when nobody knew
		if s.float == unknown {
			s.float = satang - s.in + s.out
		}
	case "close":
		s.closed, about["removedSatang"], t.shift = satang, satang, nil
	case "cut":
		begin(unknown)
		delete(about, "amountSatang")
		delete(about, "staffId")
		about["nextShiftId"], about["cutAt"], about["isByProgram"] = t.shiftID, about["at"], true
	}
	about["seq"] = t.number(in, out)
	body := text(obj{"events": []string{text(about)}})
	w.does(t, kind, "%d satang", satang)
	return w.later(t, func() {
		if a := w.post(t, "shift-events", body, ""); !slices.Equal(a.said.Results, []string{"ok"}) {
			w.fail("random/S7 %s: %v", body, a)
		}
		w.events = append(w.events, fmt.Sprintf("device %d %s %s", t.id, about["eventId"], kind))
		if kind == "cut" { // and with it the next one opens
			w.events = append(w.events, fmt.Sprintf("device %d %s open", t.id, about["eventId"]))
		}
	})
}

// same compares what the program and the model say, whatever order they say it in.
func (w *world) same(scenario string, got, want []string) {
	slices.Sort(got)
	if slices.Sort(want); !slices.Equal(got, want) {
		without := func(all, those []string) string {
			return strings.Join(only(all, func(s string) bool { return !slices.Contains(those, s) }), "\n\t")
		}
		w.fail("%s is\n\t%s\nand not\n\t%s", scenario, without(got, want), without(want, got))
	}
}

func (w *world) check() {
	lots, waits, bills := []string{}, []string{}, []string{}
	for i, b := range []*branch{w.tills[0].branch, w.tills[2].branch} {
		for _, x := range b.lots {
			lots = append(lots, fmt.Sprintf("branch %d %s %v", i+1, x.no, x.has))
		}
		for _, o := range b.waits() {
			waits = append(waits, fmt.Sprintf("%d of %d: open %d, filled %d, back %d, ended %d", o.id, o.qty, o.open, o.qty-o.open-o.back-o.ended(), o.back, o.ended()))
		}
		for _, s := range b.bills {
			bills = append(bills, fmt.Sprintf("%s device %d %s %d, cash %d, transfer %d", s.event, s.device, dayOf(s.at), s.total, s.cash, s.paid-s.cash))
		}
	}
	w.same("random/S1 random/S10 the lots", w.rows(`select format('branch %%s %%s [%%s %%s %%s]', l.shop_id, l.lot_no, coalesce(sum(b.qty) filter (where b.status = 'sellable'), 0), coalesce(sum(b.qty) filter (where b.status = 'quarantined'), 0), coalesce(sum(b.qty) filter (where b.status = 'to_destroy'), 0))
		from stock.lot l left join stock.stock_balance b on b.shop_id = l.shop_id and b.lot_id = l.id group by l.shop_id, l.id, l.lot_no`), lots)
	w.same("random/S1 what is not the sum of its movements, or below 0", w.rows(`select format('%%s %%s %%s %%s', lot_id, status, m.qty, b.qty) from (select shop_id, lot_id, status, sum(qty_delta) as qty from stock.stock_movement group by 1, 2, 3) m
		full join stock.stock_balance b using (shop_id, lot_id, status) where coalesce(m.qty, 0) <> coalesce(b.qty, 0) or b.qty < 0`), nil)
	w.same("random/S2 the backorders", w.rows(`select format('%%s of %%s: open %%s, filled %%s, back %%s, ended %%s', b.id, b.qty, o.qty, (select coalesce(sum(-qty_delta / backorder_factor), 0) from stock.stock_movement m where m.backorder_id = b.id),
		coalesce(sum(d.qty) filter (where d.kind = 'returned'), 0), coalesce(sum(case when d.kind = 'not_coming' then d.qty when d.undoes_id is not null then -d.qty end), 0))
		from stock.backorder b join stock.backorder_left o on o.backorder_id = b.id left join stock.backorder_drop d on d.backorder_id = b.id group by b.id, b.qty, o.qty`), waits)
	w.same("random/S8 the bills whose money people have to look at", w.rows("select format('%%s %%s', sale_id, why) from sale.sale_check where why in ('rounding_wrong', 'rounding_changed', 'paid_other')"), nil)
	w.same("random/S4 random/S16 the bills, each once", w.rows(`select format('%%s device %%s %%s %%s, cash %%s, transfer %%s', event_id, device_id, (sold_at at time zone 'Asia/Bangkok')::date, total, coalesce(sum(amount) filter (where method = 'cash'), 0), coalesce(sum(amount) filter (where method = 'transfer'), 0))
		from sale.sale s left join sale.sale_payment p on p.shop_id = s.shop_id and p.sale_id = s.id group by s.shop_id, s.id`), bills)
	w.same("random/S4 random/S16 what of the bills waits for people", w.rows(`select format('branch %%s device %%s %%s %%s %%s %%s: %%s', shop_id, device_id, series, device_seq, event_id, why, encode(sha256(body), 'hex')) from sale.sale_sent where why is not null
		union all select 'another one with an event of ' || sale_id from sale.sale_other`), slices.Clone(w.unread))
	w.same("random/S3 random/S16 the returns", w.rows(`select format('bill %%s device %%s %%s void %%s %%s, cash %%s, transfer %%s', sale_id, device_id, coalesce((happened_at at time zone 'Asia/Bangkok')::date::text, 'now'), is_void::text, s.amount, coalesce(sum(p.amount) filter (where method = 'cash'), 0), coalesce(sum(p.amount) filter (where method = 'transfer'), 0))
		from sale.sale_return s left join sale.sale_return_payment p on p.shop_id = s.shop_id and p.return_id = s.id group by s.shop_id, s.id`), slices.Clone(w.returns))
	w.same("random/S4 random/S7 the events of shifts, each once, and no other that waits for people", w.rows(`select format('device %%s %%s %%s%%s', device_id, event_id, kind, ', waits as ' || why) from sale.shift_event`), slices.Clone(w.events))
	w.same("random/S4 how often something came in, and goods were merged", w.rows(`select format('%%s %%s', (select count(*) from purchase.goods_receipt), (select count(*) from catalog.product_merge))`), []string{fmt.Sprintf("%d %d", w.done["receipt"], w.done["merge"])})
	w.costs()
	for _, t := range w.tills {
		if len(t.queue) == 0 { // else the server cannot know all of it
			w.drawers(t)
		}
	}
	w.isRight = len(w.said)
}

// read is what the program says to who asks.
func (w *world) read(t *till, path string, to any) {
	if a := w.ask(t, path, "-", ""); a.status != 200 || json.Unmarshal([]byte(a.text), to) != nil {
		w.fail("random/S5 %s: %v", path, a)
	}
}

// costs asks for some bills, as each is a request: one of each till, and one that lacked something.
func (w *world) costs() {
	for i := range 2 * len(w.tills) {
		t := w.tills[i/2]
		bills := only(t.branch.bills, func(s *bill) bool {
			return i%2 == 0 || slices.ContainsFunc(s.lines, func(l *line) bool { return len(l.waits) > 0 })
		})
		if len(bills) == 0 {
			continue
		}
		s, got, want := one(w, bills), struct{ Costs json.RawMessage }{}, []any{}
		w.read(t, fmt.Sprintf("bills/%d", s.id), &got)
		for _, l := range s.lines {
			want = append(want, l.cost())
		}
		w.same("random/S9 the costs of "+s.no, []string{string(got.Costs)}, []string{text(want)})
	}
}

func (w *world) drawers(t *till) {
	var got struct {
		Shifts []struct {
			BeganAt time.Time
			Cash    struct {
				BillsSatang, InSatang, OutSatang int
				ExpectedSatang, DifferenceSatang json.RawMessage
				Returns                          struct{ Paid []obj }
			}
		}
	}
	w.read(t, fmt.Sprintf("shifts?from=%s&to=%s&deviceId=%d", dayOf(w.at.AddDate(0, 0, -10)), dayOf(w.at), t.id), &got)
	is, want := []string{}, []string{}
	for _, s := range got.Shifts {
		for _, paid := range s.Cash.Returns.Paid {
			if paid["method"] == "cash" {
				s.Cash.OutSatang += int(paid["amountSatang"].(float64))
			}
		}
		is = append(is, fmt.Sprintf("%s: in %d, out %d, expected %s, off by %s", s.BeganAt.In(bangkok).Format(time.DateTime), s.Cash.BillsSatang+s.Cash.InSatang, s.Cash.OutSatang, s.Cash.ExpectedSatang, s.Cash.DifferenceSatang))
	}
	for _, s := range t.shifts {
		want = append(want, s.String())
	}
	w.same(fmt.Sprintf("random/S7 the shifts of till %d", t.id), is, want)
}

// happening is what may happen: how often of all, and the kinds of it that each run has to have.
type happening struct {
	times int
	do    func(*till) bool
	kinds string
}

// never is the kinds that did not happen yet.
func (w *world) never(of []happening) (all []string) {
	for _, h := range of {
		all = append(all, only(strings.Split(h.kinds, ","), func(kind string) bool { return kind != "" && w.done[kind] == 0 })...)
	}
	return all
}

func TestRandomSales(t *testing.T) {
	seed, err := strconv.ParseUint(cmp.Or(os.Getenv("PF_TEST_RANDOM"), "52"), 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	w := &world{T: t, seed: seed, d: dbtest.New(t), done: map[string]int{}, Rand: rand.New(rand.NewPCG(seed, 0))} // #nosec G404 -- it has to be the same again
	if err := dbtest.Exec(t, w.d.Owner, `insert into org.organization (name) values ('สมมติ'); insert into org.legal_entity (organization_id, name) values (1, 'สมมติ'); insert into org.shop (legal_entity_id, name) values (1, 'สมมติ 1'), (1, 'สมมติ 2'); insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (2, 1, 'owner');
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'สมมติ 1', 1), (1, 'B', 'สมมติ 2', 1), (2, 'C', 'สมมติ 3', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) select shop_id, id, 1, sha256(repeat(code, 43)::bytea) from org.device order by id; insert into org.staff_unlock (shop_id, device_id, session_id, staff_id) select shop_id, device_id, id, 1 from org.device_session; insert into purchase.supplier (organization_id, name) values (1, 'สมมติ');
		insert into catalog.product (organization_id, trade_name, kind, kind_by, kind_at, needs_pharmacist) select 1, 'ของสมมติ ' || n, 'household', 1, now(), false from generate_series(1, 4) n;
		insert into catalog.till_product (organization_id, product_id, from_shop, from_device, till_id, name, unit_name, price_satang, said_by) values (1, 4, 1, 1, gen_random_uuid(), 'ของสมมติ 4', 'หน่วย1', 100, 1);
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 1, 'หน่วย1', 1, true), (1, 1, 'หน่วย10', 10, false), (1, 2, 'หน่วย1', 1, true), (1, 2, 'หน่วย12', 12, false), (1, 3, 'หน่วย1', 1, true), (1, 4, 'หน่วย1', 1, true); insert into catalog.shop_product (shop_id, product_id) select s.id, p.id from org.shop s, catalog.product p; insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_at, created_by) select s.id, u.id, 'retail', 1, 100 * u.factor, now() - interval '30 days', now() - interval '30 days', 1 from org.shop s, catalog.product_unit u;
		insert into org.shop_setting (shop_id, key, value, updated_at) values (1, 'cash_rounding', '100', now() - interval '30 days'), (2, 'cash_rounding', '25', now() - interval '30 days')`); err != nil {
		t.Fatal(err)
	}
	w.app = server.New("1.2.3", w.d.App, fstest.MapFS{}, nil)
	first, second := &branch{step: 100}, &branch{step: 25}
	for i, b := range []*branch{first, first, second} {
		w.tills = append(w.tills, &till{id: i + 1, token: strings.Repeat(string(rune('A'+i)), 43), branch: b})
		w.tills[i].series = w.post(w.tills[i], "bill-series", text(obj{"store": w.uuid(), "held": nil}), "").said.Series
	}
	day := time.Now().In(time.FixedZone("", 7*60*60)).AddDate(0, 0, -9)
	w.at = time.Date(day.Year(), day.Month(), day.Day(), 12, 0, 0, 0, day.Location()) // so that midnight comes at the same event again
	all := []func(*till) bool{}
	happens := []happening{{5, w.sale, "sale,rounded sale,unreadable bill,broke off,two at once,sent again,late"}, {2, w.giveBack, "return,whole return,void bill,return too much,return to sell what is over"}, {1, w.receive, "receipt,filled by a receipt"},
		{1, w.voids, "void receipt,void receipt without its goods,correct receipt"}, {3, w.backorder, "fill,undo fill,end,undo end,random/S17 fill of what was merged"}, {0, w.twice, "random/S12 two fills of a line from one lot"},
		{1, w.move, "move to sellable,move to quarantined,move to to_destroy,move too much,release what is over"}, {1, w.giveBackOffline, "offline return,offline return before its bill"}, {1, w.drawer, "open,cash_in,cash_out,count,close,cut"}, {1, w.merge, "merge,split"}, {1, w.elsewhere, strings.Join(ofOther, ",")}, {1, w.connect, ""}}
	for _, h := range happens {
		all = append(all, slices.Repeat([]func(*till) bool{h.do}, h.times)...)
	}
	for w.n = 1; w.n <= 1000; w.n++ {
		w.at = w.at.Add(time.Duration(1+w.IntN(12)) * time.Minute)
		isOver := false
		if w.n > 500 && w.n%2 == 0 { // random/S13 what never happened comes first now. Every other time, as it may need what others do
			never := w.never(happens)
			for _, i := range w.Perm(len(never)) {
				w.want = never[i]
				h := happens[slices.IndexFunc(happens, func(h happening) bool { return slices.Contains(strings.Split(h.kinds, ","), w.want) })]
				if isOver = h.do(one(w, w.tills)); isOver {
					break
				}
			}
			w.want = ""
		}
		for !isOver && !one(w, all)(one(w, w.tills)) {
		}
		if w.n%100 == 0 {
			w.check()
		}
	}
	for _, t := range w.tills {
		for w.connect(t) {
		}
	}
	w.check()
	t.Log(w.done)
	if never := w.never(happens); len(never) > 0 {
		t.Errorf("random/S5 random/S13 seed %d: never %s", w.seed, strings.Join(never, ", "))
	}
}
