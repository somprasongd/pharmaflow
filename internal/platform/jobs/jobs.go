// Package jobs does work after the data is saved, and goes on with it when the program starts again. The queue is
// in PostgreSQL. This is the only package that knows River, the library that keeps it (ADR 0011).
package jobs

import (
	"context"
	"crypto/rand"
	"errors"
	"log/slog"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivertype"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/jobs/schema"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// Kind names a job after the module that adds it, such as sale.sold. The module declares it as a constant in its
// main file.
type Kind string

var form = regexp.MustCompile(`^[a-z]+\.[a-z_]+$`)

var ErrJob = errors.New("jobs: a job needs a kind such as sale.sold, declared once, and the id of a row")

// Work is what does the jobs of one kind. internal/server has the list.
type Work struct {
	Kind Kind

	// Do gets the shop that added the job and the id that it gave. No transaction is open. It may run more than
	// once for one job, also at the same time, so it looks first whether the work is done already. It returns
	// soon after ctx ends. A panic in a goroutine that it starts is its own to catch.
	Do func(ctx context.Context, who db.Actor, id int64) error

	Limit time.Duration // for one try, a minute when 0
}

// The waits. When the program is killed, its jobs begin again after rescue, or after their own limit if that is
// longer: until then nobody can know that they do not run any more.
var (
	limit  = time.Minute
	rescue = 2 * time.Minute
	soft   = 5 * time.Second // for jobs to finish when the program stops. Then they are told to stop.
)

const (
	atOnce = 2               // jobs at the same time. The pool of a small computer has 4 connections, and selling needs them too.
	stuck  = 5 * time.Second // after its limit, a job that still runs is in the log
)

// args is all that the queue keeps about a job. There is no place for the data of a shop or a customer.
type args struct {
	kind Kind
	Shop int64 `json:"shop"`
	ID   int64 `json:"id"`
}

func (a args) Kind() string { return string(a.kind) }

// Add puts a job in the queue when tx is saved, and not at all when it is not. The id says which row it is about.
// Everything else is in that row.
func Add(ctx context.Context, tx *db.Tx, kind Kind, id int64) error {
	if !form.MatchString(string(kind)) || id <= 0 {
		return ErrJob
	}
	queue, err := adding()
	if err != nil {
		return err
	}
	_, err = queue.InsertTx(ctx, borrowed{tx}, args{kind: kind, Shop: tx.Actor().Shop, ID: id}, nil)
	return err
}

var adding = sync.OnceValues(func() (*river.Client[pgx.Tx], error) {
	return river.NewClient(riverpgxv5.New(nil), &river.Config{Schema: schema.Name, Logger: slog.New(quiet{})})
})

// borrowed is the transaction of a module as River wants it. River runs SQL in it. Only db.Write ends it.
type borrowed struct{ *db.Tx }

var errBorrowed = errors.New("jobs: River may only run SQL in the transaction of a module")

func (borrowed) Begin(context.Context) (pgx.Tx, error) { return nil, errBorrowed }
func (borrowed) Commit(context.Context) error          { return errBorrowed }
func (borrowed) Rollback(context.Context) error        { return errBorrowed }
func (borrowed) Conn() *pgx.Conn                       { return nil }
func (borrowed) LargeObjects() pgx.LargeObjects        { return pgx.LargeObjects{} }
func (borrowed) SendBatch(context.Context, *pgx.Batch) pgx.BatchResults {
	return nil
}
func (borrowed) CopyFrom(context.Context, pgx.Identifier, []string, pgx.CopyFromSource) (int64, error) {
	return 0, errBorrowed
}
func (borrowed) Prepare(context.Context, string, string) (*pgconn.StatementDescription, error) {
	return nil, errBorrowed
}

// Queue is the jobs that this program works on.
type Queue struct {
	stopped <-chan struct{}
	running atomic.Int32
}

// Stopped is closed when the last job has ended after a stop. That can take longer than the program has, because a
// job may not listen to its context, or PostgreSQL may not answer.
func (q *Queue) Stopped() <-chan struct{} { return q.stopped }

// Busy reports whether a job is running. When the program ends now, that one begins again after the next start.
func (q *Queue) Busy() bool { return q.running.Load() > 0 }

// Start works on the jobs until ctx ends.
func Start(ctx context.Context, pool *pgxpool.Pool, list ...Work) (*Queue, error) {
	q := &Queue{}
	if len(list) == 0 { // River does not start without work
		none := make(chan struct{})
		close(none)
		q.stopped = none
		return q, nil
	}
	workers := river.NewWorkers()
	for _, one := range list {
		if !form.MatchString(string(one.Kind)) || one.Do == nil {
			return nil, ErrJob
		}
		river.AddWorkerArgs(workers, args{kind: one.Kind}, &worker{one: one, running: &q.running})
	}
	client, err := river.NewClient(riverpgxv5.New(pool), &river.Config{
		Schema:  schema.Name,
		ID:      rand.Text(), // or River takes the name of the computer, which can be that of a person
		Logger:  slog.New(quiet{}),
		Workers: workers,
		Queues:  map[string]river.QueueConfig{river.QueueDefault: {MaxWorkers: atOnce}},

		JobTimeout:           limit,
		RescueStuckJobsAfter: rescue,
		SoftStopTimeout:      soft,
		JobStuckThreshold:    stuck,

		DiscardedJobRetentionPeriod: -1,         // a job that failed for good stays until somebody looks at it
		ReindexerIndexNames:         []string{}, // needs the owner of the tables, and there are few jobs

		ErrorHandler: failures{},
		JobStuckHandler: func(ctx context.Context, p river.JobStuckHandlerParams) river.JobStuckHandlerResult {
			log.Error(ctx, "a job does not stop although its time is over", log.Job(p.Kind))
			// It keeps its place, or jobs like it would take every connection from the till.
			return river.JobStuckHandlerResult{}
		},
	})
	if err != nil {
		return nil, err
	}
	if err := client.Start(ctx); err != nil {
		return nil, err
	}
	q.stopped = client.Stopped()
	return q, nil
}

type worker struct {
	river.WorkerDefaults[args]
	one     Work
	running *atomic.Int32
}

func (w *worker) Timeout(*river.Job[args]) time.Duration { return w.one.Limit }

func (w *worker) Work(ctx context.Context, job *river.Job[args]) error {
	err := w.do(ctx, db.Actor{Shop: job.Args.Shop, Job: string(w.one.Kind)}, job.Args.ID)
	switch {
	case err == nil:
		return nil
	case errors.Is(ctx.Err(), context.Canceled): // the program stops. River then puts the job back and does not count this try.
		return context.Canceled
	}
	return &failed{err}
}

// do also catches a panic. River would do that too, but write the value into its table and its log.
func (w *worker) do(ctx context.Context, who db.Actor, id int64) (err error) {
	w.running.Add(1)
	defer func() {
		w.running.Add(-1)
		if r := recover(); r != nil {
			err = log.Caught(r)
		}
	}()
	return w.one.Do(ctx, who, id)
}

// failed is what River keeps of an error, whose own text can quote a row.
type failed struct{ cause error }

func (f *failed) Error() string { return "failed, the log of the server says why" }
func (f *failed) Unwrap() error { return f.cause }

// failures writes to the log why a job failed. River then tries it again, later each time, for about three weeks.
type failures struct{}

func (failures) HandleError(ctx context.Context, job *rivertype.JobRow, err error) *river.ErrorHandlerResult {
	if job.Attempt < job.MaxAttempts {
		log.Error(ctx, "a job failed and will be tried again", log.Job(job.Kind), log.Err(err))
	} else {
		log.Error(ctx, "a job failed for the last time", log.Job(job.Kind), log.Err(err))
	}
	return nil
}

// HandlePanic is for a mistake in River: do catches ours.
func (f failures) HandlePanic(ctx context.Context, job *rivertype.JobRow, value any, _ string) *river.ErrorHandlerResult {
	return f.HandleError(ctx, job, log.Caught(value))
}

// quiet passes on only what River calls an error, but not that a stop ended one of its own queries. The log keeps the
// place of such a line and not its text.
type quiet struct{}

func (quiet) Enabled(_ context.Context, l slog.Level) bool { return l >= slog.LevelError }
func (quiet) Handle(ctx context.Context, r slog.Record) error {
	stop := false
	r.Attrs(func(a slog.Attr) bool {
		stop = strings.Contains(a.Value.String(), context.Canceled.Error())
		return !stop
	})
	if stop {
		return nil
	}
	return slog.Default().Handler().Handle(ctx, r)
}
func (q quiet) WithAttrs([]slog.Attr) slog.Handler { return q }
func (q quiet) WithGroup(string) slog.Handler      { return q }
