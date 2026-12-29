package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// asks gives the series, or the code of the refusal. store: which one it is. held: empty for none.
func (s shop) asks(t *testing.T, who db.Actor, store byte, held string) (name string) {
	t.Helper()
	its := &held
	if held == "" {
		its = nil
	}
	err := dbtest.Within(t, "the series", func(ctx context.Context) (err error) {
		name, _, err = s.series(ctx, who, [16]byte{store}, its)
		return err
	})
	if p, ok := errors.AsType[*problem.Problem](err); ok {
		return p.Code
	} else if err != nil {
		return err.Error()
	}
	return name
}

func (s shop) run(t *testing.T, sql string) {
	t.Helper()
	if err := dbtest.Exec(t, s.pool, sql); err != nil {
		t.Fatal(err)
	}
}

// restored makes the database one that was restored from a backup with only these series of device 1, such as (1, 'A').
func (s shop) restored(t *testing.T, series string) {
	t.Helper()
	s.run(t, "truncate sale.bill_series")
	if series != "" {
		s.run(t, "insert into sale.bill_series (shop_id, device_id, n, name, store, epoch, created_by, created_at) select 1, 1, n, name, (lpad(to_hex(n), 2, '0') || repeat('0', 30))::uuid, 'the one before', 1, now() - interval '2 days' from (values "+series+") v (n, name)")
	}
}

func TestSeriesOfAStore(t *testing.T) {
	s := empty(t)
	for _, one := range []struct {
		what  string
		who   db.Actor
		store byte
		want  string
	}{
		{"the first", till, 1, "A"}, {"again", till, 1, "A"}, {"the second", till, 2, "A2"}, {"the third", till, 3, "A3"}, {"the first came back", till, 1, "A"},
		{"another device", second, 4, "B"}, {"another device with a key of the first", second, 1, "B2"}, {"another shop with that key", branch, 1, "A"}, {"and still", till, 1, "A"},
	} {
		equal(t, "OFF-01/S100 "+one.what, s.asks(t, one.who, one.store, ""), one.want)
	}
	const all = "select concat_ws(' ', shop_id, device_id, name, created_by) from sale.bill_series order by id"
	given := s.rows(t, all)
	equal(t, "OFF-01/S100 whose they are", given, "1 1 A 1, 1 1 A2 1, 1 1 A3 1, 1 2 B 1, 1 2 B2 1, 2 3 A 2")
	for _, sql := range []string{"update sale.bill_series set store = gen_random_uuid()", "delete from sale.bill_series"} {
		if err := dbtest.Exec(t, s.pool, sql); db.Violated(err) != "sale_stays" {
			t.Errorf("OFF-01/S100 %s: %v", sql, err)
		}
	}
	if err := dbtest.Read(t, s.db, branch, func(ctx context.Context, r db.Reader) error {
		var n int
		err := r.QueryRow(ctx, "select count(*) from sale.bill_series").Scan(&n)
		equal(t, "OFF-01/S100 another shop sees its own", fmt.Sprint(n), "1")
		return err
	}); err != nil {
		t.Error("OFF-01/S100 ", err)
	}
	s.run(t, "update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'x' where id = 1")
	equal(t, "OFF-01/S101 revoked after the guard let it in", s.asks(t, till, 1, "A")+" "+s.asks(t, till, 9, ""), "device_revoked device_revoked")
	equal(t, "OFF-01/S101 nothing is written", s.rows(t, all), given)
}

func TestIsLastSeries(t *testing.T) {
	s := setup(t)
	s.run(t, "truncate sale.bill_series")
	for i, one := range []struct {
		what  string
		who   db.Actor
		store byte
		held  string
		want  string
	}{
		{"the first", till, 1, "", "A true"}, {"again", till, 1, "A", "A true"}, {"another device", second, 2, "", "B true"}, {"after that", till, 1, "A", "A true"},
		{"another store of the device", till, 2, "", "A2 true"}, {"the first came back", till, 1, "A", "A false"}, {"and asks again", till, 1, "A", "A false"},
		{"without what it held", till, 1, "", "A false"}, {"the last one again", till, 2, "A2", "A2 true"}, {"a new key", till, 3, "", "A3 true"}, {"the one before", till, 2, "A2", "A2 false"},
	} {
		held := &one.held
		if one.held == "" {
			held = nil
		}
		name, isLast, err := s.series(t.Context(), one.who, [16]byte{one.store}, held)
		if err != nil {
			t.Fatal(err)
		}
		equal(t, "OFF-01/S120 "+one.what, fmt.Sprint(name, " ", isLast), one.want)
		b := bill(1, soaps(1, 1000))
		b.No = fmt.Sprintf("RX-2569-12-%s-%06d", name, i+1)
		s.sendIn(t, one.who.Device, event(i+1), name, fmt.Sprint(i+1), body(b))
		looked := s.rows(t, "select count(*)::text from sale.sale_check c join sale.sale s on s.id = c.sale_id where c.why = 'series_replaced' and s.event_id = '"+event(i+1)+"'")
		equal(t, "OFF-01/S120 the bill after "+one.what, fmt.Sprint(looked == "0"), fmt.Sprint(isLast))
	}
}

func TestSeriesAtOnce(t *testing.T) {
	for _, one := range []struct {
		what   string
		stores [2]byte
		want   string
	}{{"the same store", [2]byte{1, 1}, "A"}, {"two stores", [2]byte{1, 2}, "A, A2"}} {
		s, answers := empty(t), make(chan string, 2)
		if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
			// What makes a series waits here, after it looked for one that is there already.
			if _, err := tx.Exec(ctx, "insert into sale.bill_series (n, name, store) values (1, 'A', gen_random_uuid())"); err != nil {
				return err
			}
			for _, store := range one.stores {
				go func() { answers <- s.asks(t, till, store, "") }()
			}
			for range 1000 {
				if s.rows(t, "select count(distinct l.pid)::text from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()") == "2" {
					return errGone
				}
				time.Sleep(10 * time.Millisecond)
			}
			return errors.New("the two do not wait")
		}); !errors.Is(err, errGone) {
			t.Fatal("OFF-01/S100 ", err)
		}
		for range one.stores {
			if got := soon.From(t, one.what, answers); !strings.HasPrefix(got, "A") {
				t.Errorf("OFF-01/S100 %s at once: %s", one.what, got)
			}
		}
		equal(t, "OFF-01/S100 at once, "+one.what, s.rows(t, "select name from sale.bill_series order by n"), one.want)
	}
}

var errGone = errors.New("the first one is undone")

func TestSeriesAfterARestore(t *testing.T) {
	s := setup(t)
	for _, one := range []struct {
		what, known string
		before      func()
		store       byte
		held, want  string
	}{
		{"none is known", "", nil, 5, "A", "A"},
		{"it is free", "(1, 'A')", nil, 5, "A3", "A3"},
		{"it has an older one there", "(1, 'A')", nil, 1, "A3", "A3"},
		{"it is the store's", "(1, 'A'), (2, 'A2')", nil, 2, "A2", "A2"},
		{"it is of another store", "(1, 'A'), (2, 'A2')", nil, 5, "A2", "A13"},
		{"of another device", "(1, 'A')", nil, 5, "B", "A12"},
		{"of a device whose code begins the same", "(1, 'A')", nil, 5, "AA2", "A12"},
		{"no name, with a zero", "(1, 'A')", nil, 5, "A02", "A12"},
		{"no name, the first with its number", "(1, 'A')", nil, 5, "A1", "A12"},
		{"no name, below", "(1, 'A')", nil, 5, "A-2", "A12"},
		{"the farthest", "(1, 'A')", nil, 5, "A101", "A101"},
		{"too far to be true", "(1, 'A')", nil, 5, "A102", "A12"},
		{"no name, very far", "(1, 'A')", nil, 5, "A99999999999", "A12"},
		{"no name, a store that has one", "(1, 'A')", nil, 1, "x", "A"},
		{"a bill came with it", "(1, 'A')", func() { s.sendIn(t, 1, event(1), "", "1", inSeries("A2")) }, 5, "A2", "A12"},
		{"nobody could read what came with it", "(1, 'A')", func() { s.sendIn(t, 1, event(2), "A14", "1", "x") }, 5, "A14", "A15"},
		{"BIL-03/S38 a return came with it", "(1, 'A')", func() { s.placed(t, "A16", 1) }, 5, "A16", "A17"},
	} {
		s.restored(t, one.known)
		if one.before != nil {
			one.before()
		}
		for range 2 {
			equal(t, "OFF-01/S102 "+one.what, s.asks(t, till, one.store, one.held), one.want)
		}
	}

	s = setup(t)
	s.restored(t, "(1, 'A'), (2, 'A2')") // and it gave A3 after that backup
	equal(t, "OFF-01/S103 a new store comes first", s.asks(t, till, 7, ""), "A13")
	equal(t, "OFF-01/S103 the next one", s.asks(t, till, 8, ""), "A14")
	equal(t, "OFF-01/S102 OFF-01/S103 the one before comes back", s.asks(t, till, 5, "A3"), "A3")
	equal(t, "OFF-01/S103 a new one after that", s.asks(t, till, 9, ""), "A15")
	s.sendIn(t, 1, event(1), "", "1", inSeries("A20"))
	equal(t, "OFF-01/S103 after one that is in a bill", s.asks(t, till, 10, ""), "A21")
	s.sendIn(t, 1, event(2), "A30", "1", "x")
	equal(t, "OFF-01/S103 after one that is in what nobody could read", s.asks(t, till, 11, ""), "A31")
	s.sendIn(t, 1, event(3), "A9999", "2", "x")
	s.sendIn(t, 1, event(4), "A๙๙", "3", inSeries("A9999"))
	equal(t, "OFF-01/S103 after what cannot be true", s.asks(t, till, 12, ""), "A32")
}

// A copy of a database is what one that was restored is.
func TestFirstSeriesAfterARestore(t *testing.T) {
	d := dbtest.New(t)
	of := func(d dbtest.DB) shop {
		at := db.New(d.App)
		return shop{New(at, stock.New(at)), at, d.Owner, d.App}
	}
	s := of(d)
	s.run(t, people)
	s.run(t, "update org.device set epoch = '"+s.set(t, till).Epoch+"' where code = 'A'")
	copied := of(dbtest.Copy(t, d))
	copied.run(t, "delete from org.device where code = 'B'; insert into org.device (shop_id, code, name, created_by, epoch) values (1, 'B', 'เครื่องใหม่', 1, '"+copied.set(t, till).Epoch+"')")
	fresh := db.Actor{Shop: 1, Staff: 1, Device: 4}
	equal(t, "OFF-01/S103 no series was in the backup", copied.asks(t, till, 1, "")+" "+copied.asks(t, till, 2, "")+" "+copied.asks(t, till, 3, "A")+" "+copied.asks(t, till, 4, ""), "A11 A12 A A13")
	equal(t, "OFF-01/S103 a device that has the code of one that is lost", copied.asks(t, fresh, 1, ""), "B11")
	equal(t, "OFF-01/S100 nothing was restored", s.asks(t, till, 1, "")+" "+s.asks(t, till, 2, ""), "A A2")
}

func TestTooManySeries(t *testing.T) {
	s := empty(t)
	for i := range mostSeries {
		s.asks(t, till, byte(i+1), "")
	}
	equal(t, "OFF-01/S104 one more", s.asks(t, till, 99, ""), "series_used_up")
	equal(t, "OFF-01/S104 one more that says it has one", s.asks(t, till, 99, "A50"), "series_used_up")
	equal(t, "OFF-01/S104 a store that has one", s.asks(t, till, 1, ""), "A")
	equal(t, "OFF-01/S104 another device", s.asks(t, second, 99, ""), "B")
	_, _, err := s.series(t.Context(), till, [16]byte{99}, nil)
	if p, ok := errors.AsType[*problem.Problem](err); !ok || !strings.Contains(p.Message, "ราว 24 ชั่วโมง") || !strings.Contains(p.Message, "เครื่องอื่น") {
		t.Errorf("OFF-01/S104 it does not say what to do: %v", p)
	}
	s.run(t, "alter table sale.bill_series disable trigger keep; update sale.bill_series set created_at = created_at - interval '24 hours' where n = 1; alter table sale.bill_series enable trigger keep")
	equal(t, "OFF-01/S104 a day after the first", s.asks(t, till, 99, ""), "A11")
	equal(t, "OFF-01/S104 and only one", s.asks(t, till, 98, ""), "series_used_up")
}

// given makes all series older.
func (s shop) given(t *testing.T, ago time.Duration) {
	t.Helper()
	s.run(t, fmt.Sprintf("alter table sale.bill_series disable trigger keep; update sale.bill_series set created_at = created_at - interval '%d seconds'; alter table sale.bill_series enable trigger keep", int(ago.Seconds())))
}

func inSeries(name string) string {
	b := bill(1, soaps(1, 1000))
	b.No = "RX-2569-12-" + name + "-000001"
	return body(b)
}

func TestBillsOfASeries(t *testing.T) {
	s, now := setup(t), time.Now()
	s.run(t, "truncate sale.bill_series")
	s.receive(t, 1, 2, 100, new("2099-12-31"), nil)
	s.asks(t, till, 1, "")
	s.asks(t, second, 1, "")
	s.given(t, 12*time.Hour)
	asks := func(store byte, held, want string) func() {
		return func() { equal(t, "OFF-01/S108 the series", s.asks(t, till, store, held), want) }
	}
	why := func(i int) string {
		return s.rows(t, "select c.why from sale.sale_check c join sale.sale s on s.id = c.sale_id where c.why ~ '^(seq|series|sold)' and s.event_id = '"+event(i)+"' order by c.id")
	}
	type sent struct {
		what, series, no string
		seq              int
		ago              time.Duration
		want             string
		first            func() // before the bill comes
	}
	bills := []sent{
		{"OFF-01/S105 the first series", "A", "A", 1, 9 * time.Hour, "", nil},
		{"OFF-01/S105 a later one of it", "A", "A", 5, 5 * time.Hour, "", nil},
		{"OFF-01/S105 a new series begins", "A2", "A2", 1, 3 * time.Hour, "", func() { asks(2, "", "A2")(); s.given(t, 270*time.Minute) }},
		{"OFF-01/S105 and goes on", "A2", "A2", 2, 2 * time.Hour, "", nil},
		{"OFF-01/S105 OFF-01/S108 one of the first that had to wait", "A", "A", 2, 8 * time.Hour, "series_replaced, sold_before_other_series", nil},
		{"OFF-01/S105 the same number in order in one series", "A2", "A2", 2, 2 * time.Hour, "seq_used", nil},
		{"OFF-01/S105 backwards in one series", "A2", "A2", 3, 4 * time.Hour, "sold_backwards", nil},
		{"OFF-01/S106 a series that nobody has", "A7", "A7", 1, time.Hour, "series_unknown", nil},
		{"OFF-01/S106 of another device", "B", "B", 1, time.Hour, "series_unknown", nil},
		{"OFF-01/S106 too long", strings.Repeat("ก", 200), "A", 1, time.Hour, "series_unknown, series_other", nil},
		{"OFF-01/S106 no text", "A\x00\xff", "A", 1, time.Hour, "series_unknown, series_other", nil},
		{"OFF-01/S106 the number is of another", "A2", "A", 6, time.Hour, "series_other", nil},
		{"OFF-01/S106 it is no number", "A2", "x-A2", 7, time.Hour, "series_other", nil},
		{"OFF-01/S106 it does not say one", "", "A2", 1, 7 * time.Hour, "series_missing", nil},
		{"OFF-01/S106 nor this one", "", "A", 2, 6 * time.Hour, "series_missing", nil},
		{"OFF-01/S107 sold before the series was given", "A8", "A8", 1, 6 * time.Minute, "sold_before_series", asks(3, "", "A8")},
		{"OFF-01/S107 a clock that is a little slow", "A8", "A8", 2, 4 * time.Minute, "", nil},
		{"OFF-01/S107 the store says that it had it before", "A9", "A9", 7, 8 * time.Hour, "sold_before_other_series, sold_before_series", asks(4, "A9", "A9")},
		{"OFF-01/S107 and goes on with it", "A9", "A9", 8, 0, "", nil},
		{"OFF-01/S108 a store asks again and gets what it had", "A8", "A8", 3, 0, "series_replaced", asks(3, "A8", "A8")},
		{"OFF-01/S108 and the last one is still the last", "A9", "A9", 9, 0, "", asks(1, "", "A")},
		{"OFF-01/S108 also with a time that cannot be right", "A8", "A8", 4, -time.Hour, "sold_at_wrong, series_replaced", nil},
		{"OFF-01/S108 restored with the last one in the backup", "A2", "A2", 8, 0, "", func() { s.restored(t, "(1, 'A'), (2, 'A2')") }},
		{"OFF-01/S108 restored without the one that a store has", "A20", "A20", 1, 0, "", asks(5, "A20", "A20")},
	}
	text := func(i int) string {
		b, one := bill(1, soaps(1, 1000)), bills[i]
		b.No, b.SoldAt = fmt.Sprintf("RX-2569-12-%s-%06d", one.no, i+1), now.Add(-one.ago).Format(time.RFC3339)
		return body(b)
	}
	for i, one := range bills {
		if one.first != nil {
			one.first()
		}
		if got := s.sendIn(t, 1, event(i+1), one.series, fmt.Sprint(one.seq), text(i)); !strings.HasPrefix(got, `{"result":"recorded"`) {
			t.Errorf("%s: %s", one.what, got)
		}
		equal(t, one.what, why(i+1), one.want)
	}
	equal(t, "OFF-01/S106 OFF-01/S108 the stock", s.rows(t, left), "1 76")

	// The first two had nothing to look at when they came, and their series was the last one.
	for i := range 2 {
		var got Sent
		if err := json.Unmarshal([]byte(s.sendIn(t, 1, event(i+1), "A", fmt.Sprint(bills[i].seq), text(i))), &got); err != nil {
			t.Fatal(err)
		}
		equal(t, "OFF-01/S108 the same bill again", fmt.Sprint(got.Result, " ", why(i+1)), "same ")
	}
	equal(t, "OFF-01/S108 the stock after that", s.rows(t, left), "1 76")
}

func TestSoldBeforeAnotherSeries(t *testing.T) {
	s, now := setup(t), time.Now()
	s.receive(t, 1, 2, 100, new("2099-12-31"), nil)
	s.run(t, "truncate sale.bill_series; insert into sale.bill_series (shop_id, device_id, n, name, store, created_at) select 1, d, n, concat(chr(64 + d), nullif(n, 1)), gen_random_uuid(), now() - interval '20 hours' from generate_series(1, 2) d, generate_series(1, 2) n")
	s.run(t, "insert into sale.sale_sent (shop_id, device_id, series, device_seq, event_id, why, body) values (1, 1, 'A', 50, '"+event(9)+"', 'failed', 'x')")
	for i, one := range []struct {
		what, series string
		device       int64
		seq          int
		ago          time.Duration
		want         string
	}{
		{"the only series", "A2", 1, 5, 2 * time.Hour, ""},
		{"it had to wait", "A2", 1, 4, 5 * time.Hour, ""},
		{"another device", "B2", 2, 1, 6 * time.Hour, ""},
		{"another series, long before", "A", 1, 1, 3 * time.Hour, "sold_before_other_series"},
		{"a little before", "A", 1, 2, 2*time.Hour + 4*time.Minute, ""},
		{"after it", "A", 1, 3, time.Hour, ""},
		{"a time that cannot be right", "A", 1, 4, -time.Hour, "sold_at_wrong"},
		{"after the last one that can be right", "A2", 1, 6, 50 * time.Minute, ""},
		{"it failed in the other series before", "A2", 1, 8, 10 * time.Minute, ""},
		{"before that one, which is of this series", "A2", 1, 7, 30 * time.Minute, ""},
	} {
		b := bill(i+1, soaps(1, 1000))
		b.No, b.SoldAt = fmt.Sprintf("RX-2569-12-%s-%06d", one.series, i+1), now.Add(-one.ago).Format(time.RFC3339)
		var first, second Sent
		for _, out := range []*Sent{&first, &second} {
			if err := json.Unmarshal([]byte(s.sendIn(t, one.device, event(i+1), one.series, fmt.Sprint(one.seq), body(b))), out); err != nil {
				t.Fatal(err)
			}
		}
		why := "select why from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id = '" + event(i+1) + "' and why like 'sold%' order by c.id"
		equal(t, "BIL-01/S44 "+one.what, first.Result+" "+s.rows(t, why), "recorded "+one.want)
		equal(t, "BIL-01/S44 again, "+one.what, fmt.Sprint(second.Result, second.Checks), fmt.Sprint("same", first.Checks))
	}
	equal(t, "BIL-01/S44 the stock", s.rows(t, left), "1 90")
}
