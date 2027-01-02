package sale

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// Beside the owner (1), who sold every bill here: 3 may do the same, 4 does not see costs, 5 sees only their own bills, and 6 may not refund.
const closers = `insert into org.staff (organization_id, name, sales_scope) values (1, 'สมมติ สาม', 'all'), (1, 'สมมติ สี่', 'all'), (1, 'สมมติ ห้า', 'own'), (1, 'สมมติ หก', 'all');
	insert into org.staff_shop (shop_id, staff_id, role) values (1, 3, 'owner'), (1, 4, 'owner'), (1, 5, 'owner'), (1, 6, 'assistant');
	insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 4, 'view-cost', false);
	insert into org.staff_pin (organization_id, staff_id, hash, hint_salt, hint) select 1, n, '$argon2id$made-up', decode(repeat('00', 16), 'hex'), 0 from unnest(array[1, 3, 4, 5, 6]) n`

const why = "สมมติ ดูแล้ว"

// of is the viewer that the queue has for a member of staff.
func of(staff int64) viewer {
	return viewer{Actor: db.Actor{Shop: 1, Staff: staff}, seesCosts: staff != 4}
}

func withClosers(t *testing.T) shop {
	t.Helper()
	s := setup(t)
	s.receive(t, 1, 2, 500, new("2099-12-31"), new(int64(500*500))) // 5 baht for each
	s.run(t, closers)
	return s
}

// ref is that of the first entry.
func (s shop) ref(t *testing.T, staff int64) string {
	t.Helper()
	all := s.page(t, of(staff), nil).Entries
	if len(all) == 0 {
		t.Fatalf("nothing waits for %d", staff)
	}
	return all[0].Ref
}

// closes says who closed it and whether as a party, or the code of the refusal with whom it names.
func (s shop) closes(t *testing.T, staff int64, ref, reason string) (out string) {
	t.Helper()
	err := dbtest.Within(t, "the answer for who closes", func(ctx context.Context) error {
		is, err := s.closeEntry(ctx, of(staff).Actor, ref, reason)
		if err == nil {
			out = *is.By + " unknown"
			if is.IsByParty != nil {
				out = fmt.Sprint(*is.By, " ", *is.IsByParty)
			}
		}
		return err
	})
	if p, ok := errors.AsType[*problem.Problem](err); ok {
		_, who, _ := strings.Cut(p.Message, "ปิดไปแล้วโดย")
		return p.Code + who
	} else if err != nil {
		return err.Error()
	}
	return out
}

// wrong is a bill that says another total, so there is one reason to look at it.
func wrong(no int, lines ...Line) Bill {
	b := bill(no, lines...)
	b.Total = new(int64(1))
	b.Cash = paid(b.Total)
	return b
}

// cheap is a line for less than it cost, at the price of the shop.
func (s shop) cheap(t *testing.T) Line {
	t.Helper()
	s.run(t, "update catalog.product_price set price_satang = 400 where product_unit_id = 3")
	l := soaps(1, 400)
	l.From = "retail"
	return l
}

const (
	closings = "select concat_ws(' ', id, created_by, is_by_party, reason) from sale.queue_closing order by id"
	unmoved  = `select md5(concat((select json_agg(s order by id) from sale.sale s), (select json_agg(l order by id) from sale.sale_line l), (select json_agg(c order by id) from sale.sale_check c),
		(select json_agg(o order by id) from sale.sale_other o), (select json_agg(t order by id) from sale.sale_sent t)))`
)

func TestCloseAnEntry(t *testing.T) {
	s := withClosers(t)
	first := body(wrong(1, soaps(1, 1000)))
	s.send(t, 1, event(1), "1", first)
	s.send(t, 1, event(1), "1", strings.Replace(first, "1000", "7", 1))
	s.send(t, 1, "none", "2", "x")
	ref, held := s.page(t, of(3), nil).Entries[1].Ref, s.rows(t, unmoved)
	for _, reason := range []string{"", "  ", "-", strings.Repeat("ย", 201)} {
		equal(t, "BIL-01/S51 the reason "+reason, s.closes(t, 3, ref, reason), "invalid")
	}
	for staff, want := range map[int64]string{5: "own_bills_only", 6: "forbidden"} {
		equal(t, fmt.Sprint("BIL-01/S52 ", staff), s.closes(t, staff, ref, why), want)
	}
	s.run(t, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'refund', false)")
	equal(t, "BIL-01/S52 the right is gone since the queue was read", s.closes(t, 3, ref, why), "forbidden")
	s.run(t, "delete from org.staff_permission where staff_id = 3")
	if _, err := s.closeEntry(t.Context(), db.Actor{Shop: 2, Staff: 2}, ref, why); !errors.Is(err, errNoEntry) {
		t.Errorf("BIL-01/S52 another shop: %v", err)
	}
	equal(t, "BIL-01/S51 BIL-01/S52 nothing was closed", s.rows(t, closings)+s.entries(t, of(3)), "-1 +event_wrong, 1 total_other +other_content")

	equal(t, "BIL-01/S51", s.closes(t, 3, ref, " "+why+" "), "สมมติ สาม false")
	equal(t, "BIL-01/S51 it is gone, and the other one waits", s.entries(t, of(3)), "-1 +event_wrong")
	equal(t, "BIL-01/S51 who and why", s.rows(t, closings), "1 3 f "+why)
	equal(t, "BIL-01/S51 the trace", s.rows(t, "select concat_ws(' ', staff_id, action, change, after, reason) from platform.audit_log where entity like 'sale.%'"), `3 bill_queue.closed insert {"entry": "`+event(1)+`", "is_by_party": false}`)
	if Sentences[queueClosed] == "" {
		t.Error("BIL-01/S51 the trace has no words for it")
	}
	equal(t, "BIL-01/S54 sent again", s.closes(t, 3, ref, why), "สมมติ สาม false")
	equal(t, "BIL-01/S54 another reason, and another person", s.closes(t, 3, ref, "สมมติ อื่น")+", "+s.closes(t, 4, ref, why), "entry_closed สมมติ สาม, entry_closed สมมติ สาม")
	equal(t, "BIL-01/S54 once", s.rows(t, closings), "1 3 f "+why)

	for range 2 {
		s.send(t, 1, event(1), "1", first)
		s.send(t, 1, event(1), "1", strings.Replace(first, "1000", "7", 1))
	}
	equal(t, "BIL-01/S56 the same again does not wait again", s.entries(t, of(3)), "-1 +event_wrong")
	equal(t, "BIL-01/S51 BIL-01/S56 nothing else changed", s.rows(t, unmoved), held)
	s.send(t, 1, event(1), "1", strings.Replace(first, "1000", "8", 1))
	equal(t, "BIL-01/S56 only what is new, above what came before it", s.entries(t, of(3)), "1 +other_content, -1 +event_wrong")
	all := s.page(t, of(3), nil).Entries
	if was := all[0].LastClosing; was == nil || *was.By != "สมมติ สาม" || !was.At.Before(all[0].Since) || all[1].LastClosing != nil {
		t.Errorf("BIL-01/S56 when it was closed: %s", body(all))
	}
	equal(t, "BIL-01/S53 what was seen before the closing", s.closes(t, 3, ref, "สมมติ อื่น")+" "+s.closes(t, 4, ref, why), "entry_changed entry_changed")
	equal(t, "BIL-01/S54 sent again after more came", s.closes(t, 3, ref, why)+"|"+s.rows(t, closings)+"|"+s.entries(t, of(3)), "สมมติ สาม false|1 3 f "+why+"|1 +other_content, -1 +event_wrong")

	for _, sql := range []string{"update sale.queue_closing set reason = 'x'", "delete from sale.queue_closing", "update sale.queue_closed set closing_id = 1", "delete from sale.queue_closed"} {
		if err := dbtest.Exec(t, s.pool, sql); db.Violated(err) != "sale_stays" {
			t.Errorf("BIL-01/S56 %s: %v", sql, err)
		}
	}
	for column, name := range map[string]string{"check_id": "queue_closed_check_once", "other_id": "queue_closed_other_once"} {
		if err := dbtest.Exec(t, s.pool, "insert into sale.queue_closed (shop_id, closing_id, "+column+") select 1, 1, "+column+" from sale.queue_closed where "+column+" is not null"); db.Violated(err) != name {
			t.Errorf("BIL-01/S56 %s twice: %v", column, err)
		}
	}
	var seen string
	if err := dbtest.Read(t, s.db, branch, func(ctx context.Context, r db.Reader) error {
		return r.QueryRow(ctx, "select concat((select count(*) from sale.queue_closing), (select count(*) from sale.queue_closed), (select count(*) from sale.queue_thing))").Scan(&seen)
	}); err != nil || seen != "000" {
		t.Errorf("BIL-01/S56 another shop sees %s: %v", seen, err)
	}
}

func TestCloseOnlyWhatWasSeen(t *testing.T) {
	s := withClosers(t)
	changed := func(what, ref string) {
		t.Helper()
		equal(t, "BIL-01/S53 "+what, s.closes(t, 3, ref, why)+s.rows(t, closings), "entry_changed")
	}
	s.send(t, 1, event(1), "1", "x")
	sameTime := "alter table sale.sale_sent disable trigger keep; update sale.sale_sent set created_at = '2026-12-01Z'; alter table sale.sale_sent enable trigger keep"
	s.run(t, sameTime)
	ref := s.ref(t, 3)
	s.send(t, 2, event(1), "1", "y")
	s.run(t, sameTime)
	changed("more at the very same time", ref)

	if err := dbtest.Write(t, s.db, db.Actor{Shop: 1, Device: 1, Job: "send-bill"}, func(ctx context.Context, tx *db.Tx) error {
		row := saledb.AddSentParams{Why: new(Unreadable), Body: []byte("first, and saved last"), Parties: []int64{}}
		if err := row.Event.Scan(event(2)); err != nil {
			return err
		}
		err := saledb.New(tx).AddSent(ctx, row)
		s.send(t, 2, event(2), "2", "y")
		ref = s.ref(t, 3)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	changed("two at once", ref)

	s.send(t, 1, event(3), "3", "x")
	ref = s.ref(t, 3)
	s.send(t, 1, event(3), "3", body(bill(3, soaps(1, 1000))))
	changed("it is a bill now, with nothing wrong", ref)
	for _, ref := range []string{"", "x", "1.1", ref + ".1", "1.-1.1", strings.Repeat("1", 37) + ".1.1", "1.1." + strings.Repeat("9", 19)} {
		equal(t, "BIL-01/S53 "+ref, s.closes(t, 3, ref, why), "invalid")
	}
	s.send(t, 1, event(4), "4", "x")
	ref = s.ref(t, 3)
	s.closes(t, 3, ref, why)
	s.send(t, 1, event(4), "4", "y")
	equal(t, "BIL-01/S53 one was closed, and one waits again", s.closes(t, 3, ref, "สมมติ อื่น"), "entry_changed")
	s.send(t, 1, event(5), "5", "x")
	ref = s.ref(t, 3)
	was := s.closes(t, 3, ref, why)
	s.send(t, 1, event(5), "5", body(bill(5, soaps(1, 1000))))
	equal(t, "BIL-01/S54 sent again when it is a bill", was+", "+s.closes(t, 3, ref, why), "สมมติ สาม unknown, สมมติ สาม unknown")
	equal(t, "BIL-01/S53 none like that", s.closes(t, 3, event(99)+".0.1", why), "not_found")
}

func TestTwoCloseAtOnce(t *testing.T) {
	s := withClosers(t)
	s.send(t, 1, event(1), "1", "x")
	ref, got := s.ref(t, 3), ""
	if err := dbtest.Meanwhile(t, s.pool, `select pg_advisory_xact_lock(hashtextextended('sale.queue 1 `+event(1)+`', 0)); select set_config('pf.staff_id', '4', true), set_config('pf.shop_id', '1', true), set_config('pf.action', 'bill_queue.closed', true);
		insert into sale.queue_closing (entry, reason, is_by_party) values ('`+event(1)+`', 'สมมติ', false); insert into sale.queue_closed (closing_id, sent_id) values (1, 1)`, func() error {
		got = s.closes(t, 3, ref, why)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "BIL-01/S54 at once", got+"|"+s.rows(t, closings), "entry_closed สมมติ สี่|1 4 f สมมติ")
}

var times = regexp.MustCompile(`"20\d\d-[^"]*"`)

// What somebody who may not see costs gets is the same, letter by letter, as in a shop where nothing was sold below its cost.
func TestCloseSaysNothingOfCosts(t *testing.T) {
	said := map[bool]string{}
	for _, isBelow := range []bool{true, false} {
		s := withClosers(t)
		low := s.cheap(t)
		s.send(t, 1, event(1), "1", body(bill(1, low)))
		s.send(t, 1, event(2), "2", body(wrong(2, low)))
		s.asBefore(t)
		if !isBelow {
			s.run(t, "alter table sale.sale_check disable trigger keep; delete from sale.sale_check where why = 'below_cost'; alter table sale.sale_check enable trigger keep")
		}
		say := func(what string) { said[isBelow] += what + "\n" }
		see := func() { say(times.ReplaceAllString(body(s.page(t, of(4), nil)), "then")) }
		see()
		for things := range 3 {
			say(s.closes(t, 4, seen{event(1), 1, int64(things)}.String(), why)) // nothing else waits about this one
		}
		ref := s.ref(t, 4)
		say(ref + s.closes(t, 4, seen{event(2), 2, 2}.String(), why) + s.closes(t, 4, ref, why) + s.closes(t, 4, ref, why))
		see()
		if isBelow {
			equal(t, "BIL-01/S55 it waits for who may see costs", s.entries(t, of(3)), "2 1:below_cost, 1 1:below_cost")
			equal(t, "BIL-01/S55 who closes the rest", s.closes(t, 3, s.ref(t, 3), "สมมติ ต่ำกว่าทุน"), "สมมติ สาม false")
			equal(t, "BIL-01/S55 the other one waits", s.entries(t, of(3)), "1 1:below_cost")
		}
		say(s.closes(t, 4, ref, why) + s.closes(t, 4, ref, "สมมติ อื่น"))
		s.send(t, 1, event(2), "2", "x")
		see()
		say(s.closes(t, 4, ref, why) + s.closes(t, 4, s.ref(t, 4), why))
	}
	equal(t, "BIL-01/S55", said[true], said[false])
	if !strings.Contains(said[true], `"by":"สมมติ สี่"`) || strings.Contains(said[true], "สาม") || strings.Contains(said[true], "below") {
		t.Errorf("BIL-01/S55 %s", said[true])
	}
}

func TestWhoIsPartOfABill(t *testing.T) {
	s := withClosers(t)
	b := wrong(1, set(soaps(1, 1000), 900), soaps(1, 1000))
	gave(&b, 1, 3)
	b.Lines[1].Name = `","by":4,"overrideBy":4}`
	s.send(t, 1, event(1), "1", body(b))
	ref := s.ref(t, 3)
	equal(t, "BIL-01/S57 who sold it, and who set a price", s.closes(t, 1, ref, why)+" "+s.closes(t, 3, ref, why), "own_bill own_bill")
	b = off(wrong(2, soaps(1, 1000)), 10, 10)
	gave(&b, 3, 4)
	b.Total = new(int64(1))
	s.isUsedBy(t, 3)
	s.send(t, 1, event(2), "2", body(b))
	equal(t, "BIL-01/S57 who gave the discount", s.closes(t, 4, s.ref(t, 4), why), "own_bill")
	equal(t, "BIL-01/S57 somebody else", s.closes(t, 4, ref, why), "สมมติ สี่ false")

	s = withClosers(t)
	s.send(t, 1, event(1), "1", body(wrong(1, s.cheap(t))))
	s.asBefore(t)
	s.run(t, "update org.staff set active = false where id = 3")
	equal(t, "BIL-01/S57 4 can close the reason that is not about costs", s.closes(t, 1, s.ref(t, 1), why)+" "+s.closes(t, 4, s.ref(t, 4), why), "own_bill สมมติ สี่ false")
	equal(t, "BIL-01/S57 and nobody else sees the other", s.closes(t, 1, s.ref(t, 1), why)+"|"+s.entries(t, of(1)), "สมมติ เจ้าของ true|")
	equal(t, "BIL-01/S57 it is kept", s.rows(t, closings), "1 4 f "+why+", 2 1 t "+why)
}

func TestRoomAfterClosing(t *testing.T) {
	s := withClosers(t)
	good := body(bill(1, soaps(1, 1000)))
	s.send(t, 1, event(1), "1", good)
	s.send(t, 1, event(1), "1", strings.Replace(good, "1000", "7", 1)) // one in sale.sale_other
	s.send(t, 1, event(2), "2", "a")
	s.send(t, 1, event(2), "2", "b")
	for i := range mostKept - 3 {
		s.send(t, 1, event(3), "3", fmt.Sprint("x", i))
	}
	sends := func(device int64, text string) string { return s.send(t, device, event(4), "4", text) }
	equal(t, "BIL-01/S58 full", sends(1, "y0"), "bill_not_kept")
	all := s.page(t, of(3), nil).Entries // 3, 2 and 1
	equal(t, "BIL-01/S58 two of one event", s.closes(t, 3, all[1].Ref, why)+" "+sends(1, "y0")+sends(1, "y1")+" "+sends(1, "y2"), "สมมติ สาม unknown "+keptAnswer+keptAnswer+" bill_not_kept")
	equal(t, "BIL-01/S58 what differs from a bill", s.closes(t, 3, all[2].Ref, why)+" "+sends(1, "y2")+" "+sends(1, "y3"), "สมมติ สาม false "+keptAnswer+" bill_not_kept")
	for i := range mostKept {
		sends(2, fmt.Sprint("z", i))
	}
	s.send(t, 2, event(5), "5", "z")
	equal(t, "BIL-01/S58 another device is full by itself", sends(2, "z"), "bill_not_kept")
	equal(t, "BIL-01/S58 closing what only the first sent", s.closes(t, 3, s.page(t, of(3), nil).Entries[1].Ref, why)+" "+sends(1, "y4")+" "+sends(2, "z"), "สมมติ สาม unknown "+keptAnswer+" bill_not_kept")
}

func TestCountToClose(t *testing.T) {
	s := withClosers(t)
	counts := func(what, want string) {
		t.Helper()
		got := []string{}
		for _, staff := range []int64{1, 3, 4, 5, 6} {
			if err := dbtest.Read(t, s.db, of(staff).Actor, func(ctx context.Context, r db.Reader) error {
				n, err := CountToClose(ctx, r)
				got = append(got, fmt.Sprint(n))
				return err
			}); err != nil {
				t.Fatal(err)
			}
		}
		equal(t, "BIL-01/S59 "+what, strings.Join(got, " "), want)
	}
	counts("nothing", "0 0 0 0 0")
	low := s.cheap(t)
	s.send(t, 1, event(1), "1", body(bill(1, low)))
	s.send(t, 1, event(2), "2", body(wrong(2, low)))
	s.send(t, 1, event(3), "3", "x")
	s.send(t, 1, event(3), "3", "y")
	s.asBefore(t)
	counts("who sold them, who sees costs, who does not, who sees only their own bills, and who has no right", "1 3 2 0 0")
	ref := s.ref(t, 4) // of 3
	s.closes(t, 4, ref, why)
	counts("one less", "0 2 1 0 0")
	s.closes(t, 4, s.ref(t, 4), why)
	counts("only costs", "0 2 0 0 0")
	s.run(t, "update org.staff set active = false where id = 3")
	counts("nobody else sees costs", "2 0 0 0 0")
}

func TestPartyOfWhatIsNoBill(t *testing.T) {
	s := withClosers(t)
	by := func(seller int64) Bill { return with(bill(1, soaps(1, 1000)), func(b *Bill) { b.Seller = &seller }) }
	closed := func(what string, staff int64, want string) {
		t.Helper()
		equal(t, "BIL-01/S57 "+what, s.closes(t, staff, s.ref(t, staff), why), want)
	}
	s.send(t, 1, "none", "1", body(by(3)))
	closed("what never was a bill names its seller", 3, "own_bill")
	closed("and somebody else", 4, "สมมติ สี่ false")

	s.send(t, 1, event(1), "2", body(by(1)))
	s.send(t, 1, event(1), "2", body(by(3)))
	closed("the seller in the other content", 3, "own_bill")
	closed("neither of the two", 4, "สมมติ สี่ false")
	s.send(t, 1, event(1), "3", "x")
	closed("the seller in what was closed before", 3, "own_bill")
	closed("neither, and one cannot be read", 4, "สมมติ สี่ unknown")

	s.send(t, 1, event(2), "4", body(by(1)))
	s.send(t, 1, event(2), "4", strings.Replace(body(by(1)), `"seller":1`, `"seller":4,"more":1`, 1))
	closed("the seller where there is more than a bill has", 4, "own_bill")
	closed("the seller of the bill, of which nothing waits", 1, "own_bill")
	s.send(t, 1, event(2), "4", body(by(3)))
	s.send(t, 1, event(2), "4", "x")
	closed("all who could are parties, also when one cannot be read", 4, "สมมติ สี่ true")

	for i, one := range []struct{ sent, want string }{
		{"x", "สมมติ สาม unknown"}, {"null", "สมมติ สาม unknown"}, {`{"seller":"1","lines":[]}`, "สมมติ สาม unknown"}, {`{"seller":null,"lines":[]}`, "สมมติ สาม unknown"},
		{`{"seller":1}`, "สมมติ สาม unknown"}, {`{"seller":1,"lines":[]}`, "สมมติ สาม false"}, {`{"seller":1,"discount":{"satang":1},"lines":[]}`, "สมมติ สาม unknown"},
		{`{"seller":1,"discount":{"by":3},"lines":[]}`, "own_bill"}, {`{"seller":1,"lines":[7,{"override":1,"overrideBy":3}]}`, "own_bill"}, {`{"seller":1,"lines":[{"override":1}]}`, "สมมติ สาม unknown"},
		{`{"seller":1,"lines":[{"from":"override"}]}`, "สมมติ สาม unknown"}, {`{"seller":1,"lines":[{"from":"override","overrideBy":1}]}`, "สมมติ สาม unknown"},
		{`{"seller":1,"lines":[{"from":"override","overrideBy":3}]}`, "own_bill"}, {`{"seller":1,"lines":[{"from":"override","override":1,"overrideBy":1},{"from":"retail"}]}`, "สมมติ สาม false"},
	} {
		s.send(t, 1, event(i+10), "9", one.sent)
		closed("BIL-01/S67 "+one.sent, 3, one.want)
	}
	equal(t, "BIL-01/S57 BIL-01/S67 it is kept as not known", s.rows(t, "select count(*) from sale.queue_closing where is_by_party is null"), "10")
}

func TestOnlyWhoCanUnlockCanClose(t *testing.T) {
	s := setup(t)
	s.run(t, closers)
	s.run(t, "truncate org.staff_pin")
	s.send(t, 1, event(1), "1", body(wrong(1, soaps(1, 1000))))
	s.send(t, 1, event(2), "2", body(wrong(2, soaps(1, 1000))))
	equal(t, "BIL-01/S57 nobody else has a PIN", s.closes(t, 1, s.ref(t, 1), why), "สมมติ เจ้าของ true")
	s.run(t, "insert into org.staff_pin (organization_id, staff_id, hash, hint_salt, hint) values (1, 3, '$argon2id$made-up', decode(repeat('00', 16), 'hex'), 0)")
	equal(t, "BIL-01/S57 one of them has", s.closes(t, 1, s.ref(t, 1), why), "own_bill")
}

// What the pending work says is how many of the entries this person can close now, tried one by one.
func TestCountIsWhatCanBeClosed(t *testing.T) {
	s := withClosers(t)
	low, by := s.cheap(t), func(no int, seller int64) Bill {
		return with(wrong(no, soaps(1, 1000)), func(b *Bill) { b.Seller = &seller })
	}
	s.send(t, 1, event(1), "1", body(bill(1, low)))
	s.send(t, 1, event(2), "2", body(by(2, 1)))
	s.send(t, 1, event(2), "2", body(by(2, 3))) // another content, of another seller
	s.send(t, 1, "none", "3", body(by(3, 4)))
	s.send(t, 1, event(4), "4", "x")
	s.isUsedBy(t, 3)
	s.send(t, 1, event(4), "4", body(by(4, 3)))
	s.isUsedBy(t, 1)
	all := by(5, 1)
	all.Lines = []Line{set(soaps(1, 1000), 1), set(soaps(1, 1000), 1)}
	all.Lines[0].OverrideBy, all.Lines[1].OverrideBy = new(int64(3)), new(int64(4))
	s.send(t, 1, event(5), "5", body(all))
	s.send(t, 1, event(6), "6", "x")
	s.asBefore(t)
	s.closes(t, 3, s.ref(t, 3), why)
	s.isUsedBy(t, 4)
	s.send(t, 1, event(6), "6", strings.Replace(body(by(6, 4)), "{", `{"more":1,`, 1))
	s.asBefore(t)
	for _, one := range []struct{ staff, want int64 }{{5, 0}, {4, 3}, {1, 5}, {3, 1}} {
		counted, closed := int64(-1), int64(0)
		if err := dbtest.Read(t, s.db, of(one.staff).Actor, func(ctx context.Context, r db.Reader) (err error) {
			counted, err = CountToClose(ctx, r)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		for _, e := range s.page(t, of(one.staff), nil).Entries {
			if strings.Contains(s.closes(t, one.staff, e.Ref, why), " ") {
				closed++
			}
		}
		if counted != one.want || closed != one.want {
			t.Errorf("BIL-01/S59 %d hears of %d and closes %d, want %d", one.staff, counted, closed, one.want)
		}
	}
}

func (s shop) closedPage(t *testing.T, party, page string) (out saleapi.BillQueueClosedPage) {
	t.Helper()
	ask := saleapi.ListClosedBillQueueParams{}
	if party != "" {
		ask.Party = new(saleapi.BillQueueParty(party))
	}
	if page != "" {
		ask.Page = &page
	}
	out, err := s.closed(t.Context(), of(3), ask)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// closings is each of the first page as its bill and number, who closed it, whether as a party, what they typed and what it was about.
func (s shop) closings(t *testing.T, party string) string {
	t.Helper()
	all := []string{}
	for _, c := range s.closedPage(t, party, "").Closings {
		all = append(all, body([]any{c.BillId, c.No, c.By, c.IsByParty, c.Reason, c.Whys}))
	}
	return strings.Join(all, "\n")
}

func TestWhatWasClosed(t *testing.T) {
	s := withClosers(t)
	equal(t, "BIL-01/S330 nothing", body(s.closedPage(t, "", "")), `{"closings":[]}`)
	fine := body(bill(1, soaps(1, 1000)))
	both := strings.Replace(strings.Replace(fine, "{", `{"more":1,`, 1), "1000", "7", 1)
	s.send(t, 1, event(1), "1", body(wrong(1, soaps(1, 1000))))
	s.closes(t, 3, s.ref(t, 3), "สมมติ หนึ่ง")
	s.send(t, 1, event(1), "1", both) // it differs in what the server knows and in what it does not
	equal(t, "BIL-01/S331 the queue", s.entries(t, owner), "1 +other_content")
	s.closes(t, 4, s.ref(t, 4), "สมมติ สอง")
	s.send(t, 1, event(2), "2", `{"no":"MADE-UP-2","seller":`)
	s.closes(t, 3, s.ref(t, 3), "สมมติ สาม")
	s.send(t, 1, "none", "3", body(bill(3, soaps(1, 1000))))
	s.closes(t, 4, s.ref(t, 4), "สมมติ สี่")
	s.run(t, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'refund', false), (1, 4, 'refund', false)")
	s.send(t, 1, event(4), "4", body(wrong(4, soaps(1, 1000))))
	s.closes(t, 1, s.ref(t, 1), "สมมติ ห้า")
	s.run(t, "delete from org.staff_shop where staff_id = 4")
	first, second := bill(1).No, bill(4).No
	yes := `[3,"` + second + `","สมมติ เจ้าของ",true,"สมมติ ห้า",["total_other"]]`
	no := `[null,"` + bill(3).No + `",null,false,"สมมติ สี่",["event_wrong"]]`
	unknown := `[null,null,"สมมติ สาม",null,"สมมติ สาม",["unreadable"]]`
	again := `[1,"` + first + `",null,false,"สมมติ สอง",["other_content"]]`
	before := `[1,"` + first + `","สมมติ สาม",false,"สมมติ หนึ่ง",["total_other"]]`
	equal(t, "BIL-01/S330 BIL-01/S331 BIL-01/S333 each time, the last first", s.closings(t, ""), strings.Join([]string{yes, no, unknown, again, before}, "\n"))
	for party, want := range map[string]string{"yes": yes, "unknown": unknown, "no": strings.Join([]string{no, again, before}, "\n")} {
		equal(t, "BIL-01/S332 "+party, s.closings(t, party), want)
	}
	s.send(t, 1, event(2), "2", body(bill(2, soaps(1, 1000))))
	equal(t, "BIL-01/S333 it is a bill by now", s.closings(t, "unknown"), strings.Replace(unknown, "null,null", `4,"`+bill(2).No+`"`, 1))

	for _, page := range []string{"", "x", "-1", "1.1", strings.Repeat("1", 19)} {
		if _, err := s.closed(t.Context(), of(3), saleapi.ListClosedBillQueueParams{Page: &page}); err == nil {
			t.Errorf("BIL-01/S330 page %q", page)
		}
	}
}

// sales is so many bills, each with a reason that somebody may see who sees no costs.
const sales = `insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id) select 1, 1, gen_random_uuid(), 1, '{}', 'MADE-UP-' || n, 1 from generate_series(1, %d) n;
	insert into sale.sale_check (shop_id, sale_id, why) select 1, id, 'total_other' from sale.sale where bill_no like 'MADE-UP-%%'`

func TestPagesOfWhatWasClosed(t *testing.T) {
	s := withClosers(t)
	shut := func(from, to int) {
		s.run(t, fmt.Sprintf(`insert into sale.queue_closing (shop_id, entry, reason, is_by_party, created_by) select 1, s.event_id, 'สมมติ', case when s.id %% 2 = 0 then true end, 3 from sale.sale s where s.id between %d and %d order by s.id;
			insert into sale.queue_closed (shop_id, closing_id, check_id) select 1, q.id, c.id from sale.queue_closing q join sale.sale s on s.event_id::text = q.entry join sale.sale_check c on c.sale_id = s.id where s.id between %[1]d and %d`, from, to))
	}
	s.run(t, fmt.Sprintf(sales, 2*onPage+12))
	shut(1, 2*onPage+10)
	walk := func(party string, want int) {
		t.Helper()
		page, last, n := "", int64(1<<62), 0
		for {
			p := s.closedPage(t, party, page)
			for _, c := range p.Closings {
				if *c.BillId >= last || len(c.Whys) != 1 {
					t.Fatalf("BIL-01/S330 %v after bill %d", c, last)
				}
				last, n = *c.BillId, n+1
			}
			if p.Next == nil {
				break
			}
			if page = *p.Next; len(p.Closings) != onPage {
				t.Fatalf("BIL-01/S330 %d on a page that is not the last", len(p.Closings))
			}
			if n == onPage && party == "" {
				shut(2*onPage+11, 2*onPage+12) // somebody closes more meanwhile
			}
		}
		equal(t, "BIL-01/S330 BIL-01/S332 all of "+party, fmt.Sprint(n), fmt.Sprint(want))
	}
	walk("", 2*onPage+10)
	walk("yes", onPage+6)
	walk("no", 0)

	d, asked := &day{shop: s}, &counter{}
	d.traced(t, asked)
	asks := func(page string, want int) int {
		before := asked.n
		if n := len(d.closedPage(t, "", page).Closings); n != want {
			t.Fatalf("BIL-01/S338 %d closings", n)
		}
		return asked.n - before
	}
	asks("", onPage) // the first use of a connection may ask more
	if one, many := asks("2", 1), asks("", onPage); one != many {
		t.Errorf("BIL-01/S338 %d statements for one, and %d for a page", one, many)
	}
}
