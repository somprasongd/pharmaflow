// Package jobs does work after the data is saved, and goes on with it when the program starts again. The queue is
// in PostgreSQL. This is the only package that knows River, the library that keeps it (ADR 0011).
package jobs

import (
	"context"
	"crypto/rand"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"sync"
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

var ErrJob = errors.New("jobs: a job needs a kind such as sale.sold, listed once with who does it and no limit below 0, and the id of a row")

// Work is what does the jobs of one kind. internal/server has the list.
type Work struct {
	Kind Kind

	// Do gets the shop that added the job and the id that it gave. No transaction is open. It may run more than
	// once for one job, also at the same time, so it looks first whether the work is done already. It returns
	// soon after ctx ends. A panic in a goroutine that it starts is its own to catch.
	Do func(ctx context.Context, who db.Actor, id int64) error

	Limit time.Duration // for one try, a minute when 0

	// Every adds the job by itself, this often and when the program starts, and not while an earlier one waits or runs.
	// Do then gets no shop and the id 0. River forgets the time when the program ends, so for a week Do keeps its own.
	Every time.Duration
}

// The waits. When the program is killed, its jobs begin again after rescue, or after their own limit if that is
// longer: until then nobody can know that they do not run any more.
var (
	limit  = time.Minute
	rescue = 2 * time.Minute
	look   = 30 * time.Second // between two looks for jobs that were given up
	soft   = 5 * time.Second  // for jobs to finish when the program stops. Then they are told to stop.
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
	if !log.IsJob(string(kind)) || id <= 0 {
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

	mu   sync.Mutex
	here map[int64]Kind // the jobs that run in this program, by their number in the queue
}

// Stopped is closed when the last job has ended after a stop. That can take longer than the program has, because a
// job may not listen to its context, or PostgreSQL may not answer. River forgets a job that it began twice, so look
// at Running too.
func (q *Queue) Stopped() <-chan struct{} { return q.stopped }

// Running is the kinds of the jobs that run now. When the program ends, they begin again after the next start.
func (q *Queue) Running() []Kind {
	q.mu.Lock()
	defer q.mu.Unlock()
	return slices.Sorted(maps.Values(q.here))
}

func (q *Queue) runs(job int64) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.here[job] != ""
}

// begin reports whether the job may run, which it may not when it runs here already.
func (q *Queue) begin(job int64, kind Kind) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.here[job] != "" {
		return false
	}
	q.here[job] = kind
	return true
}

func (q *Queue) end(job int64) {
	q.mu.Lock()
	defer q.mu.Unlock()
	delete(q.here, job)
}

// Start works on the jobs until ctx ends.
func Start(ctx context.Context, pool *pgxpool.Pool, list ...Work) (*Queue, error) {
	q := &Queue{here: map[int64]Kind{}}
	workers, known := river.NewWorkers(), map[Kind]bool{}
	var regular []*river.PeriodicJob
	every := map[string]time.Duration{}
	for _, one := range list {
		if !log.IsJob(string(one.Kind)) || known[one.Kind] || one.Do == nil || one.Limit < 0 || one.Every < 0 {
			return nil, ErrJob
		}
		known[one.Kind] = true
		river.AddWorkerArgs(workers, args{kind: one.Kind}, &worker{one: one, queue: q})
		if one.Every > 0 {
			every[string(one.Kind)] = one.Every
			regular = append(regular, river.NewPeriodicJob(river.PeriodicInterval(one.Every),
				func() (river.JobArgs, *river.InsertOpts) { return args{kind: one.Kind}, &unfinished }, &river.PeriodicJobOpts{RunOnStart: true}))
		}
	}
	if len(list) == 0 { // River does not start without work
		none := make(chan struct{})
		close(none)
		q.stopped = none
		return q, waiting(ctx, pool)
	}
	client, err := river.NewClient(riverpgxv5.New(pool), &river.Config{
		Schema:       schema.Name,
		ID:           rand.Text(), // or River takes the name of the computer, which can be that of a person
		Logger:       slog.New(quiet{}),
		Workers:      workers,
		PeriodicJobs: regular,
		Queues:       map[string]river.QueueConfig{river.QueueDefault: {MaxWorkers: atOnce}},

		JobTimeout:           limit,
		RescueStuckJobsAfter: rescue,
		SoftStopTimeout:      soft,
		JobStuckThreshold:    stuck,

		CancelledJobRetentionPeriod: -1, // a job that ended without success stays until somebody looks at it
		DiscardedJobRetentionPeriod: -1,
		ReindexerIndexNames:         []string{}, // needs the owner of the tables, and there are few jobs

		ErrorHandler:    failures{},
		JobStuckHandler: hangs,
	})
	if err != nil {
		return nil, err
	}
	// River itself begins without a word when the database does not answer, and tries for ever.
	if _, err := client.JobList(ctx, river.NewJobListParams().First(1)); err != nil {
		return nil, err
	}
	if err := client.Start(ctx); err != nil {
		return nil, err
	}
	q.stopped = client.Stopped()
	go func() {
		for ctx.Err() == nil {
			if err := errors.Join(ended(ctx, client), late(ctx, client, every)); err != nil && ctx.Err() == nil {
				log.Error(ctx, "the jobs that ended without success cannot be read", log.Err(err))
			}
			select {
			case <-ctx.Done():
			case <-time.After(look):
			}
		}
	}()
	return q, nil
}

// unfinished keeps a second job of the same kind out while there is one that did not end.
var unfinished = river.InsertOpts{UniqueOpts: river.UniqueOpts{ByState: []rivertype.JobState{
	rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRetryable, rivertype.JobStateRunning, rivertype.JobStateScheduled}}}

// hangs is called once for each job that still runs after its limit. It keeps its place, or jobs like it would take
// every connection from the till.
func hangs(ctx context.Context, p river.JobStuckHandlerParams) river.JobStuckHandlerResult {
	log.Error(ctx, "a job does not stop although its time is over, and keeps its place until it ends", log.Job(p.Kind))
	if p.TotalStuckJobs >= atOnce {
		log.Error(ctx, "such jobs have every place, so no job begins any more: start the server again")
	}
	return river.JobStuckHandlerResult{}
}

// waiting writes to the log which jobs wait although this version has no jobs at all.
func waiting(ctx context.Context, pool *pgxpool.Pool) error {
	client, err := river.NewClient(riverpgxv5.New(pool), &river.Config{Schema: schema.Name, Logger: slog.New(quiet{})})
	if err != nil {
		return err
	}
	// River gives rows and not kinds, so this reads all of them, some at a time.
	const page = 1000
	next := river.NewJobListParams().First(page).
		States(rivertype.JobStateAvailable, rivertype.JobStateRetryable, rivertype.JobStateRunning, rivertype.JobStateScheduled)
	told := map[string]bool{}
	for {
		found, err := client.JobList(ctx, next)
		if err != nil {
			return err
		}
		for _, job := range found.Jobs {
			if !told[job.Kind] {
				told[job.Kind] = true
				log.Error(ctx, "jobs wait that this version of the program does not know", log.Job(job.Kind))
			}
		}
		if len(found.Jobs) < page {
			return nil
		}
		next = next.After(found.LastCursor)
	}
}

// untold is a constant, so that no value can become a part of this SQL.
const untold = "metadata ->> 'output' is distinct from (extract(epoch from finalized_at) * 1000000)::bigint::text"

// ended looks for jobs that ended without success since the last look, in the table because River does not tell all of
// them. Each is written to the log once: the job then holds the time that was told, so a new end is told again.
func ended(ctx context.Context, client *river.Client[pgx.Tx]) error {
	which := river.NewJobListParams().First(100).States(rivertype.JobStateDiscarded, rivertype.JobStateCancelled)
	which = which.Where(untold) //nolint:forbidigo // sqlc cannot write a condition for a query of River
	for {
		found, err := client.JobList(ctx, which)
		if err != nil {
			return err
		}
		for _, job := range found.Jobs {
			if job.State == rivertype.JobStateDiscarded && job.Attempt < job.MaxAttempts {
				// River does this to a job that ran when the program was killed, when the next one does not know its
				// kind. It has to wait for one that does.
				if _, err := client.JobRetry(ctx, job.ID); err != nil {
					return err
				}
				continue
			}
			if job.State == rivertype.JobStateCancelled {
				log.Error(ctx, "a job was cancelled in the database. It stays in the database and does not run again", log.Job(job.Kind))
			} else {
				log.Error(ctx, "a job failed for the last time. It stays in the database and does not run again", log.Job(job.Kind))
			}
			if _, err := client.JobUpdate(ctx, job.ID, &river.JobUpdateParams{Output: job.FinalizedAt.UnixMicro()}); err != nil {
				return err
			}
		}
		if len(found.Jobs) < 100 {
			return nil
		}
	}
}

// late begins the regular jobs that wait for a time further away than their interval. Such a time comes from a clock that
// was ahead, and until then the job would keep new ones out.
func late(ctx context.Context, client *river.Client[pgx.Tx], every map[string]time.Duration) error {
	if len(every) == 0 {
		return nil
	}
	which := river.NewJobListParams().First(100).Kinds(slices.Collect(maps.Keys(every))...).
		States(rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRetryable, rivertype.JobStateScheduled)
	found, err := client.JobList(ctx, which)
	if err != nil {
		return err
	}
	for _, job := range found.Jobs {
		if time.Until(job.ScheduledAt) > every[job.Kind]+look {
			if _, err := client.JobRetry(ctx, job.ID); err != nil {
				return err
			}
		}
	}
	return nil
}

type worker struct {
	river.WorkerDefaults[args]
	one   Work
	queue *Queue
}

// Timeout is also what River asks before it gives a job to somebody else, because its program seems to be gone. Below 0
// means not to do that.
func (w *worker) Timeout(job *river.Job[args]) time.Duration {
	if w.queue.runs(job.ID) {
		return -1
	}
	return w.one.Limit
}

// NextRetry lets a regular job that fails wait no longer than its interval. After many failures River would wait days.
func (w *worker) NextRetry(job *river.Job[args]) time.Time {
	next := (&river.DefaultClientRetryPolicy{}).NextRetry(job.JobRow)
	if last := time.Now().Add(w.one.Every); w.one.Every > 0 && next.After(last) {
		return last
	}
	return next
}

func (w *worker) Work(ctx context.Context, job *river.Job[args]) error {
	if !w.queue.begin(job.ID, w.one.Kind) {
		// Somebody else changed its row, such as the River of another program on this database. The one that runs
		// keeps its place until it ends.
		log.Error(ctx, "a job was to begin again although it still runs here, so that has to wait", log.Job(job.Kind))
		return river.JobSnooze(rescue)
	}
	defer w.queue.end(job.ID)
	if n := len(job.Errors); n > 0 && strings.Contains(job.Errors[n-1].Error, "rescued") {
		// This stays in the row, so it says nothing about how the last try ended.
		log.Error(ctx, "a job begins again, and an earlier try never told how it ended", log.Job(job.Kind))
	}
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
	defer func() {
		if r := recover(); r != nil {
			err = log.Caught(r)
			if errors.Is(ctx.Err(), context.Canceled) { // no failure for River, so nobody else tells it
				log.Error(ctx, "the code of a job broke after it was told to stop", log.Job(string(w.one.Kind)), log.Err(err))
			}
		}
	}()
	return w.one.Do(ctx, who, id)
}

// failed is what River keeps of an error, whose own text can quote a row.
type failed struct{ cause error }

func (f *failed) Error() string { return "failed, the log of the server says why" }
func (f *failed) Unwrap() error { return f.cause }

// failures writes to the log why a job failed. River then tries it again, later each time, for about three weeks.
// After the last time, ended says that too.
type failures struct{}

func (failures) HandleError(ctx context.Context, job *rivertype.JobRow, err error) *river.ErrorHandlerResult {
	if job.Attempt < job.MaxAttempts {
		log.Error(ctx, "a job failed and will be tried again", log.Job(job.Kind), log.Err(err))
	} else {
		log.Error(ctx, "a job failed", log.Job(job.Kind), log.Err(err))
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
