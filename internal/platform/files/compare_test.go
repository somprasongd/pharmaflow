package files

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"iter"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/files/internal/filesdb"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

const (
	outcome = "select concat_ws(' ', outcome, finished_at is not null, files, loose, rows_checked, missing, damaged) from platform.file_check"
	again   = "update platform.file_check set written = pg_current_xact_id(), started_at = started_at - interval '7 days', busy_until = null"
	goOn    = "update platform.file_check set written = pg_current_xact_id(), busy_until = null"
)

func compare(t *testing.T, s *Shelf) {
	t.Helper()
	if err := s.Compare(t.Context()); err != nil {
		t.Fatal("files/S38", err)
	}
}

// Nothing here tells a shop what others have, and nobody uses the claim of somebody else.
func TestWhoseClaimItIs(t *testing.T) {
	s, owner := shelf(t)
	name := nameOf(pdf)
	in := func(shop int64, do func(context.Context, *filesdb.Queries) (int64, error)) (got int64) {
		t.Helper()
		if err := s.db.Write(t.Context(), db.Actor{Shop: shop, Staff: 7}, func(ctx context.Context, tx *db.Tx) (err error) { got, err = do(ctx, filesdb.New(tx)); return err }); err != nil {
			t.Fatal("files/S35", err)
		}
		return got
	}
	claim := func(ctx context.Context, q *filesdb.Queries) (int64, error) { return q.ClaimFile(ctx, name) }
	first, second := in(1, claim), in(1, claim)
	if first <= 0 || second <= 0 || max(first-second, second-first) < 1_000_000 {
		t.Errorf("files/S35 the numbers of two claims can be guessed: %d, %d", first, second)
	}
	add := func(ctx context.Context, q *filesdb.Queries) (int64, error) {
		return q.AddFile(ctx, filesdb.AddFileParams{Claim: first, Kind: "logo", StorageKey: name, Mime: "application/pdf", Size: 1})
	}
	run(t, owner, "alter table platform.file_object disable trigger trace") // it wants an action
	if in(3, add) != 0 || in(1, add) == 0 {
		t.Error("files/S35 shop 3 adds a row with the claim of shop 1, or shop 1 cannot")
	}
	run(t, owner, "update platform.file_object set deleted_at = now(); delete from platform.file_claim")
	old(t, owner, name)
	for what, ask := range map[string]func(context.Context, *filesdb.Queries) (int64, error){
		"claims a removal": func(ctx context.Context, q *filesdb.Queries) (int64, error) { return q.ClaimRemoval(ctx, name) },
		"asks which have no row": func(ctx context.Context, q *filesdb.Queries) (int64, error) {
			return q.NoteFiles(ctx, filesdb.NoteFilesParams{Names: []string{name}, Modified: make([]pgtype.Timestamptz, 1)})
		},
		"reads the names of all": func(ctx context.Context, q *filesdb.Queries) (int64, error) {
			page, err := q.FilesToCheck(ctx, 0)
			return int64(len(page)), err
		},
	} {
		run(t, owner, "update platform.file_object set deleted_at = case when "+fmt.Sprint(what == "reads the names of all")+" then null else now() end")
		if got := in(1, ask); got != 0 || text(t, owner, claims) != "0" {
			t.Errorf("files/S35 a shop %s: %d", what, got)
		}
	}
	run(t, owner, "update platform.file_object set deleted_at = now()")
	for _, young := range []string{"times = 3", "times = 4, first_seen = now() - interval '29 days'"} {
		run(t, owner, "update platform.file_loose set "+young)
		if removed, err := s.remove(t.Context(), name); removed || err != nil {
			t.Errorf("files/S35 a file goes with %s: %v", young, err)
		}
	}
}

func TestRemovalEndsInTime(t *testing.T) {
	for what, c := range map[string]struct {
		open    bool
		removed bool
		spoil   func(s *Shelf, o *odd, stop func()) (after func())
	}{
		"its turn does not come": {spoil: func(s *Shelf, o *odd, _ func()) func() {
			s.going = 300 * time.Millisecond
			return hanging(t, o.place.(*folder), nameOf(pdf), nothing)
		}},
		"the machine slept meanwhile": {spoil: func(*Shelf, *odd, func()) func() { return func() {} }},
		"the storage refuses": {spoil: func(_ *Shelf, o *odd, _ func()) func() {
			o.removing = func(context.Context, string) error { return &trouble{why: errLogin} }
			return func() {}
		}},
		"the caller is gone after it": {removed: true, spoil: func(_ *Shelf, o *odd, stop func()) func() {
			o.removing = func(ctx context.Context, name string) error { defer stop(); return o.place.remove(ctx, name, now) }
			return func() {}
		}},
		"it does not end": {open: true, spoil: func(s *Shelf, o *odd, _ func()) func() {
			s.going = 300 * time.Millisecond
			o.removing = func(ctx context.Context, _ string) error {
				<-ctx.Done()
				return &trouble{why: errDisk, cause: ctx.Err()}
			}
			return func() {}
		}},
	} {
		s, owner := shelf(t)
		o := oddly(s)
		old(t, owner, nameOf(pdf))
		if err := o.put(t.Context(), nameOf(pdf), pdf); err != nil {
			t.Fatal("files/S36", err)
		}
		ctx, stop := context.WithCancel(t.Context())
		began, after := time.Now(), c.spoil(s, o, stop)
		if what == "the machine slept meanwhile" { // the storage is asked too late, although no timer ran out
			open, err := s.store.removeBefore(ctx, nameOf(pdf), time.Now().Add(-time.Second))
			if open || !errors.Is(err, errTooLate) {
				t.Errorf("files/S36 %s: may still happen %v, %v", what, open, err)
			}
		} else if removed, err := s.remove(ctx, nameOf(pdf)); removed != c.removed || (err == nil) != c.removed {
			t.Errorf("files/S36 %s: removed %v, %v", what, removed, err)
		}
		if took := time.Since(began); took > 30*time.Second {
			t.Errorf("files/S36 %s: it takes %s", what, took)
		}
		if got := text(t, owner, claims); (got == "1") != c.open {
			t.Errorf("files/S36 %s: %s claims stay", what, got)
		}
		after()
		if there := s.store.Verify(t.Context(), nameOf(pdf)) == nil; there == c.removed {
			t.Errorf("files/S36 %s: the file is there: %v", what, there)
		}
		stop()
	}
}

func TestClockSetBackAfterAClaim(t *testing.T) {
	s, owner := shelf(t)
	run(t, owner, "insert into platform.file_claim (storage_key, removing, until) values ('"+nameOf(pdf)+"', true, now() + interval '5 hours')")
	referred, err := adding(t, s, pdf)
	sentAgain(t, "files/S37 it may still be removed", owner, referred, err)
	if got := text(t, owner, "select until between now() + interval '50 minutes' and now() + interval '1 hour' from platform.file_claim"); got != "true" {
		t.Error("files/S37 the claim does not end an hour from now")
	}
}

func TestCompare(t *testing.T) {
	s, owner := shelf(t)
	s.again = time.Millisecond
	o := oddly(s)
	add(t, s, Prescription, pdf)
	gone, broken := add(t, s, Logo, jpegOf(t, 1)), add(t, s, Logo, jpegOf(t, 2))
	name := func(id int64) string {
		return text(t, owner, "select storage_key from platform.file_object where id = $1", id)
	}
	if err := o.put(t.Context(), nameOf(pdf), pdf); err != nil { // no row has it
		t.Fatal("files/S38", err)
	}
	compare(t, s)
	if got := text(t, owner, outcome); got != "good t 4 1 3 0 0" {
		t.Error("files/S38 all is well:", got)
	}
	if got := text(t, owner, "select string_agg(storage_key, ' ') from platform.file_loose"); got != nameOf(pdf) {
		t.Error("files/S38 the files without a row:", got)
	}

	asked := map[string]int{}
	o.reading = func(ctx context.Context, name string) ([]byte, error) {
		if asked[name]++; asked[name] < 3 {
			return nil, ErrMissing
		}
		return o.place.open(ctx, name)
	}
	s.store.place = &checked{o}
	run(t, owner, again)
	compare(t, s)
	if got := text(t, owner, outcome); got != "good t 4 1 3 0 0" {
		t.Error("files/S38 the third answer is right:", got)
	}
	o.reading, s.store.place = nil, o

	if err := errors.Join(s.store.Remove(t.Context(), name(gone)), o.put(t.Context(), name(broken), []byte("made up"))); err != nil {
		t.Fatal("files/S38", err)
	}
	was := text(t, owner, "select string_agg(f::text, ' ' order by id) from platform.file_object f")
	run(t, owner, again)
	KnownToLog()
	dir := t.TempDir()
	done := log.Open(dir)
	compare(t, s)
	done()
	if got := text(t, owner, outcome); got != "problems t 3 1 3 1 1" {
		t.Error("files/S38 one is gone and one is damaged:", got)
	}
	if text(t, owner, "select string_agg(f::text, ' ' order by id) from platform.file_object f") != was {
		t.Error("files/S38 the comparison changed a row")
	}
	line, err := fs.ReadFile(os.DirFS(dir), "pharmaflow-000001.log")
	if said := string(line); err != nil || !strings.Contains(said, `"level":"ERROR"`) || !strings.Contains(said, `"missing":1,"damaged":1`) || strings.Contains(said, name(gone)) || strings.Contains(said, "prescription") {
		t.Errorf("files/S38 the log says %s, %v", line, err)
	}

	run(t, owner, `insert into platform.file_object (organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size)
		select 1, 1, 1, 'logo', encode(sha256(n::text::bytea), 'hex'), 'image/png', 1 from generate_series(1, 40) n; `+again)
	compare(t, s)
	if got := text(t, owner, "select concat_ws(' ', outcome, finished_at is not null, missing between 11 and 15) from platform.file_check"); got != "many_missing t t" {
		t.Error("files/S38 this looks like another disk, and asking goes on:", got)
	}
	if got := text(t, owner, rows); got != "43" {
		t.Error("files/S38 rows went away:", got)
	}
}

// checked lets Store.Check pass, whose own file would be missing too.
type checked struct{ *odd }

func (c *checked) open(ctx context.Context, name string) ([]byte, error) {
	if data, err := c.place.open(ctx, name); err == nil && len(data) == 32 {
		return data, nil
	}
	return c.odd.open(ctx, name)
}

// partly is a storage whose list breaks off.
type partly struct{ place }

func (p *partly) list(ctx context.Context) iter.Seq2[Kept, error] {
	return func(yield func(Kept, error) bool) {
		for file, err := range p.place.list(ctx) {
			if err != nil || !yield(file, nil) {
				return
			}
			yield(Kept{}, &trouble{why: errNoAnswer})
			return
		}
	}
}

func TestCompareWithoutTheStorage(t *testing.T) {
	s, owner := shelf(t)
	works := s.store.place
	for i := range 3 {
		add(t, s, Logo, jpegOf(t, i+1))
	}
	for what, broken := range map[string]place{"there is no folder": Folder(t.TempDir() + "/gone").place, "the list breaks off": &partly{works}} {
		s.store.place = broken
		run(t, owner, goOn)
		compare(t, s)
		if got := text(t, owner, outcome); got != "unreachable f 0 0 0" {
			t.Errorf("files/S39 %s: %s", what, got)
		}
		if got := text(t, owner, "select busy_until between now() + interval '23 hours' and now() + interval '1 day' from platform.file_check"); got != "true" {
			t.Errorf("files/S39 %s: the next try is not in a day", what)
		}
	}
	s.store.place = works
	run(t, owner, goOn)
	compare(t, s)
	if got := text(t, owner, outcome); got != "good t 3 0 3 0 0" {
		t.Error("files/S39 it answers again:", got)
	}
}

func TestCompareOnceAWeek(t *testing.T) {
	s, owner := shelf(t)
	const turn = "select turn from platform.file_check"
	reads := map[string]int{}
	for i := range 12 {
		add(t, s, Logo, append(pdf[:len(pdf):len(pdf)], strings.Repeat(" ", i)...))
	}
	o := oddly(s)
	o.reading = func(ctx context.Context, name string) ([]byte, error) { reads[name]++; return o.place.open(ctx, name) }
	s.pause = 0 // it stops after each page, as a program that is stopped does
	compare(t, s)
	if got := text(t, owner, outcome); got != "f 12 0 5 0 0" {
		t.Error("files/S40 the first part:", got)
	}
	run(t, owner, "update platform.file_check set written = pg_current_xact_id(), busy_until = now() + interval '30 minutes'")
	compare(t, s)
	if got := text(t, owner, turn); got != "1" {
		t.Error("files/S40 it goes on while another program is busy with it")
	}
	run(t, owner, goOn)
	s.pause = time.Hour
	compare(t, s)
	if got := text(t, owner, outcome); got != "good t 12 0 12 0 0" {
		t.Error("files/S40 the rest:", got)
	}
	for name := range listed(t, s.store) {
		if reads[name] != 1 {
			t.Errorf("files/S40 a file was read %d times", reads[name])
		}
	}
	compare(t, s) // the program starts again
	run(t, owner, "update platform.file_check set written = pg_current_xact_id(), started_at = now() - interval '6 days 23 hours', busy_until = null")
	compare(t, s)
	if got := text(t, owner, turn); got != "2" {
		t.Error("files/S40 it begins before a week is over")
	}
	for i, due := range []string{"now() - interval '7 days'", "now() + interval '1 year'"} { // a clock that was wrong
		run(t, owner, "update platform.file_check set written = pg_current_xact_id(), started_at = "+due+", busy_until = "+due)
		compare(t, s)
		if got := text(t, owner, turn); got != fmt.Sprint(3+i) {
			t.Errorf("files/S40 the last one began at %s, and no other does", due)
		}
	}
	run(t, owner, again)
	o.reading = func(ctx context.Context, name string) ([]byte, error) {
		run(t, owner, "update platform.file_check set written = pg_current_xact_id(), turn = 99")
		return o.place.open(ctx, name)
	}
	if err := s.Compare(t.Context()); !errors.Is(err, errOvertaken) || text(t, owner, "select rows_checked from platform.file_check") != "0" {
		t.Error("files/S40 another program went on with it:", err)
	}
}

func TestSinceWhenAFileHasNoRow(t *testing.T) {
	s, owner := shelf(t)
	name := nameOf(pdf)
	put(t, s.store, pdf)
	const since = "select concat_ws(' ', times, first_seen < now() - interval '1 day') from platform.file_loose"
	seen := func(when, want string) {
		t.Helper()
		compare(t, s)
		if got := text(t, owner, since); got != want {
			t.Errorf("files/S41 %s: %q, want %q", when, got, want)
		}
		run(t, owner, "update platform.file_loose set first_seen = first_seen - interval '7 days', seen = seen - interval '7 days'")
	}
	seen("the first time", "1 f")
	run(t, owner, again)
	seen("a week later", "2 t")
	// What pg_restore does: the same values, written by another transaction.
	run(t, owner, `create table copied as select * from platform.file_check; delete from platform.file_check;
		insert into platform.file_check select * from copied`)
	seen("a backup was restored", "1 f")
	run(t, owner, again)
	seen("a week after that", "2 t")
	if err := os.Chtimes(s.store.place.(*folder).path+"/"+name, time.Now(), time.Now()); err != nil {
		t.Fatal("files/S41", err)
	}
	run(t, owner, again)
	seen("it was stored again", "1 f")
	add(t, s, Logo, pdf)
	run(t, owner, again)
	seen("it has a row", "")
}
