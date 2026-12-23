package app

import (
	"fmt"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/store"
)

// PF_BENCH=sqlite|postgres: 3 years of bills, then real sales through SaveBill.
func TestBench(t *testing.T) {
	e := os.Getenv("PF_BENCH")
	if e == "" {
		t.Skip()
	}
	a, key := newApp(t, e)
	db := a.db.Load()
	d := mkDevice(t, a, "A")
	fillYears(t, a, d)

	var ms []float64
	for i := range 1500 {
		b := mkBill(fmt.Sprint("N-", i), 1, 1)
		b.Lines = []line{{1, 2, 1, 200}, {2, 3, 1, 200}, {3, 4, 1, 200}}
		b.Total = 600
		s := time.Now()
		must(t, a.saveBill(ctx, d, b))
		ms = append(ms, float64(time.Since(s).Microseconds())/1000)
	}
	slices.Sort(ms)
	t.Logf("%s: save bill p50 %.1f p99 %.1f max %.1f ms", e, ms[len(ms)/2], ms[len(ms)*99/100], ms[len(ms)-1])

	t0 := time.Now()
	var bills, money int64
	must(t, db.QueryRow(ctx, "select count(distinct s.id), cast(sum(l.qty*l.price_satang) as bigint) from sale s join sale_line l on l.sale_id=s.id where s.sold_at >= $1 and s.sold_at < $2",
		"2026-05-01T00:00:00.000000Z", "2026-06-01T00:00:00.000000Z").Scan(&bills, &money))
	t.Logf("%s: one month report %v (%d bills)", e, time.Since(t0).Round(time.Millisecond), bills)

	r, err := a.Backup(ctx, false)
	must(t, err)
	t.Logf("%s: backup %.1fs, file %.0f MB", e, float64(r.Ms)/1000, float64(r.Bytes)/(1<<20))
	if e == store.Postgres {
		r, err = a.Backup(ctx, true)
		must(t, err)
		t.Logf("%s: backup with test restore %.1fs", e, float64(r.Ms)/1000)
		b, _ := newApp(t, e)
		f, err := os.Open(r.File)
		must(t, err)
		defer f.Close()
		t0 = time.Now()
		_, err = b.Restore(ctx, f, key.String())
		must(t, err)
		t.Logf("%s: restore on a new machine %.1fs", e, time.Since(t0).Seconds())
		return
	}
	to := store.Postgres
	t0 = time.Now()
	must(t, a.Switch(ctx, to))
	t.Logf("%s -> %s: whole move %.1fs", e, to, time.Since(t0).Seconds())
	st, _ := os.Stat(a.sqlitePath("shop_1"))
	t.Logf("sqlite file %.0f MB", float64(st.Size())/(1<<20))
}

// fillYears adds 3 years x 300 bills a day, 3 lines each.
func fillYears(t *testing.T, a *App, d string) {
	db, e := a.db.Load(), a.conf.Engine
	const n = 328500
	gen, id, ts := "generate_series(1,$1::int) g(i)", "('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid", "timestamptz '2024-01-01 02:00Z' + i * interval '288 seconds'"
	dev := "$2::uuid"
	if e == store.SQLite {
		gen, id, ts, dev = "(with recursive g(i) as (select 1 union all select i+1 from g where i<$1) select i from g)", "'00000000-0000-4000-8000-'||printf('%012d',i)", "strftime('%Y-%m-%dT%H:%M:%S.000000Z', 1704074400 + i*288, 'unixepoch')", "$2"
	}
	t0 := time.Now()
	ex := func(q string, args ...any) {
		_, err := db.Exec(ctx, q, args...)
		must(t, err)
	}
	ex("insert into sale(id,device_id,bill_no,total_satang,pay_method,sold_at,received_at) select "+id+","+dev+",'H-'||i,600,'cash',"+ts+","+ts+" from "+gen, n, d)
	gen3 := gen + ", (select 1 l union all select 2 union all select 3) x"
	ex("insert into sale_line(sale_id,line_no,product_id,lot_id,qty,price_satang) select "+id+",l,1,2,1,200 from "+gen3, n)
	ex("insert into stock_movement(lot_id,qty_delta,type,sale_id,at) select 2,-1,'sale',"+id+","+ts+" from "+gen3, n)
	ex("create index if not exists sale_sold on sale(sold_at)")
	if e == store.Postgres {
		ex("analyze")
	}
	t.Logf("%s: filled %d bills in %v", e, n, time.Since(t0).Round(time.Millisecond))
}
