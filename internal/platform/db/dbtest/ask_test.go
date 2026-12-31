package dbtest

import (
	"context"
	"fmt"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// failing is a test that only writes down what it fails with.
type failing struct {
	testing.TB
	said string
}

func (f *failing) Fatalf(format string, about ...any) {
	f.said = fmt.Sprintf(format, about...)
	runtime.Goexit()
}

func TestDatabaseThatDoesNotAnswer(t *testing.T) {
	Alone(t, "it changes how long all of them wait")
	d := New(t)
	if err := Exec(t, d.Owner, `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a');
		insert into org.shop (legal_entity_id, name) values (1, 'one')`); err != nil {
		t.Fatal(err)
	}
	server, shop := db.New(d.App), db.Actor{Shop: 1, Job: "made-up"}
	old := answersWithin
	defer func() { answersWithin = old }()
	answersWithin = 200 * time.Millisecond
	const slow = "select pg_sleep(20)::text"
	waits := func(ctx context.Context, tx *db.Tx) error { _, err := tx.Exec(ctx, slow); return err }
	for name, one := range map[string]struct {
		ask  func(testing.TB)
		says string
	}{
		"exec":      {func(t testing.TB) { _ = Exec(t, d.Owner, slow) }, slow},
		"rows":      {func(t testing.TB) { Rows(t, d.Owner, slow) }, slow},
		"meanwhile": {func(t testing.TB) { _ = Meanwhile(t, d.Owner, slow, func() error { return nil }) }, slow},
		"write":     {func(t testing.TB) { _ = Write(t, server, shop, waits) }, "the test writes"},
		"read": {func(t testing.TB) {
			_ = Read(t, server, shop, func(ctx context.Context, r db.Reader) error {
				var s string
				return r.QueryRow(ctx, slow).Scan(&s)
			})
		}, "the test reads"},
		"unscoped": {func(t testing.TB) { _ = Unscoped(t, server, waits) }, "outside a shop"},
	} {
		t.Run("gate/S42 "+name, func(t *testing.T) {
			f := &failing{TB: t}
			start := time.Now()
			ended := make(chan struct{})
			go func() { defer close(ended); one.ask(f) }()
			soon.From(t, name, ended)
			if !strings.Contains(f.said, one.says) || time.Since(start) > 10*time.Second {
				t.Errorf("said %q after %s", f.said, time.Since(start))
			}
		})
	}
}
