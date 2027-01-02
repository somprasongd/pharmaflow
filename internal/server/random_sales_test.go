package server_test

import (
	"cmp"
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
}

type world struct {
	*testing.T
	*rand.Rand
	d               dbtest.DB
	app             *fiber.App
	seed            uint64
	at              time.Time
	said, returns   []string
	isRight         int // so many of said had happened when all was last as the model says
	done            map[string]int
	tills           []*till
	n, lots, unread int
}

// What both branches sell, in which units. It is received in the last one: another one than before has to be looked at.
var goods = [][]struct{ id, factor int }{{{1, 1}, {2, 10}}, {{3, 1}, {4, 12}}, {{5, 1}}}

func one[T any](w *world, of []T) T { return of[w.IntN(len(of))] }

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
		ID, BillID, ReturnID, FillID int
		Series, Result, At           string
	}
}

// number is that of the document that it is about.
func (a answer) number() int { return a.said.ID + a.said.BillID + a.said.ReturnID + a.said.FillID }

// ask sends a request. Without a key it breaks off midway.
func (w *world) ask(t *till, path, key, body string) (a answer) {
	req := httptest.NewRequestWithContext(w.Context(), http.MethodPost, "http://shop.test/api/"+path, strings.NewReader(body))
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

// post sends it once, again as if no answer came, twice at the same moment, or after a request that broke off. All of them count once.
func (w *world) post(t *till, path, body string, status int) answer {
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
	a := <-all
	got, want := []string{a.said.Result}, []string{""}
	if isBill {
		if want[0] = "recorded"; !json.Valid([]byte(body)) {
			want[0] = "kept"
		}
	}
	if way > 0 {
		b := <-all
		if got, want = append(got, b.said.Result), append(want, want[0]); want[0] == "recorded" {
			want[1] = "same"
		}
		if a.status != b.status || a.number() != b.number() || a.said.At != b.said.At || a.said.Series != b.said.Series {
			w.fail("random/S4 %s %s: two answers, %v and %v", path, body, a, b)
		}
	}
	slices.Sort(got)
	hasNone := want[0] == "kept" || path == "bill-series" || strings.HasSuffix(path, "/void") || strings.HasSuffix(path, "/undo") || strings.HasSuffix(path, "/confirm")
	if !slices.Equal(got, want) || a.status == 200 && !hasNone && a.number() == 0 {
		w.fail("random/S4 %s %s: %v, %q and not %q", path, body, a, got, want)
	}
	if a.status != status {
		w.fail("random/S5 %s %s: %v, not %d", path, body, a, status)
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

// pay is in cash, by transfer, or half of each. A return does not read all of it.
func (w *world) pay(satang int, name string) (ways []obj, cash int) {
	cash, ways = one(w, []int{satang, 0, satang / 2}), []obj{}
	for i, some := range []int{cash, satang - cash} {
		if some > 0 {
			ways = append(ways, obj{"method": []string{"cash", "transfer"}[i], "channel": nil, name: some, "reference": nil, "confirmedBy": nil, "tendered": nil, "change": nil})
		}
	}
	return ways, cash
}

func (w *world) sale(t *till) bool {
	s, lines, said := &bill{event: w.uuid(), device: t.id, at: w.at}, []obj{}, ""
	for range 1 + w.IntN(3) {
		l := &line{bill: s, goods: w.IntN(len(goods))}
		u, known, picked := one(w, goods[l.goods]), inOrder(t.branch.lots, l.goods), []obj(nil)
		count := 1 + w.IntN(12/min(u.factor, 6))
		l.qty, l.net = count*u.factor, count*u.factor*100
		said += fmt.Sprintf("; %d of goods %d", l.qty, l.goods)
		if w.Shuffle(len(known), func(i, j int) { known[i], known[j] = known[j], known[i] }); len(known) > 1 && l.qty > 1 && w.IntN(2) == 0 {
			some := 1 + w.IntN(l.qty-1)
			for i, n := range []int{some, l.qty - some} {
				l.picked, picked = append(l.picked, part{lot: known[i], qty: n}), append(picked, obj{"lot": known[i].id, "qty": n})
				said += fmt.Sprintf(", %d of %s", n, known[i].no)
			}
		}
		s.lines, s.total = append(s.lines, l), s.total+l.net
		lines = append(lines, obj{"product": l.goods + 1, "name": "ของสมมติ", "unit": u.id, "unitName": fmt.Sprint("หน่วย", u.factor), "factor": u.factor, "qty": count, "from": "retail", "normal": l.net, "override": nil, "overrideBy": nil, "total": l.net, "picked": picked, "onBox": nil})
	}
	off, rest := w.IntN(2)*w.IntN(100), s.total
	content := obj{"soldAt": s.at.Format(time.RFC3339), "seller": 1, "rulesVersion": 1, "discount": obj{"satang": off, "share": nil, "by": 1}, "total": s.total - off, "rounding": 0, "lines": lines,
		"shop": obj{"name": "ร้านสมมติ", "legalName": nil, "addressShort": nil, "taxAddress": nil, "phone": nil, "licenseNo": nil, "taxId": nil, "taxBranch": nil, "vatRegistered": false, "vatRate": nil}}
	s.total -= off
	for i, l := range s.lines { // the last one gets what is left
		its := off * l.net / rest
		off, rest, l.net, lines[i]["discount"] = off-its, rest-l.net, l.net-its, its
	}
	ways, cash := w.pay(s.total, "amount")
	t.seq++
	s.no = fmt.Sprintf("RX-2569-12-%s-%06d", t.series, t.seq)
	content["no"], content["payments"] = s.no, ways
	all, path := text(content), fmt.Sprintf("bills?event=%s&seq=%d&series=%s", s.event, t.seq, t.series)
	if w.IntN(40) == 0 {
		w.does(t, "unreadable bill", "%s", s.no)
		return w.later(t, func() {
			w.unread++
			w.post(t, path, all[:len(all)/2], 200)
		})
	}
	w.does(t, "sale", "%s%s; %d satang, %d in cash", s.no, said, s.total, cash)
	return w.later(t, func() {
		w.post(t, path, all, 200)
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
	if len(bills) == 0 {
		return false
	}
	s, kind, status := one(w, bills), one(w, []string{"return", "return", "whole return", "void bill", "return too much"}), 200
	all, lines, to := s.rest(), []obj{}, []int{}
	if kind == "return" {
		all = all[:1+w.IntN(len(all))]
		all[0].qty = 1 + w.IntN(all[0].qty)
	}
	if kind == "void bill" && slices.ContainsFunc(s.lines, func(l *line) bool { return l.cameBack() > 0 }) {
		kind = "whole return"
	}
	satang := s.worth(all)
	if kind == "return too much" {
		all[0].qty, status = all[0].qty+1, http.StatusConflict
	}
	for i, p := range all {
		id := 0
		if to = append(to, sellable); p.lot != nil {
			to[i], id = w.IntN(2), p.lot.id
		}
		lines = append(lines, obj{"line": slices.Index(s.lines, p.line) + 1, "lotId": id, "qty": p.qty, "condition": []string{"sellable", "unchecked"}[to[i]]})
	}
	ways, cash := w.pay(satang, "amountSatang")
	w.does(t, kind, "%s: %v, %d satang, %d in cash", s.no, lines, satang, cash)
	w.post(t, fmt.Sprintf("bills/%d/returns", s.id), text(obj{"reason": "สมมติ", "amountSatang": satang, "isVoid": kind == "void bill", "lines": lines, "payments": ways, "staffId": 1, "series": t.series, "seq": t.seq + 1}), status)
	if status == 200 {
		t.seq++
		s.refunded += satang
		w.returns = append(w.returns, fmt.Sprintf("bill %d device %d %d", s.id, t.id, satang))
		for i, p := range all {
			p.comeBack(to[i])
		}
	}
	return true
}

func (w *world) receive(t *till) bool {
	w.lots++
	r, lines, said := &receipt{no: fmt.Sprintf("สมมติ-%d", w.lots)}, []obj{}, ""
	for range 1 + w.IntN(3) {
		w.lots++
		x := &lot{no: fmt.Sprintf("L%d", w.lots), goods: w.IntN(len(goods)), on: dayOf(w.at)}
		u := goods[x.goods][len(goods[x.goods])-1]
		count, free := (2+w.IntN(3))*max(1, 10/u.factor), w.IntN(2)
		x.came = (count + free) * u.factor
		var expires any
		if w.IntN(4) > 0 {
			x.expires = time.Date(2090, 1, 1+w.IntN(900), 0, 0, 0, 0, time.UTC).Format(time.DateOnly)
			expires = x.expires
		}
		r.lots, said = append(r.lots, x), said+fmt.Sprintf("; %s: %d of goods %d until %q", x.no, x.came, x.goods, x.expires)
		lines = append(lines, obj{"productId": x.goods + 1, "unitId": u.id, "unitName": fmt.Sprint("หน่วย", u.factor), "unitFactor": u.factor, "baseUnit": "หน่วย1", "qty": count, "freeQty": free, "unitPrice": nil, "lineTotal": 50 * x.came, "lineDiscount": nil, "lotNo": x.no, "madeOn": nil, "expiresOn": expires})
	}
	w.does(t, "receipt", "%s%s", r.no, said)
	r.id = w.post(t, "goods-receipts", text(obj{"details": obj{"supplierId": 1, "billNo": r.no, "receivedOn": dayOf(w.at), "dueOn": nil, "taxMode": "none", "vatRate": nil, "billDiscount": 0, "billTotal": nil, "lines": lines}}), 200).said.ID
	w.post(t, fmt.Sprintf("goods-receipts/%d/confirm", r.id), text(obj{"version": 1, "sameBills": []int{}}), 200)
	for _, x := range r.lots {
		x.id = w.ids(1, "select id::text from stock.lot where lot_no = '%s'", x.no)[0]
	}
	w.done["filled by a receipt"] += t.branch.receive(r)
	return true
}

func (w *world) voids(t *till) bool {
	if len(t.branch.receipts) == 0 {
		return false
	}
	r, kind, status := one(w, t.branch.receipts[max(0, len(t.branch.receipts)-4):]), "void receipt", 200
	if !t.branch.void(r) {
		kind, status = "void receipt without its goods", http.StatusConflict
	}
	w.does(t, kind, "%s", r.no)
	w.post(t, fmt.Sprintf("goods-receipts/%d/void", r.id), text(obj{"reason": "สมมติ"}), status)
	return true
}

// backorder is what people do with one: say what lot it was, or that it was not that one.
func (w *world) backorder(t *till) bool {
	fills, lots := []*fill{}, only(t.branch.lots, func(x *lot) bool { return x.has[sellable] > 0 })
	for _, x := range t.branch.lots { // not two of one backorder, as only the numbers of the database tell which came back first
		fills = append(fills, only(x.fills, func(f *fill) bool {
			return f.canUndo() > 0 && len(only(x.fills, func(o *fill) bool { return o.wait == f.wait && o.qty > 0 })) == 1
		})...)
	}
	if len(fills) > 0 && w.IntN(3) == 0 {
		f, to := one(w, fills), sellable
		if f.lot.has[sellable] == 0 && f.lot.has[held] > 0 { // all that is left is kept apart, and so is this
			to = held
		}
		its := only(f.lot.fills, func(o *fill) bool { return o.wait == f.wait })
		id := w.ids(len(its), "select m.id::text from stock.stock_movement m where backorder_id = %d and lot_id = %d and type = 'sale' order by m.id", f.wait.id, f.lot.id)[slices.Index(its, f)]
		w.does(t, "undo fill", "%d of backorder %d from %s", f.canUndo(), f.wait.id, f.lot.no)
		w.post(t, fmt.Sprintf("backorder-fills/%d/undo", id), text(obj{"staffId": 1, "reason": "สมมติ", "qty": f.canUndo(), "to": []string{"sellable", "quarantined"}[to]}), 200)
		f.undo(to)
		f.wait.not = append(f.wait.not, f.lot)
		return true
	}
	waits := only(t.branch.waits(), func(b *wait) bool { return b.open > 0 && len(inOrder(lots, b.line.goods)) > 0 })
	if len(waits) == 0 {
		return false
	}
	b := one(w, waits)
	x := one(w, inOrder(lots, b.line.goods))
	qty := 1 + w.IntN(min(b.open, x.has[sellable]))
	w.does(t, "fill", "%d of backorder %d from %s", qty, b.id, x.no)
	w.post(t, fmt.Sprintf("backorders/%d/fill", b.id), text(obj{"staffId": 1, "lotId": x.id, "qty": qty, "unfit": b.unfit(x)}), 200)
	b.fill(x, qty)
	return true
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
			lots = append(lots, fmt.Sprintf("branch %d %s %d %d", i+1, x.no, x.has[sellable], x.has[held]))
		}
		for _, o := range b.waits() {
			waits = append(waits, fmt.Sprintf("%d of %d: open %d, filled %d, back %d", o.id, o.qty, o.open, o.qty-o.open-o.back, o.back))
		}
		for _, s := range b.bills {
			bills = append(bills, fmt.Sprintf("%s device %d %s %d", s.event, s.device, dayOf(s.at), s.total))
		}
	}
	w.same("random/S1 the lots", w.rows(`select format('branch %%s %%s %%s %%s', l.shop_id, l.lot_no, coalesce(sum(b.qty) filter (where b.status = 'sellable'), 0), coalesce(sum(b.qty) filter (where b.status <> 'sellable'), 0))
		from stock.lot l left join stock.stock_balance b on b.shop_id = l.shop_id and b.lot_id = l.id group by l.shop_id, l.id, l.lot_no`), lots)
	w.same("random/S1 what is not the sum of its movements, or below 0", w.rows(`select format('%%s %%s %%s %%s', lot_id, status, m.qty, b.qty) from (select shop_id, lot_id, status, sum(qty_delta) as qty from stock.stock_movement group by 1, 2, 3) m
		full join stock.stock_balance b using (shop_id, lot_id, status) where coalesce(m.qty, 0) <> coalesce(b.qty, 0) or b.qty < 0`), nil)
	w.same("random/S2 the backorders", w.rows(`select format('%%s of %%s: open %%s, filled %%s, back %%s', b.id, b.qty, o.qty, (select coalesce(sum(-qty_delta / backorder_factor), 0) from stock.stock_movement m where m.backorder_id = b.id),
		(select coalesce(sum(d.qty), 0) from stock.backorder_drop d where d.backorder_id = b.id)) from stock.backorder b join stock.backorder_left o on o.backorder_id = b.id`), waits)
	w.same("random/S4 the bills, each once", w.rows(`select format('%%s device %%s %%s %%s', event_id, device_id, (sold_at at time zone 'Asia/Bangkok')::date, total) from sale.sale`), bills)
	w.same("random/S4 what of the bills waits for people", w.rows("select why from sale.sale_sent where why is not null union all select 'another one with this event' from sale.sale_other"), slices.Repeat([]string{"unreadable"}, w.unread))
	w.same("random/S3 the returns", w.rows("select format('bill %%s device %%s %%s', sale_id, device_id, amount) from sale.sale_return"), slices.Clone(w.returns))
	w.isRight = len(w.said)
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
		insert into catalog.product (organization_id, trade_name, kind, kind_by, kind_at, needs_pharmacist) select 1, 'ของสมมติ ' || n, 'household', 1, now(), false from generate_series(1, 3) n;
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 1, 'หน่วย1', 1, true), (1, 1, 'หน่วย10', 10, false), (1, 2, 'หน่วย1', 1, true), (1, 2, 'หน่วย12', 12, false), (1, 3, 'หน่วย1', 1, true); insert into catalog.shop_product (shop_id, product_id) select s.id, p.id from org.shop s, catalog.product p; insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_at, created_by) select s.id, u.id, 'retail', 1, 100 * u.factor, now() - interval '30 days', now() - interval '30 days', 1 from org.shop s, catalog.product_unit u`); err != nil {
		t.Fatal(err)
	}
	w.app = server.New("1.2.3", w.d.App, fstest.MapFS{}, nil)
	first, second := &branch{}, &branch{}
	for i, b := range []*branch{first, first, second} {
		w.tills = append(w.tills, &till{id: i + 1, token: strings.Repeat(string(rune('A'+i)), 43), branch: b})
		w.tills[i].series = w.post(w.tills[i], "bill-series", text(obj{"store": w.uuid(), "held": nil}), 200).said.Series
	}
	day := time.Now().In(time.FixedZone("", 7*60*60)).AddDate(0, 0, -9)
	w.at = time.Date(day.Year(), day.Month(), day.Day(), 12, 0, 0, 0, day.Location()) // so that midnight comes at the same event again
	kinds := []func(*till) bool{w.sale, w.sale, w.sale, w.sale, w.giveBack, w.giveBack, w.receive, w.voids, w.backorder, w.backorder, w.connect}
	for w.n = 1; w.n <= 1000; w.n++ {
		w.at = w.at.Add(time.Duration(1+w.IntN(12)) * time.Minute)
		for !one(w, kinds)(one(w, w.tills)) {
		}
		if w.n%50 == 0 {
			w.check()
		}
	}
	for _, t := range w.tills {
		w.connect(t)
	}
	w.check()
	t.Log(w.done)
	for _, kind := range strings.Split("sale,unreadable bill,broke off,two at once,sent again,late,return,whole return,void bill,return too much,receipt,filled by a receipt,void receipt,void receipt without its goods,fill,undo fill", ",") {
		if w.done[kind] == 0 {
			t.Errorf("random/S5 seed %d: never %s", w.seed, kind)
		}
	}
}
