package files

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/log"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

const (
	// aged begins the next comparison, and by then the files that the last one saw had no row for long enough.
	aged    = "update platform.file_loose set first_seen = now() - interval '30 days', times = 4; " + again
	removal = "select concat_ws(' ', removed, removal_ended_at is not null, busy_until > now() + interval '23 hours', kept_because) from platform.file_check"
	marks   = "select count(*) from platform.file_loose"
	deleted = "alter table platform.file_object disable trigger trace; update platform.file_object set deleted_at = now()"
)

// removed runs the weekly job and looks at what it removed.
func removed(t *testing.T, s *Shelf, owner *pgxpool.Pool, when, want string, stay int) {
	t.Helper()
	if err := s.Compare(t.Context()); err != nil {
		t.Errorf("files/S42 %s: %v", when, err)
	}
	if got, files := text(t, owner, removal), len(listed(t, s.store)); got != want || files != stay {
		t.Errorf("files/S42 %s: %q with %d files left, want %q with %d", when, got, files, want, stay)
	}
}

func TestFilesWithoutARowGo(t *testing.T) {
	s, owner := shelf(t)
	o := oddly(s)
	add(t, s, Logo, pdf)
	var loose []string
	for i := range 5 {
		loose = append(loose, put(t, s.store, jpegOf(t, i+1)).Name)
	}
	removed(t, s, owner, "they are new, and so is the storage", "0 t f other_database", 6)
	o.reading = func(ctx context.Context, name string) ([]byte, error) {
		if name != marker {
			run(t, owner, "update platform.file_check set written = pg_current_xact_id(), removed = 97") // as if so many went already
		}
		return o.place.open(ctx, name)
	}
	run(t, owner, aged)
	removed(t, s, owner, "no more than 100", "100 t f", 3)
	o.reading = nil

	tried, broken := 0, errors.New("made up")
	o.removing = func(ctx context.Context, name string) error {
		if !slices.Contains(loose, name) {
			return o.place.remove(ctx, name, now)
		}
		tried++
		o.storing = func(context.Context, string, []byte) error { return &trouble{why: errDisk, cause: broken} }
		return &trouble{why: errDisk, cause: broken}
	}
	run(t, owner, aged)
	removed(t, s, owner, "the storage breaks", "0 f t", 3)
	if o.storing = nil; tried != 1 {
		t.Errorf("files/S42 it asked a storage that does not work for %d files", tried)
	}
	o.removing = func(ctx context.Context, name string) error {
		err := o.place.remove(ctx, name, now)
		if tried++; tried == 2+1 { // Check removes its own file first
			return errors.Join(err, &trouble{why: errNoAnswer}) // it is gone, and nobody knows
		}
		return err
	}
	tried = 2
	run(t, owner, "delete from platform.file_claim; "+goOn)
	removed(t, s, owner, "one is gone and not counted", "1 f t", 1)
	run(t, owner, "update platform.file_claim set until = clock_timestamp(); "+goOn)
	removed(t, s, owner, "it is counted a day later", "2 t f", 1)
	run(t, owner, goOn)
	removed(t, s, owner, "nothing is counted twice", "2 t", 1)

	for i := range 2 {
		put(t, s.store, jpegOf(t, i+1))
	}
	run(t, owner, again)
	compare(t, s)
	run(t, owner, aged)
	s.pause = 0
	for i, want := range []string{"f f not_finished", "1 f f", "2 t f"} { // it stops after each part
		removed(t, s, owner, "a part of it", want, 3-i)
	}
}

func TestRemovedButNotCounted(t *testing.T) {
	s, owner := shelf(t)
	o := oddly(s)
	name := text(t, owner, "select storage_key from platform.file_object where id = $1", add(t, s, Prescription, pdf))
	add(t, s, Logo, pdf)
	run(t, owner, deleted+" where kind = 'prescription'; alter table platform.file_object enable trigger trace")
	compare(t, s)
	o.removing = func(ctx context.Context, gone string) error {
		if gone == name {
			run(t, owner, "revoke execute on function platform.file_removed(bigint) from pharmaflow_app") // the database refuses once
		}
		return o.place.remove(ctx, gone, now)
	}
	run(t, owner, aged)
	removed(t, s, owner, "the database refuses to count it", "0 f f", 1)
	if got := text(t, owner, "select busy_until > max(until) from platform.file_check, platform.file_claim group by busy_until"); got != "true" {
		t.Error("files/S42 the next try is before the claim ends, and would find nothing to do")
	}
	o.removing = nil
	run(t, owner, "grant execute on function platform.file_removed(bigint) to pharmaflow_app; update platform.file_claim set until = clock_timestamp(); "+goOn)
	removed(t, s, owner, "it is counted later", "1 t f", 1)
	if got := text(t, owner, "select count(*) from platform.audit_log where action = 'file.removed'"); got != "1" {
		t.Errorf("files/S42 it left %s entries", got)
	}
}

// Two databases that use one storage: a copy that was restored for a trial, or an old machine that is still on.
func TestTwoDatabasesWithOneStorage(t *testing.T) {
	const why, week = "select kept_because from platform.file_check", "update platform.file_loose set first_seen = first_seen - interval '10 days'; " + again
	for n := range 4 {
		first, copied := n%2, n > 1
		one, ownerOne := shelf(t)
		two, ownerTwo := shelf(t)
		two.store = one.store
		add(t, one, Prescription, pdf)
		add(t, two, Prescription, pdf)
		all := []*Shelf{one, two}
		owners := []*pgxpool.Pool{ownerOne, ownerTwo}
		if copied { // the whole machine, so both have the same numbers. A row that SQL copied would look restored
			compare(t, one)
			run(t, ownerTwo, "update platform.file_check set written = pg_current_xact_id(), epoch = '"+text(t, ownerOne, "select epoch from platform.file_check")+
				"', marker = '"+text(t, ownerOne, "select marker from platform.file_check")+"'")
			run(t, ownerOne, week)
		}
		for round := range 12 {
			i, want := (first+round)%2, "other_database"
			if copied && round == 0 {
				want = "" // nobody else compared since the copy was made
			}
			compare(t, all[i])
			if got := text(t, owners[i], why); got != want || len(listed(t, one.store)) != 2 {
				t.Fatalf("files/S48 round %d: %q, %d files", round, got, len(listed(t, one.store)))
			}
			if got := text(t, owners[i], outcome); got != "good t 2 1 1 0 0 0" {
				t.Error("files/S48 its own file in the storage counts:", got)
			}
			run(t, owners[i], week)
		}
		old(t, owners[first], text(t, owners[1-first], "select storage_key from platform.file_object")) // its removal was put off
		dir := t.TempDir()
		done := log.Open(dir)
		err := all[first].clear(t.Context(), time.Now())
		done()
		line, _ := fs.ReadFile(os.DirFS(dir), "pharmaflow-000001.log")
		if err != nil || len(listed(t, one.store)) != 2 || text(t, owners[first], why) != "other_database" || !strings.Contains(string(line), "another database") {
			t.Errorf("files/S48 the other one compared since, and a removal goes on: %v, %s", err, line)
		}
		run(t, owners[first], week)
		for round := range 4 { // the other one was turned off
			if len(listed(t, one.store)) != 2 {
				t.Errorf("files/S48 alone since %d rounds, and a file is gone", round)
			}
			compare(t, all[first])
			run(t, owners[first], week)
		}
		if len(listed(t, one.store)) != 1 {
			t.Error("files/S48 alone for 30 days, nothing goes")
		}
	}
	s, owner := shelf(t)
	put(t, s.store, pdf)
	compare(t, s)
	o, fails := oddly(s), 2
	s.again = time.Millisecond
	o.reading = func(ctx context.Context, name string) ([]byte, error) {
		if name == marker {
			if fails--; fails >= 0 {
				return nil, &trouble{why: errRight}
			}
		}
		return o.place.open(ctx, name)
	}
	add(t, s, Logo, jpegOf(t, 1))
	run(t, owner, again)
	compare(t, s)
	if got := text(t, owner, "select max(times) from platform.file_loose"); got != "2" {
		t.Error("files/S48 the marker could not be read at first, and the count begins again:", got)
	}
	fails = 1000
	o.storing = func(ctx context.Context, name string, data []byte) error {
		if name == marker {
			return &trouble{why: errRight}
		}
		return o.place.put(ctx, name, data)
	}
	run(t, owner, aged)
	compare(t, s)
	if got := text(t, owner, why); got != "other_database" || len(listed(t, s.store)) != 2 || text(t, owner, "select max(times) from platform.file_loose") != "1" {
		t.Errorf("files/S48 nobody knows which database compared last: %q", got)
	}
}

func TestNothingGoesWhenInDoubt(t *testing.T) {
	s, owner := shelf(t)
	KnownToLog()
	name := put(t, s.store, pdf).Name
	compare(t, s) // from now on the storage knows this database
	for state, why := range map[string]string{
		"finished_at = null": "not_finished", "outcome = null": "not_finished", "files = null": "not_finished",
		"outcome = 'many_missing'": "many_missing", "outcome = 'unreachable', files = null, finished_at = null": "unreachable",
		"rows_checked = 0": "no_rows",
		"missing = 2, damaged = 2, unreadable = 2, rows_checked = 100": "problems", "damaged = 1, rows_checked = 9": "problems",
		"missing = 5, rows_checked = 100": "", "unreadable = 1, rows_checked = 10": "",
		"alone = false": "other_database", "alone = null": "other_database",
		"files = 59, loose = 6": "too_many", "files = 60, loose = 6": "", "files = 5, loose = 5": "",
	} {
		put(t, s.store, pdf)
		old(t, owner, name)
		run(t, owner, "update platform.file_check set written = pg_current_xact_id(), "+state)
		dir := t.TempDir()
		done := log.Open(dir)
		err := s.clear(t.Context(), time.Now())
		done()
		if got, there := text(t, owner, "select kept_because from platform.file_check"), s.store.Verify(t.Context(), name) == nil; err != nil || got != why || there != (why != "") {
			t.Errorf("files/S43 %s: %q, the file is there: %v, %v", state, got, there, err)
		}
		if why == "" {
			continue
		}
		if gone, err := s.remove(t.Context(), name); gone || err != nil {
			t.Errorf("files/S43 %s: it can be claimed all the same, %v", state, err)
		}
		line, _ := fs.ReadFile(os.DirFS(dir), "pharmaflow-000001.log") // the comparison itself tells the first three
		if told := strings.Contains(string(line), "no file without a row is removed"); told != slices.Contains([]string{"other_database", "no_rows", "problems", "too_many"}, why) {
			t.Errorf("files/S43 %s: the log says %s", state, line)
		}
	}
	put(t, s.store, pdf)
	old(t, owner, name)
	run(t, owner, "update platform.file_check set written = '7'") // as pg_restore leaves it
	if err := s.clear(t.Context(), time.Now()); err != nil || s.store.Verify(t.Context(), name) != nil || text(t, owner, "select written from platform.file_check") != "7" {
		t.Error("files/S43 a backup was restored: the file is gone, or nobody knows of it any more:", err)
	}
}

// A shop that tries many logos leaves files that this database knows. Those are no sign of the wrong database.
func TestFilesThatWereLetGoAreKnown(t *testing.T) {
	s, owner := shelf(t)
	rounds := func(when, why string, loose, letGo, stay int) {
		t.Helper()
		run(t, owner, again)
		compare(t, s) // sees them for the first time
		run(t, owner, aged)
		compare(t, s)
		got := text(t, owner, "select concat_ws(' ', loose, let_go, kept_because) from platform.file_check")
		if want := strings.TrimSpace(fmt.Sprint(loose, " ", letGo, " ", why)); got != want || len(listed(t, s.store)) != stay {
			t.Errorf("files/S43 %s: %q with %d files left, want %q with %d", when, got, len(listed(t, s.store)), want, stay)
		}
	}
	compare(t, s) // from now on the storage knows this database
	for i := range 7 {
		add(t, s, Logo, jpegOf(t, i+1))
	}
	run(t, owner, deleted+" where id > 1; alter table platform.file_object enable trigger trace")
	rounds("6 of 7 were let go", "", 6, 6, 1)
	for i := range 6 {
		add(t, s, Logo, jpegOf(t, 10+i))
		put(t, s.store, jpegOf(t, 20+i))
	}
	run(t, owner, deleted+" where id > 7; alter table platform.file_object enable trigger trace")
	rounds("nobody knows 6 of 13", "too_many", 12, 6, 13)
}

func TestTraceOfARemoval(t *testing.T) {
	s, owner := shelf(t)
	KnownToLog()
	run(t, owner, `drop index org.organization_only_one; insert into org.organization (name) values ('another'); insert into org.legal_entity (organization_id, name) values (2, 'c')`)
	add(t, s, Prescription, pdf)
	add(t, s, Logo, pdf)
	run(t, owner, deleted+`; insert into platform.file_object (organization_id, legal_entity_id, kind, mime, size, storage_key, deleted_at)
		select 2, 3, 'logo', mime, size, storage_key, now() from platform.file_object where kind = 'logo'; alter table platform.file_object enable trigger trace`)
	put(t, s.store, jpegOf(t, 1)) // nobody ever had it
	add(t, s, Logo, jpegOf(t, 2))
	secrets := strings.Fields(text(t, owner, "select string_agg(concat_ws(' ', storage_key, encode(encryption_key, 'hex')), ' ') from platform.file_object"))
	compare(t, s)
	run(t, owner, aged)
	dir := t.TempDir()
	done := log.Open(dir)
	compare(t, s)
	done()
	const entries = " from platform.audit_log where action = 'file.removed'"
	if got := text(t, owner, "select string_agg(concat_ws(' ', organization_id, legal_entity_id, shop_id, job, change, entity, entity_id), ', ' order by entity_id)"+entries); got !=
		"1 1 1 file.check event platform.file_object 1, 1 1 1 file.check event platform.file_object 2, 2 3 file.check event platform.file_object 3" {
		t.Error("files/S44 the entries:", got)
	}
	line, err := fs.ReadFile(os.DirFS(dir), "pharmaflow-000001.log")
	if err != nil || !strings.Contains(string(line), `"removed":3`) || text(t, owner, "select removed from platform.file_check") != "3" {
		t.Errorf("files/S44 the log says %s, %v", line, err)
	}
	said := string(line) + text(t, owner, "select string_agg(a::text, ' ')"+strings.Replace(entries, "audit_log", "audit_log a", 1))
	for _, secret := range append(secrets, nameOf(jpegOf(t, 1))) {
		if strings.Contains(said, secret) {
			t.Error("files/S44 the name or the key of a file is in the log or in an entry")
		}
	}
	if Sentences["file.removed"] == "" {
		t.Error("files/S44 the action has no sentence")
	}
}

func TestMarksEnd(t *testing.T) {
	s, owner := shelf(t)
	works := s.store.place
	add(t, s, Logo, jpegOf(t, 1))
	put(t, s.store, jpegOf(t, 2))
	name := put(t, s.store, pdf).Name
	compare(t, s)
	if err := s.store.Remove(t.Context(), name); err != nil {
		t.Fatal("files/S45", err)
	}
	for _, c := range []struct {
		place place
		want  string
	}{{&partly{works}, "2"}, {works, "1"}} {
		s.store.place = c.place
		run(t, owner, again)
		compare(t, s)
		if got := text(t, owner, marks); got != c.want {
			t.Errorf("files/S45 a file is gone: %s marks, want %s", got, c.want)
		}
	}
	old(t, owner, name)
	add(t, s, Logo, pdf)
	run(t, owner, deleted)
	if gone, err := s.remove(t.Context(), name); gone || err != nil || text(t, owner, marks) != "1" {
		t.Error("files/S45 stored again and its row deleted, it goes at once:", err)
	}
}

func TestManyBadFilesInARow(t *testing.T) {
	s, owner := shelf(t)
	s.again = time.Millisecond
	o := oddly(s)
	asked, lists, names := map[string]int{}, 0, make([]string, 14)
	for i := range names {
		names[i] = text(t, owner, "select storage_key from platform.file_object where id = $1", add(t, s, Logo, append(pdf[:len(pdf):len(pdf)], strings.Repeat(" ", i)...)))
	}
	o.listing = func() { lists++ }
	o.reading = func(ctx context.Context, name string) ([]byte, error) {
		asked[name]++
		if i := slices.Index(names, name); i >= 0 && i != 11 {
			return nil, []error{ErrMissing, &trouble{why: errDisk}}[i%2]
		}
		return o.place.open(ctx, name)
	}
	compare(t, s)
	var times []int
	for _, name := range names {
		times = append(times, asked[name])
	}
	if want := []int{3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 1, 1, 3, 3}; !slices.Equal(times, want) || lists != 2 {
		t.Errorf("files/S46 it asked %v times, want %v, and listed the storage %d times", times, want, lists)
	}
	if got := text(t, owner, outcome); got != "problems t 14 0 14 7 0 6" {
		t.Error("files/S46 all of them count:", got)
	}

	o.reading = func(ctx context.Context, name string) ([]byte, error) {
		switch slices.Index(names, name) {
		case 6:
			return nil, ErrMissing
		case 7:
			o.storing = func(context.Context, string, []byte) error { return &trouble{why: errDisk} }
			return nil, &trouble{why: errDisk}
		}
		return o.place.open(ctx, name)
	}
	run(t, owner, again)
	compare(t, s)
	if got := text(t, owner, outcome); got != "unreachable f 14 0 5 0 0 0" {
		t.Error("files/S46 the storage breaks while files are read:", got)
	}
	o.reading, o.storing = nil, nil
	run(t, owner, goOn)
	compare(t, s)
	if got := text(t, owner, outcome); got != "good t 14 0 14 0 0 0" {
		t.Error("files/S46 it works again:", got)
	}
}

func TestStartWhileTheStorageIsListed(t *testing.T) {
	s, owner := shelf(t)
	add(t, s, Logo, pdf)
	o := oddly(s)
	f := o.place.(*folder)
	f.wait = 2 * time.Second // much longer than one step below, also on a busy machine, and shorter than all of them
	checked, lists := make(chan error, 1), 0
	o.listing = func() {
		if lists++; lists != 2 { // the first is the look at the storage before the comparison
			return
		}
		began := make(chan struct{})
		go func() { close(began); checked <- s.store.Check(context.Background()) }()
		<-began
		if err := f.in(t.Context(), all, func(_ *os.Root, going func()) error { // a folder that takes long and says so
			for range 25 {
				going()
				time.Sleep(100 * time.Millisecond)
			}
			return nil
		}); err != nil {
			t.Error("files/S47", err)
		}
	}
	compare(t, s)
	if err := soon.From(t, "files/S47 the look at the start", checked); err != nil && !errors.Is(err, ErrUnchecked) {
		t.Error("files/S47 the storage works, and the look at the start says", err)
	}
	if got := text(t, owner, outcome); got != "good t 1 0 1 0 0 0" {
		t.Error("files/S47 the comparison:", got)
	}
}
