package jobs_test

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/jobs"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// A customer who does not exist, and what may never be in a log or in the queue.
const customer = "ลูกค้าสมมติ แพ้ยาสมมติเอ"

const sold jobs.Kind = "sale.sold"

var seller = db.Actor{Shop: 2, Staff: 7}

// shops is a database with two shops and a table of a module.
func shops(t *testing.T) dbtest.DB {
	t.Helper()
	d := dbtest.New(t)
	exec1(t, d.Owner, `insert into org.organization (name) values ('group');
		insert into org.legal_entity (organization_id, name) values (1, 'a');
		insert into org.shop (legal_entity_id, name) values (1, 'one'), (1, 'two');
		create table stock.box (id bigint, note text); grant select, insert on stock.box to pharmaflow_app`)
	return d
}

func exec1(t *testing.T, pool *pgxpool.Pool, sql string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), sql); err != nil {
		t.Fatal(err)
	}
}

func ask(t *testing.T, pool *pgxpool.Pool, sql string) (answer string) {
	t.Helper()
	if err := pool.QueryRow(context.Background(), "select coalesce(("+sql+")::text, '')").Scan(&answer); err != nil {
		t.Fatal(err)
	}
	return answer
}

// until waits for the database to give the answer.
func until(t *testing.T, pool *pgxpool.Pool, sql, want string) {
	t.Helper()
	got := ""
	for end := time.Now().Add(90 * time.Second); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		if got = ask(t, pool, sql); got == want {
			return
		}
	}
	t.Fatalf("%s: got %q, want %q", sql, got, want)
}

func add(t *testing.T, pool *pgxpool.Pool, who db.Actor, kind jobs.Kind, id int64) error {
	t.Helper()
	return db.New(pool).Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) error { return jobs.Add(ctx, tx, kind, id) })
}

func mustAdd(t *testing.T, pool *pgxpool.Pool, id int64) {
	t.Helper()
	if err := add(t, pool, seller, sold, id); err != nil {
		t.Fatal(err)
	}
}

// start works on the jobs until the returned function is called, which waits for the end.
func start(t *testing.T, pool *pgxpool.Pool, list ...jobs.Work) (stop func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	queue, err := jobs.Start(ctx, pool, list...)
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	stop = func() {
		cancel()
		select {
		case <-queue.Stopped():
		case <-time.After(20 * time.Second):
			t.Error("it does not stop")
		}
	}
	t.Cleanup(stop)
	return stop
}

// logged opens the log. The returned function closes it and gives what was written.
func logged(t *testing.T) func() string {
	t.Helper()
	dir := t.TempDir()
	done := log.Open(dir)
	t.Cleanup(done)
	return func() string {
		done()
		text, _ := fs.ReadFile(os.DirFS(dir), "pharmaflow-000001.log")
		return string(text)
	}
}

func wait[T any](t *testing.T, from <-chan T) (one T) {
	t.Helper()
	select {
	case one = <-from:
	case <-time.After(30 * time.Second):
		t.Fatal("the job does not run")
	}
	return one
}

const states = "select string_agg(state::text || ' ' || attempt, ', ' order by id) from platform.river_job"

func TestAddWithTheData(t *testing.T) {
	d := shops(t)
	did := make(chan int64, 9)
	start(t, d.App, jobs.Work{Kind: sold, Do: func(ctx context.Context, _ db.Actor, id int64) error {
		did <- id
		return nil
	}})
	for i, end := range []error{errors.New("broken"), nil} {
		id := int64(i + 1)
		if err := db.New(d.App).Write(t.Context(), seller, func(ctx context.Context, tx *db.Tx) error {
			if _, err := tx.Exec(ctx, "insert into stock.box values ($1)", id); err != nil {
				return err
			}
			if err := jobs.Add(ctx, tx, sold, id); err != nil {
				return err
			}
			time.Sleep(300 * time.Millisecond) // the job may not begin before the end
			if len(did) > 0 {
				t.Errorf("jobs/S1 job %d began before the data was saved", <-did)
			}
			return end
		}); !errors.Is(err, end) {
			t.Fatal(err)
		}
	}
	if got := wait(t, did); got != 2 {
		t.Errorf("jobs/S1 got the job of row %d, want 2", got)
	}
	until(t, d.Owner, states, "completed 1") // no other one
	if got := ask(t, d.Owner, "select string_agg(id::text, ' ') from stock.box"); got != "2" {
		t.Errorf("jobs/S1 saved %s, want 2", got)
	}
}

func TestOnlyNumbers(t *testing.T) {
	d := shops(t)
	mustAdd(t, d.App, 7)
	want := `{"args": {"id": 7, "shop": 2}, "kind": "sale.sold", "tags": [], "errors": null, "metadata": {}, "unique_key": null, "attempted_by": null}`
	if got := ask(t, d.Owner, "select to_jsonb(j) - '{id,state,queue,attempt,priority,created_at,max_attempts,attempted_at,finalized_at,scheduled_at,unique_states}'::text[] from platform.river_job j"); got != want {
		t.Errorf("jobs/S2 got %s, want %s", got, want)
	}
	for _, c := range []struct {
		kind jobs.Kind
		id   int64
	}{{customer, 1}, {"", 1}, {"sold", 1}, {"Sale.sold", 1}, {"sale.sold to somchai", 1}, {"sale.sold\nx", 1}, {sold, 0}, {sold, -1}} {
		if err := add(t, d.App, seller, c.kind, c.id); !errors.Is(err, jobs.ErrJob) {
			t.Errorf("jobs/S2 %q %d: %v", c.kind, c.id, err)
		}
	}
	if got := ask(t, d.Owner, "select count(*) from platform.river_job"); got != "1" {
		t.Errorf("jobs/S2 %s jobs, want 1", got)
	}
	if _, err := jobs.Start(t.Context(), d.App, jobs.Work{Kind: customer}); !errors.Is(err, jobs.ErrJob) {
		t.Errorf("jobs/S2 started with a bad name: %v", err)
	}
}

func TestWhoDoesIt(t *testing.T) {
	d := shops(t)
	type call struct {
		who  db.Actor
		open bool
		err  error
	}
	calls := make(chan call, 1)
	start(t, d.App, jobs.Work{Kind: sold, Do: func(ctx context.Context, who db.Actor, id int64) error {
		c := call{who: who, open: db.InTx(ctx)}
		c.err = db.New(d.App).Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
			_, err := tx.Exec(ctx, "insert into stock.box values ($1, current_setting('pf.shop_id') || ' ' || current_setting('pf.job') || ' ' || current_setting('pf.staff_id'))", id)
			return err
		})
		calls <- c
		return c.err
	}})
	mustAdd(t, d.App, 5)
	if got, want := wait(t, calls), (call{who: db.Actor{Shop: 2, Job: "sale.sold"}}); got != want {
		t.Errorf("jobs/S3 got %+v, want %+v", got, want)
	}
	if got := ask(t, d.Owner, "select note from stock.box"); got != "2 sale.sold " {
		t.Errorf("jobs/S3 the database knows it as %q", got)
	}
}

// TestProgram is the program that another test starts. By itself it does nothing. The first one is killed in the
// middle of its job, and the second one ends after its job.
func TestProgram(t *testing.T) {
	address, name := os.Getenv("PF_TEST_JOBS_PROGRAM"), os.Getenv("PF_TEST_JOBS_NAME")
	if address == "" {
		return
	}
	time.AfterFunc(2*time.Minute, func() { os.Exit(1) }) // when that test was cut off
	jobs.Hurry(t)
	pool := dbtest.As(t, address, "pharmaflow_app")
	did := make(chan bool, 1)
	start(t, pool, jobs.Work{Kind: sold, Do: func(ctx context.Context, who db.Actor, id int64) error {
		if err := db.New(pool).Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
			_, err := tx.Exec(ctx, "insert into stock.box values ($1, $2)", id, name)
			return err
		}); err != nil {
			return err
		}
		if name == "first" {
			me, err := os.FindProcess(os.Getpid())
			if err != nil {
				return err
			}
			_ = me.Kill() // nothing of this program runs after it, not even a defer
			select {}
		}
		did <- true
		return nil
	}})
	select {
	case <-did:
	case <-time.After(time.Minute):
		t.Fatal("no job")
	}
}

func TestKilledInTheMiddle(t *testing.T) {
	d := shops(t)
	program := func(name string) error {
		cmd := exec.Command("go", "test", "-count=1", "-timeout=5m", "-run=^TestProgram$", ".")
		cmd.Env = append(os.Environ(), "PF_TEST_JOBS_PROGRAM="+d.App.Config().ConnConfig.Database, "PF_TEST_JOBS_NAME="+name)
		out, err := cmd.CombinedOutput()
		t.Logf("%s: %s", name, out)
		return err
	}
	mustAdd(t, d.App, 5)
	if err := program("first"); err == nil {
		t.Error("jobs/S4 the first program was not killed")
	}
	if got := ask(t, d.Owner, states); got != "running 1" {
		t.Fatalf("jobs/S4 after the kill it is %s, want running 1", got)
	}
	if err := program("second"); err != nil {
		t.Errorf("jobs/S4 the second program: %v", err)
	}
	if got := ask(t, d.Owner, states); got != "completed 2" {
		t.Errorf("jobs/S4 after the second start it is %s, want completed 2", got)
	}
	if got := ask(t, d.Owner, "select string_agg(id || ' ' || note, ', ' order by note) from stock.box"); got != "5 first, 5 second" {
		t.Errorf("jobs/S4 got %s", got)
	}
}

func TestStoppedInTheMiddle(t *testing.T) {
	t.Run("jobs/S5 a short job is finished", func(t *testing.T) {
		d := shops(t)
		began := make(chan bool, 1)
		stop := start(t, d.App, jobs.Work{Kind: sold, Do: func(ctx context.Context, _ db.Actor, _ int64) error {
			began <- true
			time.Sleep(500 * time.Millisecond)
			return ctx.Err()
		}})
		mustAdd(t, d.App, 5)
		wait(t, began)
		stop()
		if got := ask(t, d.Owner, states); got != "completed 1" {
			t.Errorf("it is %s", got)
		}
	})
	t.Run("jobs/S5 a long job goes on later", func(t *testing.T) {
		defer jobs.SetSoft(300 * time.Millisecond)()
		d, text := shops(t), logged(t)
		began := make(chan bool, 1)
		stop := start(t, d.App, jobs.Work{Kind: sold, Do: func(ctx context.Context, _ db.Actor, _ int64) error {
			began <- true
			<-ctx.Done()
			return errors.New("the file is not whole") // not every library says that it was the stop
		}})
		mustAdd(t, d.App, 5)
		wait(t, began)
		stop()
		if got := ask(t, d.Owner, states+" where errors is null"); got != "available 0" {
			t.Errorf("after the stop it is %q", got)
		}
		start(t, d.App, jobs.Work{Kind: sold, Do: func(context.Context, db.Actor, int64) error { return nil }})
		until(t, d.Owner, states, "completed 1")
		if got := text(); strings.Contains(got, "ERROR") {
			t.Error(got)
		}
	})
}

// River writes an error when a stop ends one of its own queries. That is no trouble, and depends on the moment.
func TestStopIsNoTrouble(t *testing.T) {
	text := logged(t)
	for _, err := range []any{context.Canceled, fmt.Errorf("settings: %w", context.Canceled), "context canceled"} {
		jobs.River().Error("Error fetching queue settings", "err", err)
	}
	if got := text(); got != "" {
		t.Errorf("jobs/S5 %s", got)
	}
	text = logged(t)
	jobs.River().Error("Error fetching queue settings", "err", context.DeadlineExceeded)
	if got := text(); !strings.Contains(got, "ERROR") {
		t.Errorf("jobs/S5 a real error is not in the log: %q", got)
	}
}

func TestFails(t *testing.T) {
	row := &pgconn.PgError{Severity: "ERROR", Code: "23505", ConstraintName: "box_key", Message: "Key (name)=(" + customer + ") already exists"}
	for name, c := range map[string]struct {
		fail func() error
		want []string
	}{
		"an error":              {func() error { return fmt.Errorf("sell to %s: %w", customer, row) }, []string{`"code":"23505"`, `"constraint":"box_key"`}},
		"a panic":               {func() error { panic(customer) }, []string{`"panic":"string"`, "jobs_test.go:"}},
		"a panic with an error": {func() error { panic(row) }, []string{`"panic":"*pgconn.PgError"`, "jobs_test.go:"}},
		"it takes too long":     {func() error { return context.DeadlineExceeded }, []string{"context deadline exceeded"}},
	} {
		t.Run("jobs/S6 "+name, func(t *testing.T) {
			d, text := shops(t), logged(t)
			tries := 0
			stop := start(t, d.App, jobs.Work{Kind: sold, Do: func(context.Context, db.Actor, int64) error {
				if tries++; tries == 1 {
					return c.fail()
				}
				return nil
			}})
			mustAdd(t, d.App, 5)
			until(t, d.Owner, states, "completed 2")
			stop()
			got := text()
			for _, want := range append(c.want, `"level":"ERROR"`, "a job failed and will be tried again", `"job":"sale.sold"`) {
				if !strings.Contains(got, want) {
					t.Errorf("%s is not in %s", want, got)
				}
			}
			kept := ask(t, d.Owner, "select string_agg(to_jsonb(j)::text, ' ') from platform.river_job j")
			for _, part := range append(strings.Fields(customer), "already exists") {
				if strings.Contains(got+kept, part) {
					t.Errorf("%s is in %s %s", part, got, kept)
				}
			}
		})
	}
	t.Run("jobs/S6 a panic after it was told to stop", func(t *testing.T) {
		defer jobs.SetSoft(100 * time.Millisecond)()
		d, text := shops(t), logged(t)
		began := make(chan bool, 1)
		stop := start(t, d.App, jobs.Work{Kind: sold, Do: func(ctx context.Context, _ db.Actor, _ int64) error {
			began <- true
			<-ctx.Done()
			panic(customer)
		}})
		mustAdd(t, d.App, 5)
		wait(t, began)
		stop()
		if got := text(); !strings.Contains(got, `"panic":"string"`) || !strings.Contains(got, `"job":"sale.sold"`) || strings.Contains(got, customer) {
			t.Error(got)
		}
		if got := ask(t, d.Owner, states); got != "available 0" {
			t.Errorf("it is %s", got)
		}
	})
}

func TestUnknownKind(t *testing.T) {
	nothing := func(context.Context, db.Actor, int64) error { return nil }
	for name, killed := range map[string]bool{"not started": false, "running when the program was killed": true} {
		t.Run("jobs/S7 "+name, func(t *testing.T) {
			jobs.Hurry(t)
			d, text := shops(t), logged(t)
			mustAdd(t, d.App, 5)
			if killed {
				exec1(t, d.Owner, asKilled)
			}
			stop := start(t, d.App, jobs.Work{Kind: "sale.other", Do: nothing})
			until(t, d.Owner, "select (errors[cardinality(errors)] ->> 'error') like '%unknown%' or (errors[cardinality(errors)] ->> 'error') like '%not registered%' from platform.river_job", "true")
			stop()
			if got := ask(t, d.Owner, "select state from platform.river_job"); got != "available" && got != "retryable" {
				t.Errorf("the job does not wait: %s", got)
			}
			if got := text(); !strings.Contains(got, `"job":"sale.sold"`) || !strings.Contains(got, "UnknownJobKindError") || strings.Contains(got, gone) {
				t.Error(got)
			}
			exec1(t, d.Owner, "update platform.river_job set scheduled_at = now()") // or it waits for its next try
			start(t, d.App, jobs.Work{Kind: sold, Do: nothing})
			until(t, d.Owner, "select state from platform.river_job", "completed")
		})
	}
	t.Run("jobs/S7 this version has no jobs", func(t *testing.T) {
		d, text := shops(t), logged(t)
		mustAdd(t, d.App, 5)
		// More than the program reads at a time, and another kind behind them.
		exec1(t, d.Owner, `insert into platform.river_job (max_attempts, args, kind)
			select 25, '{}', case when n > 2500 then 'sale.last' else 'sale.sold' end from generate_series(1, 2501) n`)
		start(t, d.App)()
		if got := text(); strings.Count(got, `"job":"sale.sold"`) != 1 || strings.Count(got, `"job":"sale.last"`) != 1 {
			t.Error(got)
		}
		if got := ask(t, d.Owner, "select count(*) from platform.river_job where state = 'available' and attempt = 0"); got != "2502" {
			t.Error(got)
		}
	})
}

// asKilled makes the job look as if the program was killed in the middle of it, an hour ago.
const asKilled = "update platform.river_job set state = 'running', attempt = attempt + 1, attempted_at = now() - interval '1 hour', attempted_by = '{gone}'"

// gone is in the log when a job ended without success and stays in the database.
const gone = "stays in the database"

func TestDoesNotStop(t *testing.T) {
	jobs.Hurry(t)
	d, text := shops(t), logged(t)
	end := make(chan bool)
	var copies, others atomic.Int32
	const hangs, too jobs.Kind = "sale.hangs", "sale.hangs_too"
	hang := func(context.Context, db.Actor, int64) error { copies.Add(1); <-end; return nil }
	start(t, d.App, jobs.Work{Kind: hangs, Limit: 100 * time.Millisecond, Do: hang}, jobs.Work{Kind: too, Limit: 100 * time.Millisecond, Do: hang},
		jobs.Work{Kind: sold, Do: func(context.Context, db.Actor, int64) error { others.Add(1); return nil }})
	t.Cleanup(sync.OnceFunc(func() {
		if copies.Load() > 0 {
			close(end)
		}
	}))
	if err := add(t, d.App, seller, hangs, 1); err != nil {
		t.Fatal(err)
	}
	// River looks for such jobs every half a minute, so this is long enough to see what it does.
	for end, id := time.Now().Add(40*time.Second), int64(10); time.Now().Before(end); id++ {
		mustAdd(t, d.App, id)
		time.Sleep(2 * time.Second)
	}
	until(t, d.Owner, "select count(*) from platform.river_job where kind = 'sale.sold' and state <> 'completed'", "0")
	if got := copies.Load(); got != 1 {
		t.Errorf("jobs/S8 %d copies of the job that does not stop, want 1", got)
	}
	if got := text(); !strings.Contains(got, "a job does not stop although its time is over") || !strings.Contains(got, `"job":"sale.hangs"`) || strings.Contains(got, full) || strings.Contains(got, "although it still runs here") {
		t.Errorf("jobs/S8 %s", got)
	}
}

// full is in the log when the queue stands still.
const full = "no job begins any more"

func TestNoPlaceLeft(t *testing.T) {
	d, text := shops(t), logged(t)
	end, began := make(chan bool), make(chan bool, 2)
	const hangs jobs.Kind = "sale.hangs"
	start(t, d.App, jobs.Work{Kind: hangs, Limit: 100 * time.Millisecond, Do: func(context.Context, db.Actor, int64) error { began <- true; <-end; return nil }})
	t.Cleanup(func() { close(end) })
	for id := range int64(2) {
		if err := add(t, d.App, seller, hangs, id+1); err != nil {
			t.Fatal(err)
		}
	}
	wait(t, began)
	wait(t, began)
	time.Sleep(6 * time.Second)
	if got := text(); strings.Count(got, `"job":"sale.hangs"`) < 2 || strings.Count(got, full) != 1 || !strings.Contains(got, "start the server again") {
		t.Errorf("jobs/S8 %s", got)
	}
}

// Every way in which a job ends without success. River itself says nothing about the last two.
func TestGivenUp(t *testing.T) {
	for name, c := range map[string]struct{ how, state string }{
		"the last try fails":               {"update platform.river_job set attempt = max_attempts - 1", "discarded"},
		"it was killed in the last try":    {"update platform.river_job set attempt = max_attempts - 1; " + asKilled, "discarded"},
		"another program ended it":         {"update platform.river_job set state = 'cancelled', finalized_at = now()", "cancelled"},
		"it was killed after it was ended": {asKilled + `, metadata = jsonb_build_object('cancel_attempted_at', now())`, "cancelled"},
	} {
		t.Run("jobs/S14 "+name, func(t *testing.T) {
			jobs.Hurry(t)
			d := shops(t)
			mustAdd(t, d.App, 5)
			exec1(t, d.Owner, c.how)
			fails := jobs.Work{Kind: sold, Do: func(context.Context, db.Actor, int64) error { return errors.New(customer) }}
			text := logged(t)
			stop := start(t, d.App, fails)
			until(t, d.Owner, "select state from platform.river_job", c.state)
			told := "select count(*) from platform.river_job where metadata ? 'output'"
			until(t, d.Owner, told, "1")
			time.Sleep(2500 * time.Millisecond) // two more looks, which have nothing new to tell
			stop()
			got := text()
			if strings.Count(got, gone) != 1 || !strings.Contains(got, `"job":"sale.sold"`) || strings.Contains(got, "will be tried again") {
				t.Error(got)
			}
			// River removes this one when it cleans up. The other one must still be there then.
			exec1(t, d.Owner, `update platform.river_job set finalized_at = now() - interval '5 years', metadata = '{}';
				insert into platform.river_job (state, finalized_at, max_attempts, args, kind) values ('completed', now() - interval '5 years', 25, '{}', 'sale.sold')`)
			start(t, d.App, fails)
			until(t, d.Owner, "select count(*) from platform.river_job where state = 'completed'", "0")
			if got := ask(t, d.Owner, "select coalesce(string_agg(state::text, ' '), '') from platform.river_job"); got != c.state {
				t.Errorf("the job is lost: %q", got)
			}
		})
	}
}

func TestBeginsAgain(t *testing.T) {
	d, text := shops(t), logged(t)
	mustAdd(t, d.App, 5)
	exec1(t, d.Owner, asKilled)
	stop := start(t, d.App, jobs.Work{Kind: sold, Do: func(context.Context, db.Actor, int64) error { return nil }})
	until(t, d.Owner, states, "completed 2")
	stop()
	if got := text(); !strings.Contains(got, "a job begins again, and an earlier try never told how it ended") || !strings.Contains(got, `"job":"sale.sold"`) {
		t.Errorf("jobs/S15 %s", got)
	}
}

func TestTwoPrograms(t *testing.T) {
	d := shops(t)
	work := func(name string) jobs.Work {
		return jobs.Work{Kind: sold, Do: func(ctx context.Context, who db.Actor, id int64) error {
			return db.New(d.App).Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
				_, err := tx.Exec(ctx, "insert into stock.box values ($1, $2)", id, name)
				return err
			})
		}}
	}
	start(t, d.App, work("one"))
	start(t, d.App, work("two"))
	for id := range int64(40) {
		mustAdd(t, d.App, id+1)
	}
	until(t, d.Owner, "select count(*) from platform.river_job where state = 'completed'", "40")
	if got := ask(t, d.Owner, "select count(*) || ' ' || count(distinct id) || ' ' || count(distinct note) from stock.box"); got != "40 40 2" {
		t.Errorf("jobs/S16 done, different, programs: %s, want 40 40 2", got)
	}
}

func TestBadList(t *testing.T) {
	d := shops(t)
	do := func(context.Context, db.Actor, int64) error { return nil }
	for name, list := range map[string][]jobs.Work{
		"form":     {{Kind: "Sale sold", Do: do}},
		"too long": {{Kind: jobs.Kind("sale." + strings.Repeat("a", 61)), Do: do}},
		"twice":    {{Kind: sold, Do: do}, {Kind: sold, Do: do}},
		"limit":    {{Kind: sold, Do: do, Limit: -time.Second}},
		"every":    {{Kind: sold, Do: do, Every: -time.Second}},
		"nobody":   {{Kind: sold}},
	} {
		t.Run("jobs/S17 "+name, func(t *testing.T) {
			if _, err := jobs.Start(t.Context(), d.App, list...); !errors.Is(err, jobs.ErrJob) {
				t.Error(err)
			}
		})
	}
	if err := add(t, d.App, seller, jobs.Kind("sale."+strings.Repeat("a", 61)), 1); !errors.Is(err, jobs.ErrJob) {
		t.Errorf("jobs/S2 a name that is too long for the log: %v", err)
	}
}

func TestRights(t *testing.T) {
	d := dbtest.New(t)
	for sql, may := range map[string]bool{
		"delete from platform.river_job": true, "update platform.river_job set state = 'available'": true,
		"alter table platform.river_job add x text": false, "truncate platform.river_job": false, "drop table platform.river_job": false,
		"create table platform.lost (id bigint)": false, "select * from platform.river_migration": false, "select * from platform.river_notification": false,
	} {
		var pg *pgconn.PgError
		if _, err := d.App.Exec(t.Context(), sql); may && err != nil || !may && (!errors.As(err, &pg) || pg.Code != "42501") {
			t.Errorf("jobs/S10 %s: %v", sql, err)
		}
	}
}

func TestNobodyElseKnowsRiver(t *testing.T) {
	root := os.DirFS("../../..")
	seen := 0
	if err := fs.WalkDir(root, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && (name == "spikes" || name == "node_modules" || strings.HasPrefix(name, ".") && name != ".") {
			return fs.SkipDir
		}
		if filepath.Ext(name) != ".go" {
			return nil
		}
		text, err := fs.ReadFile(root, name)
		if strings.Contains(string(text), `"github.com/riverqueue/`) {
			if strings.HasPrefix(name, "internal/platform/jobs/") {
				seen++
			} else {
				t.Errorf("jobs/S12 %s uses River: call internal/platform/jobs", name)
			}
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if seen < 2 {
		t.Errorf("jobs/S12 found River in %d files, so this test looks in the wrong place", seen)
	}
}

func TestRegular(t *testing.T) {
	d := shops(t)
	who, held := make(chan db.Actor, 100), make(chan bool)
	work := jobs.Work{Kind: "file.check", Every: 200 * time.Millisecond, Do: func(ctx context.Context, by db.Actor, id int64) error {
		if id != 0 {
			t.Errorf("jobs/S18 it gets the number %d", id)
		}
		who <- by
		select {
		case <-held:
		case <-ctx.Done():
		}
		return ctx.Err()
	}}
	stop := start(t, d.App, work)
	if by := wait(t, who); by != (db.Actor{Job: "file.check"}) {
		t.Errorf("jobs/S18 it runs for %+v", by)
	}
	time.Sleep(2 * time.Second) // several times its interval
	if got := ask(t, d.Owner, "select count(*) from platform.river_job"); got != "1" {
		t.Errorf("jobs/S18 %s jobs, while the first one still runs", got)
	}
	held <- true
	wait(t, who) // the next one
	close(held)
	stop()
	exec1(t, d.Owner, "delete from platform.river_job")
	for len(who) > 0 {
		<-who
	}
	work.Every = 24 * time.Hour
	start(t, d.App, work)
	select {
	case <-who:
	case <-time.After(30 * time.Second):
		t.Error("jobs/S18 it does not begin at the start, but a day later")
	}
}

func TestRegularWaitsNoLongerThanItsInterval(t *testing.T) {
	d := shops(t)
	ran := make(chan bool, 100)
	work := jobs.Work{Kind: "file.check", Every: time.Hour, Do: func(context.Context, db.Actor, int64) error { ran <- true; return errors.New("made up") }}
	stop := start(t, d.App, work)
	wait(t, ran)
	stop()
	for _, state := range []string{"available", "retryable", "scheduled"} {
		exec1(t, d.Owner, "update platform.river_job set state = '"+state+"', scheduled_at = now() + interval '1 year', finalized_at = null, attempt = 20,"+
			` errors = array_fill('{"at": "2026-01-01T00:00:00Z", "attempt": 1, "error": "made up", "trace": ""}'::jsonb, array[20])`)
		stop := start(t, d.App, work)
		select {
		case <-ran:
		case <-time.After(30 * time.Second):
			t.Errorf("jobs/S19 a job that is %s in a year does not begin", state)
		}
		got := ""
		for end := time.Now().Add(20 * time.Second); got != "retryable" && time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
			got = ask(t, d.Owner, "select state from platform.river_job")
		}
		if late := ask(t, d.Owner, "select scheduled_at > now() + interval '1 hour' from platform.river_job"); got != "retryable" || late != "false" {
			t.Errorf("jobs/S19 it failed for the 21st time and is %s, more than an hour from now: %s", got, late)
		}
		stop()
	}
}
