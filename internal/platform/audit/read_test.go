package audit_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// What the reader of these tests may show. Of a box not the time, and nothing at all of stock.shop.
var show = audit.List{
	Tables:  map[string][]string{"stock.box": {"name", "qty", "pin"}, "stock.item": {"box_id"}, "stock.quiet": {}, "stock.card": {}, "sale.sale_return": {"returned_by"}},
	Actions: []string{"box.changed", "box.seen", "quiet.added"},
}

func read(t *testing.T, d *db.DB, who db.Actor, list audit.List, q audit.Question) (all []audit.Save, next string, err error) {
	t.Helper()
	err = d.Read(t.Context(), who, func(ctx context.Context, r db.Reader) error {
		all, next, err = audit.OfShop(ctx, r, list, q)
		return err
	})
	return all, next, err
}

// told is one line for each save: its entries as "change table id".
func told(t *testing.T, d *db.DB, who db.Actor, list audit.List, q audit.Question) []string {
	t.Helper()
	all, _, err := read(t, d, who, list, q)
	if err != nil {
		t.Fatal(err)
	}
	lines := []string{}
	for _, save := range all {
		var line []string
		for _, e := range save.Entries {
			line = append(line, strings.TrimSpace(fmt.Sprintf("%s %s %d", e.Change, e.Table, e.ID)))
		}
		lines = append(lines, strings.Join(line, ", "))
	}
	return lines
}

func wants(t *testing.T, scenario string, got []string, want ...string) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Errorf("%s got %q, want %q", scenario, got, want)
	}
}

func TestReadSaves(t *testing.T) {
	d, _ := setup(t)
	if err := change(t, d, one, "box.changed", "made up", "update stock.box set name = 'new', qty = null, at = null, pin = 'y' where id = 1", "delete from stock.box where id = 2"); err != nil {
		t.Fatal(err)
	}
	if err := change(t, d, db.Actor{Shop: 1, Job: "expiry"}, "", "", "select platform.trace_event('box.seen', null, null, null)"); err != nil {
		t.Fatal(err)
	}
	all, next, err := read(t, d, one, show, audit.Question{})
	if err != nil || next != "" || len(all) != 2 {
		t.Fatalf("SYS-06/S24 %v %q %v", all, next, err)
	}
	if s := all[0]; s.Staff != 0 || s.Device != 0 || len(s.Entries) != 1 || s.Entries[0].Change != "event" || s.Entries[0].Table != "" || time.Since(s.At) > time.Hour {
		t.Errorf("SYS-06/S24 of the system: %+v", s)
	}
	got, _ := json.Marshal(all[1].Entries)
	if s := all[1]; s.Staff != 7 || s.Device != 4 || s.MoreRows != 0 || string(got) != `[{"Action":"box.changed","Reason":"made up","Change":"update","Table":"stock.box","ID":1,"Before":{"at":"2026-12-25T00:00:00+00:00","name":"old","qty":"5"},"After":{"at":null,"name":"new","qty":null},"Other":["pin"]},`+
		`{"Action":"box.changed","Reason":"made up","Change":"delete","Table":"stock.box","ID":2,"Before":{"at":null,"name":"other","qty":"5"},"After":{},"Other":[]},`+
		`{"Action":"box.changed","Reason":"made up","Change":"delete","Table":"stock.item","ID":11,"Before":{"box_id":"2"},"After":{},"Other":[]},`+
		`{"Action":"box.changed","Reason":"made up","Change":"delete","Table":"stock.item","ID":12,"Before":{"box_id":"2"},"After":{},"Other":[]}]` {
		t.Errorf("SYS-06/S24 of a person: %+v\n%s", s, got)
	}
}

func TestReadOnlyThisShop(t *testing.T) {
	d, pools := setup(t)
	exec(t, pools.Owner, `grant insert on stock.quiet to pharmaflow_app;
		create table payroll.wage (legal_entity_id bigint, id bigint); create trigger trace after insert or update or delete on payroll.wage for each row execute function platform.trace();
		grant usage on schema payroll to pharmaflow_app; grant insert on payroll.wage to pharmaflow_app`)
	list := show
	list.Tables = map[string][]string{"stock.quiet": {}, "stock.card": {}, "stock.kind": {}, "payroll.wage": {}, "stock.box": {"name"}}
	quiet := func(shop, id int) string { return fmt.Sprintf("insert into stock.quiet values (%d, %d)", shop, id) }
	save := func(who db.Actor, action string, sql ...string) {
		t.Helper()
		if err := change(t, d, who, action, "", sql...); err != nil {
			t.Fatal(err)
		}
	}
	two, three := db.Actor{Shop: 2, Staff: 7}, db.Actor{Shop: 3, Staff: 7}
	save(one, "quiet.added", quiet(1, 1), quiet(2, 2), "insert into stock.card values (1, 3, 'x')", "insert into stock.kind values (1, 4, 'x')")
	save(two, "quiet.added", quiet(2, 5))
	save(three, "quiet.added", quiet(3, 6))
	save(one, "quiet.added", "insert into stock.card values (1, 7, 'x')", "insert into stock.kind values (1, 8, 'x')")
	wants(t, "SYS-06/S26 shop 1", told(t, d, one, list, audit.Question{}), "insert stock.quiet 1")
	wants(t, "SYS-06/S26 shop 2", told(t, d, two, list, audit.Question{}), "insert stock.quiet 5", "insert stock.quiet 2")
	wants(t, "SYS-06/S26 shop 3", told(t, d, three, list, audit.Question{}), "insert stock.quiet 6")
	const direct = `select count(*) from platform.shop_trace('{"stock.quiet": []}', '{quiet.added}', null, null, null, null, null, 0, 100)`
	var n int
	if err := pools.App.QueryRow(t.Context(), direct).Scan(&n); err != nil || n != 0 {
		t.Errorf("SYS-06/S26 without a shop: %d %v", n, err)
	}

	save(one, "quiet.added", quiet(1, 11), "insert into stock.shop values (1, 1)")                 // a table that is not in the list
	save(one, "quiet.added", quiet(1, 12), "insert into stock.shop values (2, 1)")                 // in a row of another shop
	save(one, "quiet.added", quiet(1, 13), "insert into payroll.wage values (1, 1)")               // the list has it, and that does not help
	save(one, "quiet.moved", quiet(1, 14))                                                         // an action that is not in the list
	save(one, "quiet.added", quiet(1, 15), "select platform.trace_event('x.y', null, null, null)") // in an event
	wants(t, "SYS-06/S27", told(t, d, one, list, audit.Question{}), "insert stock.quiet 1")
	wants(t, "SYS-06/S27 an empty list", told(t, d, one, audit.List{}, audit.Question{}))

	save(one, "box.changed", "update stock.box set at = null, pin = 'z' where id = 1")
	wants(t, "SYS-06/S28", told(t, d, one, list, audit.Question{}), "insert stock.quiet 1")
	save(one, "box.changed", "update stock.box set pin = 'z' where id = 2", "update stock.box set name = 'z', pin = 'x' where id = 1")
	wants(t, "SYS-06/S28", told(t, d, one, list, audit.Question{}), "update stock.box 1", "insert stock.quiet 1")

	exec(t, pools.Owner, "update platform.audit_log set write_id = null where entity = 'stock.quiet'")
	wants(t, "SYS-06/S30", told(t, d, one, list, audit.Question{}), "update stock.box 1")
}

func TestPagesAndFilters(t *testing.T) {
	d, pools := setup(t)
	// Boxes 1 to 100, five at each moment, with a second row each. Person 8 did every tenth.
	exec(t, pools.Owner, `do $$ begin for i in 1..100 loop
		insert into platform.audit_log (organization_id, legal_entity_id, shop_id, staff_id, action, change, entity, entity_id, created_at, write_id)
		select 1, 1, 1, case when i % 10 = 0 then 8 else 7 end, 'quiet.added', 'insert', e, i, '2026-12-01 00:00+00'::timestamptz + (i - 1) / 5 * interval '1 microsecond', 1000 + i
			from unnest(array['stock.quiet', case when i % 25 = 0 then 'stock.item' else 'stock.box' end]) e; end loop; end $$`)
	var ids []int64
	page := ""
	for pages := 0; ; pages++ {
		all, next, err := read(t, d, one, show, audit.Question{Page: page})
		if err != nil || pages > 4 {
			t.Fatal(err, pages)
		}
		for _, s := range all {
			if len(s.Entries) == 2 && s.Entries[0].ID < 101 {
				ids = append(ids, s.Entries[0].ID)
			}
		}
		if page = next; page == "" {
			break
		}
		if n, ok := strings.CutPrefix(page, fmt.Sprint(all[len(all)-1].At.UnixMicro())+"-"); !ok || n < "1" || n > "5" {
			t.Errorf("SYS-06/S31 it tells more than the time: %q", page)
		}
		if err := change(t, d, one, "quiet.added", "", "insert into stock.quiet values (1, 101)"); err != nil { // while somebody reads
			t.Fatal(err)
		}
	}
	slices.Reverse(ids)
	if len(ids) != 100 || !slices.IsSorted(ids) || len(slices.Compact(ids)) != 100 {
		t.Errorf("SYS-06/S31 got %v", ids)
	}
	for _, wrong := range []string{"x", "1", "-1-2", "1-2-3", "1-1 or true", "99999999999999999999-1", "1-9999999999"} {
		if _, _, err := read(t, d, one, show, audit.Question{Page: wrong}); !errors.Is(err, audit.ErrPage) {
			t.Errorf("SYS-06/S31 %q: %v", wrong, err)
		}
	}

	at := func(micro int) *time.Time { v := time.Date(2026, 12, 1, 0, 0, 0, micro*1000, time.UTC); return &v }
	of := func(id int64) *int64 { return &id }
	both := func(i int) string { return fmt.Sprintf("insert stock.quiet %d, insert stock.box %d", i, i) }
	wants(t, "SYS-06/S32 time", told(t, d, one, show, audit.Question{Since: at(1), Until: at(2)}), both(10), both(9), both(8), both(7), both(6))
	wants(t, "SYS-06/S32 a person", told(t, d, one, show, audit.Question{Until: at(6), Staff: of(8)}), both(30), both(20), both(10))
	wants(t, "SYS-06/S32 nobody", told(t, d, one, show, audit.Question{Staff: of(9)}))
	wants(t, "SYS-06/S32 a thing", told(t, d, one, show, audit.Question{Tables: []string{"stock.item"}, Until: at(10)}), "insert stock.quiet 50, insert stock.item 50", "insert stock.quiet 25, insert stock.item 25")
}

// More saves of exactly one moment than a page holds: the time alone does not say where the next page begins.
func TestPagesOfOneMoment(t *testing.T) {
	d, pools := setup(t)
	exec(t, pools.Owner, `insert into platform.audit_log (organization_id, legal_entity_id, shop_id, staff_id, action, change, entity, entity_id, created_at, write_id)
		select 1, 1, 1, 7, 'quiet.added', 'insert', 'stock.quiet', i, '2026-12-01 00:00+00', 1000 + i from generate_series(1, 70) i`)
	var ids []int64
	var sizes []int
	for page := ""; len(sizes) == 0 || page != ""; {
		all, next, err := read(t, d, one, show, audit.Question{Page: page})
		if err != nil || len(sizes) > 3 {
			t.Fatal(err, sizes)
		}
		for _, s := range all {
			ids = append(ids, s.Entries[0].ID)
		}
		page, sizes = next, append(sizes, len(all))
	}
	slices.Sort(ids)
	if !slices.Equal(sizes, []int{30, 30, 10}) || len(slices.Compact(ids)) != 70 {
		t.Errorf("SYS-06/S31 pages of %v, saves %v", sizes, ids)
	}
}

func TestWhatSomebodyGaveBackAlone(t *testing.T) {
	d, pools := setup(t)
	// Save n is of minute n. By a job: 1 and 4 to 39 of person 8, 2 of 9, and 3 of 8 in shop 2. Then what 8 did with the server: 40, and 41, which names them too.
	exec(t, pools.Owner, `insert into platform.audit_log (organization_id, legal_entity_id, shop_id, staff_id, job, action, change, entity, entity_id, after, created_at, write_id)
		select 1, 1, case when i = 3 then 2 else 1 end, case when i >= 40 then 8 end, case when i < 40 then 'made-up' end, 'quiet.added', 'insert', 'sale.sale_return', i, jsonb_build_object('returned_by', case i when 2 then 9 when 40 then null else 8 end),
			'2026-12-01'::timestamptz + i * interval '1 minute', 1000 + i from generate_series(1, 41) i`)
	eight, nine := int64(8), int64(9)
	var got []int64
	for page, pages := "", 0; pages == 0 || page != ""; pages++ {
		all, next, err := read(t, d, one, show, audit.Question{Staff: &eight, Page: page})
		if err != nil || pages > 1 {
			t.Fatal(err, pages)
		}
		for _, s := range all {
			got = append(got, s.Entries[0].ID)
		}
		page = next
	}
	if want := "41 40 39 38 37"; !strings.HasPrefix(strings.Trim(fmt.Sprint(got), "[]"), want) || len(got) != 39 || got[37] != 4 || got[38] != 1 {
		t.Errorf("BIL-03/S90 each once, in order, over two pages: %v", got)
	}
	wants(t, "BIL-03/S90 of somebody else", told(t, d, one, show, audit.Question{Staff: &nine}), "insert sale.sale_return 2")
	wants(t, "BIL-03/S90 of other things", told(t, d, one, show, audit.Question{Staff: &nine, Tables: []string{"stock.item"}}))
	late := time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	wants(t, "BIL-03/S90 of other days", told(t, d, one, show, audit.Question{Staff: &nine, Since: &late}))
	hidden := audit.List{Tables: map[string][]string{"stock.quiet": {}}, Actions: show.Actions}
	wants(t, "BIL-03/S90 for who may not see bills", told(t, d, one, hidden, audit.Question{Staff: &nine}))
	exec(t, pools.Owner, `insert into platform.audit_log (organization_id, legal_entity_id, shop_id, job, action, change, entity, entity_id, created_at, write_id) values (1, 1, 1, 'made-up', 'quiet.added', 'insert', 'care.made_up', 1, '2026-12-01 00:02+00', 1002)`)
	wants(t, "BIL-03/S90 with something about care", told(t, d, one, show, audit.Question{Staff: &nine}))
}

func TestManyEntries(t *testing.T) {
	d, pools := setup(t)
	// Six in ten are of shop 1, and four of those by person 8. Each save has two rows.
	exec(t, pools.Owner, `insert into platform.audit_log (organization_id, legal_entity_id, shop_id, staff_id, action, change, entity, entity_id, created_at, write_id)
		select 1, 1, case when i % 10 < 6 then 1 else 2 end, case when i % 5000 = 1 then 8 else 7 end, 'quiet.added', 'insert', 'stock.quiet', i, '2026-12-01'::timestamptz + i * interval '1 minute', 1000 + i from generate_series(1, 20000) i, generate_series(1, 2);
		analyze platform.audit_log`)
	old := time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	// It counts what PostgreSQL fetches from the table and by its indexes, not how long that takes.
	const count = `select pg_stat_get_xact_tuples_returned(c.oid) + (select sum(pg_stat_get_xact_tuples_fetched(i)) from
		(select c.oid union all select indexrelid from pg_index where indrelid = c.oid) x (i))::bigint from pg_class c where c.oid = 'platform.audit_log'::regclass`
	cheap := func(name string, saves int, q audit.Question) (first []audit.Save) {
		t.Helper()
		if err := d.Read(t.Context(), one, func(ctx context.Context, r db.Reader) error {
			var before, after int64
			if err := r.QueryRow(ctx, count).Scan(&before); err != nil {
				return err
			}
			for range 7 { // PostgreSQL may choose another plan after five
				all, next, err := audit.OfShop(ctx, r, show, q)
				if first = all; err != nil || len(all) != saves || (next == "") != (saves < 30) {
					t.Errorf("SYS-06/S33 %s: %d saves, %q %v", name, len(all), next, err)
				}
			}
			if err := r.QueryRow(ctx, count).Scan(&after); err != nil {
				return err
			}
			if n := (after - before) / 7; n < int64(saves) || n > 1500 { // 30 saves of 2 rows, one of 250, and what the check of each reads
				t.Errorf("SYS-06/S33 %s: %d rows for one page", name, n)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		return first
	}
	cheap("the first page", 30, audit.Question{})
	cheap("a late page", 30, audit.Question{Page: fmt.Sprint(old.UnixMicro(), "-0")})
	rare, nobody := int64(8), int64(9)
	cheap("somebody who did little", 4, audit.Question{Staff: &rare})
	cheap("somebody who did nothing", 0, audit.Question{Staff: &nobody})
	cheap("an old time", 30, audit.Question{Until: &old})
	exec(t, pools.Owner, `insert into platform.audit_log (organization_id, legal_entity_id, shop_id, job, action, change, entity, entity_id, after, created_at, write_id)
		select 1, 1, 1, 'made-up', 'quiet.added', 'insert', 'sale.sale_return', i, '{"returned_by": 6}', '2026-12-01'::timestamptz + i * interval '1 second', 100000 + i from generate_series(1, 3000) i; analyze platform.audit_log`)
	cheap("BIL-03/S90 somebody who gave back much alone", 30, audit.Question{Staff: new(int64(6))})

	if err := change(t, d, one, "quiet.added", "", "insert into stock.quiet select 1, i from generate_series(1, 250) i"); err != nil {
		t.Fatal(err)
	}
	all := cheap("after a large save", 30, audit.Question{Since: &old})
	if len(all[0].Entries) != 100 || all[0].MoreRows != 150 || all[0].Entries[99].ID != 100 || len(all[1].Entries) != 2 || all[1].MoreRows != 0 {
		t.Errorf("SYS-06/S34 %d entries and %d more", len(all[0].Entries), all[0].MoreRows)
	}
}
