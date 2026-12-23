package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/pg"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/store"
)

// PF_PGSQL_OLD and PF_PGSQL_NEW: folders of two PostgreSQL versions.
func TestMajorUpgrade(t *testing.T) {
	from, to := os.Getenv("PF_PGSQL_OLD"), os.Getenv("PF_PGSQL_NEW")
	if to == "" {
		t.Skip("set PF_PGSQL_OLD and PF_PGSQL_NEW")
	}
	if from == "" {
		from = defaultPG
	}
	t.Setenv("PF_PGSQL", from)
	a, _ := newApp(t, store.Postgres)
	d := mkDevice(t, a, "A")
	for i := range 30 {
		must(t, a.saveBill(ctx, d, mkBill("A-"+strings.Repeat("1", i+1), 1, 1)))
	}
	if os.Getenv("PF_BENCH") != "" {
		fillYears(t, a, d)
	}
	want, err := a.db.Load().Sums(ctx)
	must(t, err)
	have := a.pg.DataMajor()
	stop := func() { a.db.Load().Close(); a.stopPostgres() }
	stop()

	// The program folder after setup: the new version in pgsql, the old one beside it. Junctions, to save copying.
	appDir := t.TempDir()
	link(t, filepath.Join(appDir, "pgsql"), to)
	link(t, filepath.Join(appDir, "pgsql-"+have), from)
	open := func() {
		t.Helper()
		must(t, a.preparePostgres(ctx, appDir))
		must(t, a.openCurrent(ctx))
		got, err := a.db.Load().Sums(ctx)
		must(t, err)
		if x := want.Diff(got); x != "" {
			t.Fatal(x)
		}
	}

	a.failReplace = true // something goes wrong at the last moment: the shop opens with the old version
	open()
	if a.upgradeErr == "" || a.pg.DataMajor() != have {
		t.Fatal("expected to stay on the old version")
	}
	must(t, a.saveBill(ctx, d, mkBill("B-1", 1, 1)))
	want, _ = a.db.Load().Sums(ctx)
	stop()

	a.failReplace, a.upgradeErr = false, ""
	t0 := time.Now()
	open()
	m, _ := pg.Major(ctx, filepath.Join(to, "bin"))
	if a.upgradeErr != "" || a.pg.DataMajor() != m {
		t.Fatal(a.upgradeErr, a.pg.DataMajor())
	}
	t.Logf("%s -> %s in %.1fs", have, m, time.Since(t0).Seconds())
	must(t, a.saveBill(ctx, d, mkBill("B-2", 1, 1)))
	want, _ = a.db.Load().Sums(ctx)
	if _, err := os.Stat(filepath.Join(a.dir, "pg", "PG_VERSION")); err != nil {
		t.Fatal("old data must be kept:", err)
	}
	stop()
	open() // and again after a restart
}
