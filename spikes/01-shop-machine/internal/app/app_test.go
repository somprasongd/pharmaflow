package app

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"filippo.io/age"
	"github.com/google/uuid"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/cfg"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/pg"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/store"
)

var ctx = context.Background()

// newApp makes a shop in a temporary folder. PF_PGSQL points at a folder that has bin\postgres.exe.
func newApp(t *testing.T, engine string) (*App, *age.X25519Identity) {
	t.Helper()
	root := os.Getenv("PF_PGSQL")
	if root == "" {
		root = defaultPG
	}
	if _, err := os.Stat(filepath.Join(root, "bin", "postgres.exe")); err != nil {
		t.Skip("no PostgreSQL files:", err)
	}
	key, _ := age.GenerateX25519Identity()
	dir := t.TempDir()
	conf := &cfg.Server{Engine: engine, Port: 1, PgData: "pg", PgPort: cfg.FreePort(55432), PgSuperPassword: cfg.Secret(), PgAppPassword: cfg.Secret(),
		BackupDir: filepath.Join(dir, "โฟลเดอร์ Google Drive"), BackupRecipient: key.Recipient().String()}
	c, cancel := context.WithCancel(ctx)
	a := &App{dir: dir, conf: conf, ctx: c}
	a.lan.Store(&lanState{})
	a.pg = &pg.Cluster{Bin: filepath.Join(root, "bin"), Data: filepath.Join(dir, "pg"), LogDir: dir, Conf: conf, SaveCfg: a.saveConf}
	if err := a.openCurrent(c); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { a.db.Load().Close(); a.stopPostgres(); cancel() })
	return a, key
}

func both(t *testing.T, f func(*testing.T, string)) {
	for _, e := range []string{store.SQLite, store.Postgres} {
		t.Run(e, func(t *testing.T) { t.Parallel(); f(t, e) })
	}
}

func mkDevice(t *testing.T, a *App, code string) string {
	id := uuid.NewString()
	if _, err := a.db.Load().Exec(ctx, "insert into device(id,code,created_at) values($1,$2,$3)", id, code, store.Time(time.Now())); err != nil {
		t.Fatal(err)
	}
	return id
}

func mkBill(no string, lot, qty int) bill {
	p := map[int]int{1: 1, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5}[lot]
	return bill{ID: uuid.NewString(), BillNo: no, Total: int64(200 * qty), Pay: "cash", SoldAt: time.Now(), Lines: []line{{p, lot, qty, 200}}}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func tot(t *testing.T, a *App) Totals {
	x, err := totals(ctx, a.db.Load())
	must(t, err)
	return x
}

func TestSchemaCovered(t *testing.T) {
	var got [2]map[string]bool
	for i, e := range []string{store.SQLite, store.Postgres} {
		a, _ := newApp(t, e)
		c, err := a.db.Load().Columns(ctx)
		must(t, err)
		got[i] = c
	}
	covered := store.CoveredColumns()
	for i := range got {
		for c := range got[i] {
			if !covered[c] {
				t.Errorf("engine %d: %s is not copied", i, c)
			}
		}
		if len(got[i]) != len(covered) {
			t.Errorf("engine %d has %d columns, copy list has %d", i, len(got[i]), len(covered))
		}
	}
}

func TestSameBillTwice(t *testing.T) {
	both(t, func(t *testing.T, e string) {
		a, _ := newApp(t, e)
		d, b := mkDevice(t, a, "A"), mkBill("A-1", 1, 2)
		must(t, a.saveBill(ctx, d, b))
		must(t, a.saveBill(ctx, d, b))
		if x := tot(t, a); x.Bills != 1 || x.Satang != 400 || x.Stock != 3001-2 || x.Moves != x.Stock {
			t.Fatalf("%+v", x)
		}
	})
}

func TestManyMachinesAtOnce(t *testing.T) {
	both(t, func(t *testing.T, e string) {
		a, _ := newApp(t, e)
		var wg sync.WaitGroup
		errs := make(chan error, 400)
		for m := range 8 {
			d := mkDevice(t, a, fmt.Sprint("M", m))
			wg.Go(func() {
				for i := range 25 {
					b := mkBill(fmt.Sprintf("M%d-%d", m, i), 1, 1)
					if i%2 == 0 { // opposite order of lots: must not deadlock
						b.Lines = []line{{1, 2, 1, 200}, {1, 1, 1, 200}}
					} else {
						b.Lines = []line{{1, 1, 1, 200}, {1, 2, 1, 200}}
					}
					b.Total = 400
					errs <- a.saveBill(ctx, d, b)
				}
			})
		}
		// everyone also sells the last piece
		for m := range 8 {
			d := mkDevice(t, a, fmt.Sprint("Z", m))
			wg.Go(func() { errs <- a.saveBill(ctx, d, mkBill(fmt.Sprint("Z-", m), 5, 1)) })
		}
		wg.Wait()
		close(errs)
		for err := range errs {
			must(t, err)
		}
		x := tot(t, a)
		if x.Bills != 208 || x.Backorder != 7 || x.Stock != 3001-400-1 || x.Moves != x.Stock {
			t.Fatalf("%+v", x)
		}
	})
}

// SQLite -> PostgreSQL -> SQLite must keep every value, and selling must work after each move.
func TestMoveThereAndBack(t *testing.T) {
	a, _ := newApp(t, store.SQLite)
	d := mkDevice(t, a, "A")
	for i := range 30 {
		must(t, a.saveBill(ctx, d, mkBill(fmt.Sprint("A-", i), 1+i%5, 3)))
	}
	n := 30
	for _, to := range []string{store.Postgres, store.SQLite, store.Postgres} {
		before, err := a.db.Load().Sums(ctx)
		must(t, err)
		must(t, a.Switch(ctx, to))
		after, err := a.db.Load().Sums(ctx)
		must(t, err)
		if diff := before.Diff(after); diff != "" {
			t.Fatal(to, diff)
		}
		if a.db.Load().Engine != to {
			t.Fatal("engine not changed")
		}
		must(t, a.saveBill(ctx, d, mkBill(fmt.Sprint("A-", n), 1, 1)))
		n++
		if x := tot(t, a); x.Bills != int64(n) || x.Moves != x.Stock {
			t.Fatalf("%s %+v", to, x)
		}
	}
	conf, err := cfg.Load[cfg.Server](filepath.Join(a.dir, "config.json"))
	must(t, err)
	if conf.Engine != store.Postgres || conf.DBName != a.conf.DBName {
		t.Fatal("config not saved")
	}
}

func TestFailedMoveChangesNothing(t *testing.T) {
	both(t, func(t *testing.T, e string) {
		a, _ := newApp(t, e)
		d := mkDevice(t, a, "A")
		must(t, a.saveBill(ctx, d, mkBill("A-1", 1, 1)))
		before, name := tot(t, a), a.conf.DBName
		to := store.Postgres
		if e == to {
			to = store.SQLite
		}
		a.failReplace = true
		err := a.Switch(ctx, to)
		if err == nil {
			t.Fatal("expected failure")
		}
		if a.conf.Engine != e || a.conf.DBName != name || tot(t, a) != before || a.closing.Load() {
			t.Fatal("something changed")
		}
		must(t, a.saveBill(ctx, d, mkBill("A-2", 1, 1)))
	})
}

func TestBackupRestoreAcrossEngines(t *testing.T) {
	for _, from := range []string{store.SQLite, store.Postgres} {
		for _, to := range []string{store.SQLite, store.Postgres} {
			t.Run(from+"_to_"+to, func(t *testing.T) {
				a, key := newApp(t, from)
				d := mkDevice(t, a, "A")
				for i := range 20 {
					must(t, a.saveBill(ctx, d, mkBill(fmt.Sprint("A-", i), 1+i%5, 2)))
				}
				r, err := a.Backup(ctx, a.conf.Engine == store.Postgres)
				must(t, err)
				want := tot(t, a)
				b, _ := newApp(t, to)
				raw, err := os.ReadFile(r.File)
				must(t, err)
				if from == store.Postgres && to == store.SQLite {
					if _, err := b.Restore(ctx, strings.NewReader(string(raw)), key.String()); err == nil {
						t.Fatal("a pg_dump file cannot go into SQLite")
					}
					return
				}
				if strings.Contains(string(raw), "PGDMP") || strings.Contains(string(raw), "SQLite format") {
					t.Fatal("backup is not encrypted")
				}
				other, _ := age.GenerateX25519Identity()
				if _, err := b.Restore(ctx, strings.NewReader(string(raw)), other.String()); err == nil {
					t.Fatal("wrong key accepted")
				}
				bad := []byte(string(raw))
				bad[len(bad)/2] ^= 1
				if _, err := b.Restore(ctx, strings.NewReader(string(bad)), key.String()); err == nil {
					t.Fatal("damaged file accepted")
				}
				e0, _ := a.epoch(ctx)
				got, err := b.Restore(ctx, strings.NewReader(string(raw)), " "+strings.ToLower(key.String())+"\n")
				must(t, err)
				if *got != want {
					t.Fatalf("%+v != %+v", *got, want)
				}
				if e1, _ := b.epoch(ctx); e1 == e0 {
					t.Fatal("epoch must change after restore")
				}
				must(t, b.saveBill(ctx, d, mkBill("A-99", 1, 1)))
				if _, err := b.Restore(ctx, strings.NewReader(string(raw)), key.String()); err == nil {
					t.Fatal("restore over existing bills accepted")
				}
			})
		}
	}
}

// The way from a shop machine to a VPS: a backup file restored into a PostgreSQL that we only have a URL for.
func TestRestoreToExternalPostgres(t *testing.T) {
	for _, from := range []string{store.Postgres, store.SQLite} {
		t.Run(from, func(t *testing.T) { restoreToExternal(t, from) })
	}
}

func restoreToExternal(t *testing.T, from string) {
	a, key := newApp(t, from)
	d := mkDevice(t, a, "A")
	for i := range 20 {
		must(t, a.saveBill(ctx, d, mkBill(fmt.Sprint("A-", i), 1+i%5, 2)))
	}
	r, err := a.Backup(ctx, a.conf.Engine == store.Postgres)
	must(t, err)
	raw, err := os.ReadFile(r.File)
	must(t, err)
	host, _ := newApp(t, store.Postgres)
	must(t, host.pg.CreateDB(ctx, "vps"))
	b := &App{dir: t.TempDir(), ctx: ctx, pg: &pg.Cluster{Bin: host.pg.Bin}, conf: &cfg.Server{Engine: store.Postgres, DatabaseURL: host.pg.AppURL("vps")}}
	must(t, b.openCurrent(ctx))
	defer func() { b.db.Load().Close() }()
	empty := tot(t, b)
	if err := b.Switch(ctx, store.SQLite); err == nil {
		t.Fatal("an external database must not be switched from the page")
	}
	b.failReplace = true
	if _, err := b.Restore(ctx, strings.NewReader(string(raw)), key.String()); err == nil {
		t.Fatal("expected failure")
	}
	if got := tot(t, b); got != empty {
		t.Fatalf("failed restore left %+v", got)
	}
	b.failReplace = false
	got, err := b.Restore(ctx, strings.NewReader(string(raw)), key.String())
	must(t, err)
	if want := tot(t, a); *got != want {
		t.Fatalf("%+v != %+v", *got, want)
	}
	if ok, _ := b.claimed(ctx); !ok {
		t.Fatal("not claimed after restore")
	}
	must(t, b.saveBill(ctx, d, mkBill("A-99", 1, 1)))
	// Killed after the data went in but before the new epoch: the next start must still change it.
	e0, _ := b.epoch(ctx)
	must(t, os.WriteFile(b.pendingFile(), nil, 0o600))
	b.db.Load().Close()
	must(t, b.openCurrent(ctx))
	if e1, _ := b.epoch(ctx); e1 == e0 {
		t.Fatal("epoch not changed after an interrupted restore")
	}
}

// Bills keep coming in while pg_dump runs; the file must still agree with its own sums.
func TestBackupWhileSelling(t *testing.T) {
	a, _ := newApp(t, store.Postgres)
	d := mkDevice(t, a, "A")
	stop, done := make(chan struct{}), make(chan int)
	go func() {
		n := 0
		for {
			select {
			case <-stop:
				done <- n
				return
			default:
				if a.saveBill(ctx, d, mkBill(fmt.Sprint("S-", n), 1, 1)) == nil {
					n++
				}
			}
		}
	}()
	for range 5 {
		r, err := a.Backup(ctx, true)
		must(t, err)
		t.Log("bills in backup:", r.Bills)
	}
	close(stop)
	if n := <-done; n < 10 {
		t.Fatal("hardly any bills were sold meanwhile:", n)
	}
}

const defaultPG = `C:\Program Files\PostgreSQL\17`
