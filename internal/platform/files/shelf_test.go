package files

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/files/internal/filesdb"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// Shops 1 and 2 belong to legal entity 1, shop 3 to legal entity 2.
const shops = `insert into org.organization (name) values ('group');
	insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b');
	insert into org.shop (legal_entity_id, name) values (1, 'one'), (1, 'two'), (2, 'three')`

var who = db.Actor{Shop: 1, Staff: 7, Device: 4}

func shelf(t *testing.T) (*Shelf, *pgxpool.Pool) {
	t.Helper()
	d := dbtest.New(t)
	run(t, d.Owner, shops)
	return NewShelf(db.New(d.App), Folder(own(t))), d.Owner
}

func run(t *testing.T, owner *pgxpool.Pool, sql string) {
	t.Helper()
	if _, err := owner.Exec(t.Context(), sql); err != nil {
		t.Fatal(err)
	}
}

// text is the first column of the only row, as the owner of the tables sees it.
func text(t *testing.T, owner *pgxpool.Pool, sql string, args ...any) (out string) {
	t.Helper()
	if err := owner.QueryRow(t.Context(), "select coalesce(("+sql+")::text, '')", args...).Scan(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

// refer stands for the module that the file belongs to.
func refer(context.Context, *db.Tx, int64) error { return nil }

func add(t *testing.T, s *Shelf, kind Kind, content []byte) int64 {
	t.Helper()
	id, err := s.Add(t.Context(), who, kind, bytes.NewReader(content), refer)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

const rows, traces = "select count(*) from platform.file_object", "select count(*) from platform.audit_log where action = 'file.opened'"

func TestAddFile(t *testing.T) {
	s, owner := shelf(t)
	for kind, want := range map[Kind]string{Logo: "1 1 1 logo f f image/jpeg", Prescription: "1 1 1 prescription t t image/jpeg"} {
		content := jpegOf(t, len(kind))
		id := add(t, s, kind, content)
		if got := text(t, owner, `select concat_ws(' ', organization_id, legal_entity_id, shop_id, kind, is_health_data, encryption_key is not null, mime)
			from platform.file_object where id = $1 and size = $2`, id, len(content)); got != want {
			t.Errorf("files/S18 the row is %q, want %q", got, want)
		}
		stored, err := s.store.place.open(t.Context(), text(t, owner, "select storage_key from platform.file_object where id = $1", id))
		if err != nil || bytes.Contains(stored, content[100:200]) == (kind == Prescription) {
			t.Errorf("files/S18 %s as it is stored: %d bytes, %v", kind, len(stored), err)
		}
	}
	// Three numbers that differ, so that none can stand for another.
	third := db.Actor{Shop: 3, Staff: 7}
	id, err := s.Add(t.Context(), third, Prescription, bytes.NewReader(pdf), refer)
	if err != nil {
		t.Fatal("files/S18 shop 3 cannot add a file:", err)
	}
	if got := text(t, owner, "select concat_ws(' ', organization_id, legal_entity_id, shop_id) from platform.file_object where id = $1", id); got != "1 2 3" {
		t.Errorf("files/S18 the row of shop 3 is of %q", got)
	}
	if file, err := s.Open(t.Context(), third, Prescription, id); err != nil {
		t.Error("files/S18 shop 3 does not open its own file:", err)
	} else {
		_ = file.Close()
	}
	if _, err := s.Open(t.Context(), who, Prescription, id); !errors.Is(err, ErrNone) {
		t.Error("files/S18 shop 1 opens the file of shop 3:", err)
	}
	for _, kind := range []Kind{"", "medical_certificate", "product_picture", "other"} {
		if id, err := s.Add(t.Context(), who, kind, bytes.NewReader(pdf), refer); !errors.Is(err, ErrKind) || id != 0 {
			t.Errorf("files/S18 kind %q: %d, %v", kind, id, err)
		}
	}
	err = s.db.Write(t.Context(), who, func(ctx context.Context, _ *db.Tx) error {
		_, err := s.Add(ctx, who, Logo, bytes.NewReader(pdf), refer)
		return err
	})
	if !errors.Is(err, db.ErrNested) {
		t.Error("files/S18 inside a transaction:", err)
	}
	if n := len(listed(t, s.store)); n != 3 || text(t, owner, rows) != "3" {
		t.Errorf("files/S18 %d files and %s rows, want 3 of each", n, text(t, owner, rows))
	}
}

func TestOneOfTheTwoFails(t *testing.T) {
	s, owner := shelf(t)
	good := s.store
	s.store = Folder(filepath.Join(t.TempDir(), "gone"))
	if id, err := s.Add(t.Context(), who, Prescription, bytes.NewReader(pdf), refer); !errors.Is(err, ErrUnavailable) || id != 0 || text(t, owner, rows) != "0" {
		t.Errorf("files/S19 no storage: %d, %v, %s rows", id, err, text(t, owner, rows))
	}
	s.store = good
	unsaved := errors.New("made up")
	if id, err := s.Add(t.Context(), who, Logo, bytes.NewReader(pdf), func(context.Context, *db.Tx, int64) error { return unsaved }); !errors.Is(err, unsaved) || id != 0 || text(t, owner, rows) != "0" {
		t.Errorf("files/S19 what it belongs to is not saved: %d, %v, %s rows", id, err, text(t, owner, rows))
	}
	if err := good.Remove(t.Context(), nameOf(pdf)); err != nil {
		t.Fatal(err)
	}
	run(t, owner, "alter table platform.file_object add constraint never check (size < 0)")
	id, err := s.Add(t.Context(), who, Prescription, bytes.NewReader(pdf), refer)
	pg, ok := errors.AsType[*pgconn.PgError](err)
	if !ok || id != 0 || text(t, owner, rows) != "0" {
		t.Fatalf("files/S19 no row: %d, %v, %s rows", id, err, text(t, owner, rows))
	}
	left := listed(t, good)
	for name := range left {
		if data, err := good.place.open(t.Context(), name); err != nil || bytes.Contains(data, pdf[:20]) {
			t.Error("files/S19 what stays can be read:", err)
		}
	}
	if len(left) != 1 {
		t.Errorf("files/S19 %d files stay", len(left))
	}
	// The key was one of the values that PostgreSQL would have shown.
	if said := fmt.Sprintf("%+v", *pg); strings.Contains(said, `\x`) || strings.Contains(said, "prescription") || pg.Detail != "" {
		t.Error("files/S26 the refusal holds the row:", said)
	}
	audit.KnownToLog()
	if line := logged(t, err); !strings.Contains(line, "platform.add_file: a file breaks a rule of its table") {
		t.Error("files/S26 the log does not say why:", line)
	}
}

// Two rows of the same content share one file, so one can be removed while the other is added.
func TestFileRemovedMeanwhile(t *testing.T) {
	for what, meanwhile := range map[string]func(s *Store) (after func()){
		"it is removed": func(s *Store) func() {
			if err := s.Remove(t.Context(), nameOf(pdf)); err != nil {
				t.Fatal(err)
			}
			return func() {}
		},
		"the disk hangs": func(s *Store) func() { return hanging(t, s.place.(*folder), nameOf(pdf), nothing) },
	} {
		s, owner := shelf(t)
		s.check, s.store.place.(*folder).wait = 200*time.Millisecond, time.Hour
		other, err := owner.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = other.Rollback(context.Background()) }()
		if _, err := other.Exec(t.Context(), "select pg_advisory_xact_lock(hashtextextended($1, 14))", nameOf(pdf)); err != nil {
			t.Fatal(err)
		}
		added := make(chan error, 1)
		go func() {
			_, err := s.Add(t.Context(), who, Logo, bytes.NewReader(pdf), func(context.Context, *db.Tx, int64) error {
				return errors.New("the row of the caller changed before the file was looked for")
			})
			added <- err
		}()
		for end := time.Now().Add(time.Minute); text(t, owner, "select count(*) from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())") == "0"; {
			select {
			case err := <-added:
				t.Fatal("files/S28 it did not wait for the one who removes:", err)
			case <-time.After(10 * time.Millisecond):
				if time.Now().After(end) {
					t.Fatal("files/S28 it neither waits nor ends")
				}
			}
		}
		after := meanwhile(s.store)
		if err := other.Commit(t.Context()); err != nil {
			t.Fatal(err)
		}
		if err := soon.From(t, "files/S28 the answer of Add when "+what, added); !errors.Is(err, ErrUnavailable) || text(t, owner, rows) != "0" {
			t.Errorf("files/S28 a row without its file when %s: %v, %s rows", what, err, text(t, owner, rows))
		}
		after()
		if add(t, s, Logo, pdf); s.store.Verify(t.Context(), nameOf(pdf)) != nil {
			t.Error("files/S28 sent again, it is not there")
		}
	}
}

func TestRowsOfFiles(t *testing.T) {
	s, owner := shelf(t)
	name, key := strings.Repeat("a", 64), `'\x`+strings.Repeat("01", 32)+`'`
	for _, c := range []struct {
		what, values, constraint string
	}{
		{"a prescription of the group", "null, null, 'prescription', '" + name + "', " + key, "file_object_of_the_group"},
		{"a document of an employee of the group", "null, null, 'employment_document', '" + name + "', null", "file_object_of_the_group"},
		{"a prescription without a key", "1, 1, 'prescription', '" + name + "', null", "file_object_health_sealed"},
		{"a medical certificate without a key", "1, null, 'medical_certificate', '" + name + "', null", "file_object_health_sealed"},
		{"a shop of another legal entity", "2, 1, 'logo', '" + name + "', null", "file_object_legal_entity_id_shop_id_fkey"},
		{"a shop without its legal entity", "null, 1, 'product_picture', '" + name + "', null", "file_object_check"},
		{"another kind", "1, 1, 'selfie', '" + name + "', null", "file_object_kind_check"},
		{"a name that is no hash", "1, 1, 'logo', '../secret', null", "file_object_storage_key_check"},
		{"half a key", "1, 1, 'prescription', '" + name + "', '\\x01'", "file_object_encryption_key_check"},
	} {
		_, err := owner.Exec(t.Context(), "insert into platform.file_object (organization_id, mime, size, legal_entity_id, shop_id, kind, storage_key, encryption_key) values (1, 'image/png', 1, "+c.values+")")
		if got := db.Violated(err); got != c.constraint {
			t.Errorf("files/S20 %s: refused by %q, want %q (%v)", c.what, got, c.constraint, err)
		}
	}
	add(t, s, Logo, pdf)
	for _, sql := range []string{"select id from platform.file_object", "update platform.file_object set kind = 'logo'", "delete from platform.file_object",
		"insert into platform.file_object (organization_id) values (1)"} {
		err := s.db.Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) error { _, err := tx.Exec(ctx, sql); return err })
		if pg, ok := errors.AsType[*pgconn.PgError](err); !ok || pg.Code != "42501" {
			t.Errorf("files/S20 the server may %s: %v", sql, err)
		}
	}
}

func TestWhoseFileItIs(t *testing.T) {
	s, owner := shelf(t)
	run(t, owner, `insert into platform.file_object (organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size, deleted_at)
		select 1, e, h, k, repeat('a', 64), 'image/png', 1, d from (values (1, 1, 'logo', null), (1, null, 'receipt', null), (null, null, 'product_picture', null),
			(1, 1, 'prescription', now()), (1, null, 'receipt', now()), (null, null, 'product_picture', now())) v (e, h, k, d)`)
	for id, want := range map[int64]struct {
		kind  string
		shops string // that find it
	}{1: {"logo", "1"}, 2: {"receipt", "1 2"}, 3: {"product_picture", "1 2 3"}, 4: {"prescription", ""}, 5: {"receipt", ""}, 6: {"product_picture", ""}, 7: {"logo", ""}} {
		for _, kind := range []string{"logo", "receipt", "product_picture", "prescription"} {
			var found []string
			for shop := range int64(3) {
				err := s.db.Read(t.Context(), db.Actor{Shop: shop + 1, Staff: 7}, func(ctx context.Context, r db.Reader) error {
					_, err := filesdb.New(r).OpenFile(ctx, filesdb.OpenFileParams{ID: id, Kind: kind})
					return err
				})
				if err == nil {
					found = append(found, fmt.Sprint(shop+1))
				} else if !db.NoRow(err) {
					t.Fatal(err)
				}
			}
			if got := strings.Join(found, " "); kind == want.kind && got != want.shops || kind != want.kind && got != "" {
				t.Errorf("files/S21 file %d as %s is found in shops %q, want %+v", id, kind, got, want)
			}
		}
	}
}

func TestOpenFile(t *testing.T) {
	s, owner := shelf(t)
	s.wait = 200 * time.Millisecond // not 0: a free place and no time left would be a toss-up
	content := jpegOf(t, 1)
	logo, secret := add(t, s, Logo, content), add(t, s, Prescription, content)
	refused := func(who db.Actor, kind Kind, id int64) error {
		file, err := s.Open(t.Context(), who, kind, id)
		if file != nil {
			t.Error("files/S21 it is given all the same")
		}
		return err
	}
	for range MostOpen + 1 { // each gives its place back
		for _, err := range []error{refused(who, Prescription, logo), refused(who, Logo, secret), refused(who, Prescription, 99), refused(who, "receipt", logo),
			refused(db.Actor{Shop: 2, Staff: 7}, Prescription, secret), refused(db.Actor{Shop: 3, Staff: 7}, Logo, logo)} {
			if !errors.Is(err, ErrNone) {
				t.Error("files/S21 files/S24", err)
			}
		}
	}
	good := s.store
	s.store = nil
	for range MostOpen + 1 { // or nothing opens until the server starts again
		func() {
			defer func() {
				if recover() == nil {
					t.Error("files/S24 a panic kept its place")
				}
			}()
			_ = refused(who, Logo, logo)
		}()
	}
	s.store = Folder(own(t))
	if err := refused(who, Prescription, secret); !errors.Is(err, ErrMissing) {
		t.Error("files/S25 the file is gone:", err)
	}
	s.store = good
	if n := text(t, owner, traces); n != "0" {
		t.Errorf("files/S25 %s entries, and nothing was opened", n)
	}

	var open []*Opened
	for i := range MostOpen {
		kind, id := Logo, logo
		if i == 0 {
			kind, id = Prescription, secret
		}
		file, err := s.Open(t.Context(), who, kind, id)
		if err != nil {
			t.Fatal("files/S21", err)
		}
		if got, err := io.ReadAll(file); err != nil || !bytes.Equal(got, content) || file.MIME != "image/jpeg" {
			t.Errorf("files/S21 %s: %d bytes, %s, %v", kind, len(got), file.MIME, err)
		}
		open = append(open, file)
	}
	if got := text(t, owner, `select string_agg(concat_ws(' ', shop_id, staff_id, device_id, change, entity, entity_id, before, after, now() - created_at < interval '1 minute'), ', ')
		from platform.audit_log where action = 'file.opened'`); got != fmt.Sprintf("1 7 4 event platform.file_object %d t", secret) {
		t.Error("files/S25 the entry says", got)
	}
	if err := refused(who, Logo, logo); !errors.Is(err, ErrBusy) {
		t.Error("files/S24 one more than there is room for:", err)
	}
	_, _ = open[0].Close(), open[0].Close() // twice is once
	file, err := s.Open(t.Context(), who, Logo, logo)
	if err != nil {
		t.Fatal("files/S24 there is room again:", err)
	}
	if err := refused(who, Logo, logo); !errors.Is(err, ErrBusy) {
		t.Error("files/S24 closing twice made room for two:", err)
	}
	_ = file.Close()

	run(t, owner, "revoke execute on function platform.trace_event(text, text, text, bigint) from pharmaflow_app")
	if err := refused(who, Prescription, secret); err == nil || errors.Is(err, ErrBusy) || errors.Is(err, ErrNone) {
		t.Error("files/S25 no entry can be written:", err)
	}
	row, all := text(t, owner, "select encode(encryption_key, 'hex') from platform.file_object where id = $1", secret), text(t, owner, "select string_agg(l::text, ' ') from platform.audit_log l")
	if len(row) != 64 || strings.Contains(all, row) || strings.Contains(all, string(Prescription)) || !strings.Contains(all, "file.added") {
		t.Error("files/S26 the trace holds", all)
	}
}
