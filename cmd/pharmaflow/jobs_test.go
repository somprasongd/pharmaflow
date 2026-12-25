package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/jobs"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

func TestMigrateWithTwoConnections(t *testing.T) {
	address, do, _ := prepared(t)
	at, err := pgx.ParseConfig(address)
	if err != nil {
		t.Fatal("the address cannot be read")
	}
	t.Setenv("PF_OWNER_DATABASE_URL", strings.Replace(asServer(t, at.Database), "pharmaflow_app", "pharmaflow_owner", 1))
	for _, c := range []struct {
		connections, code int
		screen            string
	}{{1, 1, "53300"}, {2, 0, "ฐานข้อมูลตรงกับโปรแกรมแล้ว"}} {
		t.Run(fmt.Sprint("jobs/S13 with ", c.connections), func(t *testing.T) {
			do(fmt.Sprintf("alter database %s connection limit %d", at.Database, c.connections+1)) // and the one of this test
			var out bytes.Buffer
			if code := migrates(t, &out, &out); code != c.code || !strings.Contains(out.String(), c.screen) {
				t.Errorf("exit code %d, screen %s", code, &out)
			}
		})
	}
}

func TestServerStopsInTime(t *testing.T) {
	const (
		busyRequest = "a request was not finished when the server stopped"
		busyJob     = `"a job was not finished when the server stopped, and begins again after the next start","job":"sale.sold"`
		inUse       = "a connection to the database was still in use when the server stopped"
	)
	old := kinds
	defer func(p time.Duration) { patience, kinds = p, old }(patience)

	began := make(chan bool, 1)
	hold := func(pool *pgxpool.Pool) func(context.Context, db.Actor, int64) error {
		return func(context.Context, db.Actor, int64) error { // it does not listen, and has a connection
			return pool.AcquireFunc(context.Background(), func(conn *pgxpool.Conn) error {
				began <- true
				_, err := conn.Exec(context.Background(), "select pg_sleep(20)")
				return err
			})
		}
	}
	listens := func(*pgxpool.Pool) func(context.Context, db.Actor, int64) error {
		return func(ctx context.Context, _ db.Actor, _ int64) error {
			began <- true
			<-ctx.Done()
			return ctx.Err()
		}
	}
	hangs := func(*pgxpool.Pool) func(context.Context, db.Actor, int64) error {
		return func(context.Context, db.Actor, int64) error { began <- true; select {} }
	}
	for _, c := range []struct {
		name        string
		patience    time.Duration
		do          func(*pgxpool.Pool) func(context.Context, db.Actor, int64) error
		job, asks   bool
		least, most time.Duration
		want, not   []string
		state       string
	}{
		// First, because what the others leave behind in this process still writes to the log.
		{"a long job listens, with the real times", patience, listens, true, false, 4 * time.Second, patience,
			nil, []string{busyRequest, busyJob, inUse, "ERROR"}, "available"},
		{"a job has a connection and does not listen", 500 * time.Millisecond, hold, true, false, 0, 2 * time.Second,
			[]string{busyJob, inUse}, []string{busyRequest}, "running"},
		{"a job does not listen, and the queue wants to begin it again", 500 * time.Millisecond, hangs, true, false, 0, 2 * time.Second,
			[]string{busyJob, `"a job was to begin again although it still runs here, so that has to wait","job":"sale.sold"`}, []string{busyRequest, inUse, "start the server again"}, "scheduled"},
		{"a request has a connection", 500 * time.Millisecond, hold, false, true, 0, 2 * time.Second,
			[]string{busyRequest, inUse}, []string{busyJob}, ""},
	} {
		t.Run("jobs/S9 "+c.name, func(t *testing.T) {
			address, do, _ := prepared(t)
			t.Setenv("PF_OWNER_DATABASE_URL", address)
			at, err := pgx.ParseConfig(address)
			if err != nil {
				t.Fatal("the address cannot be read")
			}
			owner := dbtest.As(t, at.Database, "pharmaflow_owner")
			if _, err := db.Migrate(t.Context(), owner); err != nil {
				t.Fatal(err)
			}
			if _, err := owner.Exec(t.Context(), `insert into org.organization (name) values ('g');
				insert into org.legal_entity (organization_id, name) values (1, 'a'); insert into org.shop (legal_entity_id, name) values (1, 'one')`); err != nil {
				t.Fatal(err)
			}
			patience = c.patience
			var pool *pgxpool.Pool // of the server, once it answers
			kinds = func(p *pgxpool.Pool, _ *files.Store) []jobs.Work {
				pool = p
				return []jobs.Work{{Kind: "sale.sold", Do: c.do(p)}}
			}
			dir := t.TempDir()
			t.Setenv("PF_LOG_DIR", dir)
			t.Setenv("PF_DATABASE_URL", asServer(t, at.Database))
			l, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			listen := l.Addr().String()
			_ = l.Close()
			t.Setenv("PF_LISTEN", listen)
			ctx, stop := context.WithCancel(t.Context())
			defer stop()
			ended := make(chan int, 1)
			go func() { ended <- run(ctx, []string{"serve"}, io.Discard, io.Discard) }()
			ask := func() (int, error) {
				answer, err := browser.Get("http://" + listen + "/api/health")
				if err != nil {
					return 0, err
				}
				return answer.StatusCode, answer.Body.Close()
			}
			for tries := 0; ; tries++ {
				if code, err := ask(); err == nil && code == http.StatusOK {
					break
				} else if tries == 100 {
					t.Fatal("the server does not start: ", code, err)
				}
				time.Sleep(50 * time.Millisecond)
			}
			if c.job {
				if err := db.New(dbtest.As(t, at.Database, "pharmaflow_app")).Write(t.Context(), db.Actor{Shop: 1, Staff: 7}, func(ctx context.Context, tx *db.Tx) error {
					return jobs.Add(ctx, tx, "sale.sold", 5)
				}); err != nil {
					t.Fatal(err)
				}
				soon.From(t, "the begin of the job", began)
				if c.state == "scheduled" { // as the queue of another program does, which thinks that this one is gone
					if _, err := owner.Exec(t.Context(), "update platform.river_job set state = 'available'"); err != nil {
						t.Fatal(err)
					}
					for end, state := time.Now().Add(20*time.Second), ""; state != "scheduled"; time.Sleep(50 * time.Millisecond) {
						if err := owner.QueryRow(t.Context(), "select state from platform.river_job").Scan(&state); err != nil || time.Now().After(end) {
							t.Fatal(state, err)
						}
					}
					if len(began) > 0 {
						t.Error("jobs/S8 it began twice")
					}
				}
			}
			if c.asks {
				// The request gets a connection that is open and never asked anything, so that its query waits for the
				// lock. One that is still being opened is not in use: the pool gives it up at once.
				pool.Reset()
				var open []*pgxpool.Conn
				for range 3 { // the queue may take some
					conn, err := pool.Acquire(t.Context())
					if err != nil {
						t.Fatal(err)
					}
					open = append(open, conn)
				}
				do("begin")
				do("lock table pg_catalog.pg_proc in access exclusive mode")
				for _, conn := range open {
					conn.Release()
				}
				go func() { _, _ = ask() }()
				do(`do $$ begin
					for i in 1..2000 loop
						perform pg_stat_clear_snapshot();
						if exists (select from pg_stat_activity where datname = current_database() and query like '%DatabaseVersion%'
							and wait_event_type = 'Lock' and pid <> pg_backend_pid()) then return; end if;
						perform pg_sleep(0.01);
					end loop;
					raise 'the request does not wait for the lock';
				end $$`)
			}
			begin := time.Now()
			stop()
			if code := soon.From(t, "the end of the server", ended); code != 0 {
				t.Error("exit code", code)
			}
			if took := time.Since(begin); took < c.least || took > c.most {
				t.Errorf("it took %s, want %s to %s", took, c.least, c.most)
			}
			if c.asks {
				do("rollback")
			}
			var text string
			for line := range strings.Lines(read(t, dir)) {
				if !strings.Contains(line, "the disk with the folder of this log") { // this machine may be full
					text += line
				}
			}
			for _, want := range append(c.want, `"server stopped"`) {
				if !strings.Contains(text, want) {
					t.Errorf("%s is not in %s", want, text)
				}
			}
			for _, not := range c.not {
				if strings.Contains(text, not) {
					t.Errorf("%s is in %s", not, text)
				}
			}
			if c.state != "" {
				var state string
				if err := owner.QueryRow(t.Context(), "select state from platform.river_job").Scan(&state); err != nil || state != c.state {
					t.Errorf("the job is %s, want %s: %v", state, c.state, err)
				}
			}
		})
	}
}
