package files

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"iter"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// odd is a storage that does something else when a test says so.
type odd struct {
	place
	storing  func(ctx context.Context, name string, data []byte) error
	reading  func(ctx context.Context, name string) ([]byte, error)
	removing func(ctx context.Context, name string) error
	listing  func()
}

func (o *odd) put(ctx context.Context, name string, data []byte) error {
	if o.storing != nil {
		return o.storing(ctx, name, data)
	}
	return o.place.put(ctx, name, data)
}

func (o *odd) open(ctx context.Context, name string) ([]byte, error) {
	if o.reading != nil {
		return o.reading(ctx, name)
	}
	return o.place.open(ctx, name)
}

func (o *odd) remove(ctx context.Context, name string, start func() error) error {
	if o.removing == nil {
		return o.place.remove(ctx, name, start)
	}
	if err := start(); err != nil {
		return err
	}
	return o.removing(ctx, name)
}

func (o *odd) list(ctx context.Context) iter.Seq2[Kept, error] {
	if o.listing != nil {
		o.listing()
	}
	return o.place.list(ctx)
}

func now() error { return nil }

// old makes a file one that has had no row for long enough, after a comparison that allows to remove it.
func old(t *testing.T, owner *pgxpool.Pool, name string) {
	t.Helper()
	run(t, owner, `update platform.file_check set written = pg_current_xact_id(), epoch = coalesce(epoch, gen_random_uuid()), alone = true, started_at = now(), busy_until = null,
			finished_at = now(), removal_ended_at = null, outcome = 'good', files = 1, loose = 1, rows_checked = 1, missing = 0, damaged = 0, unreadable = 0;
		insert into platform.file_loose select '`+name+`', now(), now() - interval '30 days', 4, started_at, epoch from platform.file_check
			on conflict (storage_key) do update set first_seen = excluded.first_seen, times = 4, seen = excluded.seen, epoch = excluded.epoch`)
}

func oddly(s *Shelf) *odd {
	o := &odd{place: s.store.place}
	s.store.place = o
	return o
}

// adding calls Add for a logo. The one who refers to it says whether it came that far.
func adding(t *testing.T, s *Shelf, content []byte) (referred bool, err error) {
	t.Helper()
	_, err = s.Add(t.Context(), who, Logo, bytes.NewReader(content), "file.added", "", func(context.Context, *db.Tx, int64) error { referred = true; return nil })
	return referred, err
}

// sentAgain wants an Add that saved nothing and says that the file can be sent again.
func sentAgain(t *testing.T, id string, owner *pgxpool.Pool, referred bool, err error) {
	t.Helper()
	if !errors.Is(err, ErrUnavailable) || referred || text(t, owner, rows) != "0" {
		t.Errorf("%s: %v, %s rows, the row of the caller changed: %v", id, err, text(t, owner, rows), referred)
	}
}

const claims = "select count(*) from platform.file_claim"

func TestSlowStorageHoldsNoConnection(t *testing.T) {
	s, owner := shelf(t)
	s.wait, s.limit = 200*time.Millisecond, time.Minute
	o := oddly(s)
	begun, goOn := make(chan struct{}, 9), make(chan struct{})
	o.storing = func(ctx context.Context, name string, data []byte) error {
		begun <- struct{}{}
		select {
		case <-goOn:
			return o.place.put(ctx, name, data)
		case <-ctx.Done():
			return &trouble{why: errDisk, cause: ctx.Err()}
		}
	}
	ends := make(chan error, MostStored)
	for i := range byte(MostStored) {
		go func() {
			_, err := s.Add(context.Background(), who, Logo, bytes.NewReader(append(pdf[:len(pdf):len(pdf)], i)), "file.added", "", refer)
			ends <- err
		}()
	}
	for range MostStored {
		soon.From(t, "files/S29 the storage is asked", begun)
	}
	if got := text(t, owner, "select count(*) from pg_stat_activity where usename <> current_user and datname = current_database() and state <> 'idle'"); got != "0" {
		t.Error("files/S29 connections that work while the storage does not answer:", got)
	}
	if got := text(t, owner, claims); got != "2" {
		t.Errorf("files/S29 files/S30 %s names are claimed before the storage answers", got)
	}
	if referred, err := adding(t, s, pdf); !errors.Is(err, ErrBusy) || referred || len(begun) != 0 {
		t.Errorf("files/S29 one more than there is room for: %v, asked the storage %d times", err, len(begun))
	}
	close(goOn)
	for range MostStored {
		if err := soon.From(t, "files/S29 the end of Add", ends); err != nil {
			t.Error("files/S29", err)
		}
	}
	if got := text(t, owner, claims); got != "0" {
		t.Errorf("files/S29 files/S32 %s claims stay beside their rows", got)
	}
	// A storage that never answers is given up, and gives its place back.
	o.storing = nil
	s.limit = 100 * time.Millisecond
	o.place.(*folder).wait = 20 * time.Second
	began, after := time.Now(), hanging(t, o.place.(*folder), nameOf(pdf), nothing)
	for range MostStored + 1 {
		if referred, err := adding(t, s, pdf); !errors.Is(err, ErrUnavailable) || referred {
			t.Error("files/S29 it does not answer at all:", err)
		}
	}
	if took := time.Since(began); took > 15*time.Second {
		t.Error("files/S29 it is given up only after", took)
	}
	after()
	s.limit = time.Minute
	if _, err := adding(t, s, pdf); err != nil {
		t.Error("files/S29 it answers again:", err)
	}
}

func TestRemoveOnlyWhatNobodyHas(t *testing.T) {
	s, owner := shelf(t)
	o := oddly(s)
	name := nameOf(pdf)
	old(t, owner, name)
	remove := func(want bool, when string) {
		t.Helper()
		removed, err := s.remove(t.Context(), name)
		if there := s.store.Verify(t.Context(), name) == nil; err != nil || removed != want || there == want {
			t.Errorf("files/S30 %s: removed %v, there %v, %v", when, removed, there, err)
		}
	}
	o.storing = func(ctx context.Context, name string, data []byte) error {
		err := o.place.put(ctx, name, data)
		old(t, owner, name) // a comparison saw it meanwhile
		remove(false, "it is stored and has no row yet")
		return err
	}
	if _, err := adding(t, s, pdf); err != nil {
		t.Fatal("files/S30", err)
	}
	o.storing = nil
	old(t, owner, name)
	remove(false, "a shop has it")
	run(t, owner, `drop index org.organization_only_one; insert into org.organization (name) values ('another'); insert into org.legal_entity (organization_id, name) values (2, 'c')`)
	for _, whose := range []string{"organization_id = 1, legal_entity_id = 2, shop_id = 3", "organization_id = 1, legal_entity_id = 1, shop_id = null", "organization_id = 2, legal_entity_id = 3, shop_id = null"} {
		run(t, owner, "update platform.file_object set "+whose)
		remove(false, "only a row of others has it: "+whose)
	}
	run(t, owner, "update platform.file_object set deleted_at = now()")
	remove(true, "its only row was deleted")
	if _, err := adding(t, s, pdf); err != nil || s.store.Verify(t.Context(), name) != nil {
		t.Error("files/S30 the same content again:", err)
	}
}

func TestRemovalThatMayStillHappen(t *testing.T) {
	stopped, stop := context.WithCancel(context.Background())
	for what, c := range map[string]struct {
		ctx context.Context
		ask func(ctx context.Context) error
	}{
		"the answer is late":     {context.Background(), func(context.Context) error { return &trouble{why: errNoAnswer} }},
		"the program is stopped": {stopped, func(ctx context.Context) error { stop(); return ctx.Err() }},
	} {
		s, owner := shelf(t)
		o := oddly(s)
		name := nameOf(pdf)
		old(t, owner, name)
		if err := o.put(t.Context(), name, pdf); err != nil {
			t.Fatal(err)
		}
		o.removing = func(ctx context.Context, _ string) error { return c.ask(ctx) }
		if removed, err := s.remove(c.ctx, name); removed || err == nil {
			t.Errorf("files/S31 %s: removed %v, %v", what, removed, err)
		}
		if removed, err := s.remove(t.Context(), name); removed || err != nil {
			t.Errorf("files/S31 %s, and another one removes it: %v, %v", what, removed, err)
		}
		stored := false
		o.storing = func(ctx context.Context, name string, data []byte) error {
			stored = true
			return o.place.put(ctx, name, data)
		}
		referred, err := adding(t, s, pdf)
		if sentAgain(t, "files/S31 "+what, owner, referred, err); stored {
			t.Errorf("files/S31 %s: the storage was asked", what)
		}
		if got := text(t, owner, "select until between now() + interval '50 minutes' and now() + interval '1 hour' from platform.file_claim where removing"); got != "true" {
			t.Errorf("files/S31 %s: it does not end after an hour: %q", what, got)
		}
		if err := o.place.remove(t.Context(), name, now); err != nil { // now it happens
			t.Fatal(err)
		}
		run(t, owner, "update platform.file_claim set until = clock_timestamp()")
		if _, err := adding(t, s, pdf); err != nil || s.store.Verify(t.Context(), name) != nil {
			t.Errorf("files/S31 %s, an hour later: %v", what, err)
		}
		if got := text(t, owner, claims); got != "0" {
			t.Errorf("files/S31 %s: %s claims that are over stay", what, got)
		}
	}
}

func TestClaimThatEnded(t *testing.T) {
	s, owner := shelf(t)
	o := oddly(s)
	o.storing = func(ctx context.Context, name string, data []byte) error {
		err := o.place.put(ctx, name, data)
		run(t, owner, "update platform.file_claim set until = clock_timestamp()")
		return err
	}
	referred, err := adding(t, s, pdf)
	sentAgain(t, "files/S32 it took longer than the claim", owner, referred, err)
	for _, sql := range []string{"select id from platform.file_claim", "insert into platform.file_claim (storage_key) values ('')", "update platform.file_claim set until = now()", "delete from platform.file_claim"} {
		err := s.db.Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) error { _, err := tx.Exec(ctx, sql); return err })
		if pg, ok := errors.AsType[*pgconn.PgError](err); !ok || pg.Code != "42501" {
			t.Errorf("files/S32 the server may %s: %v", sql, err)
		}
	}
}

// waits returns when somebody waits for the lock on a name, and fails when the one who should do so ends instead.
func waits[T any](t *testing.T, owner *pgxpool.Pool, who string, ended <-chan T) {
	t.Helper()
	for end := time.Now().Add(time.Minute); text(t, owner, "select count(*) from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())") == "0"; {
		select {
		case got := <-ended:
			t.Fatalf("%s did not wait for the other: %+v", who, got)
		case <-time.After(10 * time.Millisecond):
			if time.Now().After(end) {
				t.Fatal(who, "neither waits nor ends")
			}
		}
	}
}

// The claim is over after add_file took it and before the row is saved. Only the lock in add_file is left then.
func TestClaimThatEndsBeforeTheRowIsSaved(t *testing.T) {
	s, owner := shelf(t)
	o := oddly(s)
	old(t, owner, nameOf(pdf))
	type end struct {
		removed bool
		err     error
	}
	removal := make(chan end, 1)
	add := func(left time.Duration) error {
		o.storing = func(ctx context.Context, name string, data []byte) error {
			err := o.place.put(ctx, name, data)
			run(t, owner, fmt.Sprintf("update platform.file_claim set until = clock_timestamp() + interval '%d ms'", left.Milliseconds()))
			return err
		}
		_, err := s.Add(t.Context(), who, Logo, bytes.NewReader(pdf), "file.added", "", func(context.Context, *db.Tx, int64) error {
			time.Sleep(left) // it began before this
			go func() {
				removed, err := s.remove(t.Context(), nameOf(pdf))
				removal <- end{removed, err}
			}()
			waits(t, owner, "files/S28 the one who removes", removal)
			return nil
		})
		return err
	}
	err := add(time.Second)
	for left := 4 * time.Second; errors.Is(err, errLate) && left < time.Minute; left *= 4 { // a busy machine
		err = add(left)
	}
	if err != nil {
		t.Fatal("files/S28", err)
	}
	if got := soon.From(t, "files/S28 the answer of remove", removal); got.removed || got.err != nil {
		t.Errorf("files/S28 it removes a file whose row was being saved: %+v", got)
	}
	if there := s.store.Verify(t.Context(), nameOf(pdf)); there != nil || text(t, owner, rows) != "1" {
		t.Errorf("files/S28 %s rows, and the file: %v", text(t, owner, rows), there)
	}
}

// Two rows of the same content share one file, so one can be removed while the other is added.
func TestFileRemovedMeanwhile(t *testing.T) {
	again := func(s *Shelf) {
		t.Helper()
		if _, err := adding(t, s, pdf); err != nil || s.store.Verify(t.Context(), nameOf(pdf)) != nil {
			t.Error("files/S28 sent again, it is not there:", err)
		}
	}
	s, owner := shelf(t)
	old(t, owner, nameOf(pdf))
	other, err := owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = other.Rollback(context.Background()) }()
	if _, err := other.Exec(t.Context(), "select platform.claim_removal($1)", nameOf(pdf)); err != nil {
		t.Fatal(err)
	}
	type end struct {
		referred bool
		err      error
	}
	added := make(chan end, 1)
	go func() {
		referred, err := adding(t, s, pdf)
		added <- end{referred, err}
	}()
	waits(t, owner, "files/S28 the one who stores", added)
	if err := other.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	got := soon.From(t, "files/S28 the answer of Add", added)
	sentAgain(t, "files/S28 somebody removes it", owner, got.referred, got.err)
	run(t, owner, "select platform.end_removal(id) from platform.file_claim")
	again(s)

	// An order to remove it from long ago reaches the storage only now, or the storage does not say.
	for what, spoil := range map[string]func(o *odd){
		"it goes after it was stored": func(o *odd) {
			o.storing = func(ctx context.Context, name string, data []byte) error {
				return errors.Join(o.place.put(ctx, name, data), o.place.remove(ctx, name, now))
			}
		},
		"nobody says whether it is there": func(o *odd) {
			o.reading = func(ctx context.Context, _ string) ([]byte, error) {
				<-ctx.Done()
				return nil, &trouble{why: errDisk, cause: ctx.Err()}
			}
		},
	} {
		s, owner := shelf(t)
		s.check = 200 * time.Millisecond
		o := oddly(s)
		spoil(o)
		began := time.Now()
		referred, err := adding(t, s, pdf)
		if sentAgain(t, "files/S28 "+what, owner, referred, err); time.Since(began) > 30*time.Second {
			t.Errorf("files/S28 %s: it waits too long", what)
		}
		o.storing, o.reading = nil, nil
		again(s)
	}
}

func TestActionOfTheCaller(t *testing.T) {
	s, owner := shelf(t)
	for want, said := range map[error][2]string{audit.ErrAction: {"No Action", ""}, audit.ErrReason: {"stock.pictured", " "}} {
		if _, err := s.Add(t.Context(), who, Logo, bytes.NewReader(pdf), said[0], said[1], refer); !errors.Is(err, want) || len(listed(t, s.store)) != 0 {
			t.Errorf("files/S33 %q: %v, %d files stored", said, err, len(listed(t, s.store)))
		}
	}
	run(t, owner, `create table stock.box (shop_id bigint, id bigint); grant insert on stock.box to pharmaflow_app;
		create trigger trace after insert or update or delete on stock.box for each row execute function platform.trace()`)
	_, err := s.Add(t.Context(), who, Prescription, bytes.NewReader(pdf), "stock.pictured", "made up", func(ctx context.Context, tx *db.Tx, _ int64) error {
		_, err := tx.Exec(ctx, "insert into stock.box values (1, 5)")
		return err
	})
	if err != nil {
		t.Fatal("files/S33", err)
	}
	const want = "platform.file_object stock.pictured made up, stock.box stock.pictured made up"
	if got := text(t, owner, "select string_agg(concat_ws(' ', entity, action, reason), ', ' order by id) from platform.audit_log"); got != want {
		t.Errorf("files/S33 the entries say %q, want %q", got, want)
	}
}
