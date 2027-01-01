package report

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

const people = `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a');
	insert into org.shop (legal_entity_id, name) values (1, 'one');
	insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ'), (1, 'สมมติ ผู้ช่วย');
	insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (1, 2, 'assistant')`

// asks runs a query instead of counting something.
func asks(sql string) func(context.Context, db.Reader) (int64, error) {
	return func(ctx context.Context, r db.Reader) (n int64, err error) {
		err = r.QueryRow(ctx, sql).Scan(&n)
		return n, err
	}
}

// As the program makes it, before a test changes how long it waits.
var asInAShop = New(nil)

func TestPending(t *testing.T) {
	dbtest.Alone(t, "it reads the log and changes how long others may take")
	d := dbtest.New(t)
	if _, err := d.Owner.Exec(t.Context(), people); err != nil {
		t.Fatal(err)
	}
	if patienceForAll > 8*time.Second {
		t.Errorf("SYS-07/S20 the sources may take %s, and the web app waits 10 seconds for the whole answer", patienceForAll)
	}
	if asInAShop.patience != 1500*time.Millisecond || asInAShop.patienceForAll != 6*time.Second {
		t.Errorf("SYS-07/S7 SYS-07/S20 a shop waits %s for one source and %s for all", asInAShop.patience, asInAShop.patienceForAll)
	}
	patience = time.Second
	at, sell := db.New(d.App), []org.Right{"sell"}
	s := New(at,
		Source{Kind: "test.later", Needs: sell, Count: asks("select 3")},
		Source{Kind: "test.broken", Needs: sell, Count: asks("select 1 / 0")},
		Source{Kind: "test.none", Needs: sell, Count: asks("select 0")},
		Source{Kind: "test.half", Needs: sell, Count: func(context.Context, db.Reader) (int64, error) { return 7, errors.New("made up") }},
		Source{Kind: "test.slow", Needs: sell, Count: asks("select 1 from pg_sleep(60)")},
		Source{Kind: "test.owner", Needs: []org.Right{"sell", org.ManageShop}, Count: asks("select 4")},
		Source{Kind: "test.urgent", Urgent: true, Needs: sell, Count: asks("select 6")},
	)
	sees := func(ctx context.Context, staff int64) string {
		who, err := org.New(at).Caller(ctx, db.Actor{Shop: 1, Staff: staff})
		if err != nil {
			t.Fatal(err)
		}
		all := []string{}
		for _, one := range s.pending(ctx, who) {
			count := "?"
			if one.Count != nil {
				count = fmt.Sprint(*one.Count)
			}
			all = append(all, strings.TrimPrefix(one.Kind, "test.")+" "+count)
		}
		return strings.Join(all, ", ")
	}
	dir := t.TempDir()
	done := log.Open(dir)
	const assistant = "urgent 6, later 3, broken ?, half ?, slow ?"
	if got := sees(t.Context(), 2); got != assistant {
		t.Errorf("SYS-07/S2 SYS-07/S5 SYS-07/S7 an assistant sees %q", got)
	}
	done()
	if got := sees(t.Context(), 1); got != assistant+", owner 4" {
		t.Errorf("SYS-07/S5 the owner sees %q", got)
	}
	var said string
	written, _ := fs.Glob(os.DirFS(dir), "*")
	for _, name := range written {
		text, _ := fs.ReadFile(os.DirFS(dir), name)
		said += string(text)
	}
	for _, kind := range []string{"test.broken", "test.half", "test.slow"} {
		if strings.Count(said, kind) != 1 {
			t.Errorf("SYS-07/S7 the log does not name %s once: %s", kind, said)
		}
	}

	// Nothing waits here: the first slow source uses up the time, and all have the same end of it, however many there are.
	patience, patienceForAll = time.Hour, time.Minute
	ctx, timeIsUp := context.WithCancel(t.Context())
	defer timeIsUp()
	var ends []time.Time
	many := []Source{{Kind: "test.quick", Needs: sell, Count: func(ctx context.Context, r db.Reader) (int64, error) {
		end, _ := ctx.Deadline()
		ends = append(ends, end)
		return asks("select 5")(ctx, r)
	}}}
	for i := range 20 {
		many = append(many, Source{Kind: "test.slow" + string(rune('a'+i)), Needs: sell, Count: func(ctx context.Context, _ db.Reader) (int64, error) {
			end, _ := ctx.Deadline()
			ends = append(ends, end)
			timeIsUp()
			<-ctx.Done()
			return 0, ctx.Err()
		}})
	}
	s = New(at, many...)
	if got := sees(ctx, 2); !strings.HasPrefix(got, "quick 5, slowa ?, ") || strings.Count(got, "?") != 20 {
		t.Errorf("SYS-07/S20 an assistant sees %q", got)
	}
	if len(ends) != 2 || !ends[0].Equal(ends[1]) || time.Until(ends[0]) > patienceForAll {
		t.Errorf("SYS-07/S20 the quick source and one slow one are asked, with one end for all: %v", ends)
	}
}

func TestWrongSources(t *testing.T) {
	good := Source{Kind: "test.good", Needs: []org.Right{"sell"}, Count: asks("select 1")}
	refused := func(sources ...Source) (yes bool) {
		defer func() { yes = recover() != nil }()
		New(nil, sources...)
		return false
	}
	other := good
	other.Kind = "test.other"
	if refused(good, other) {
		t.Error("SYS-07/S10 refuses good ones")
	}
	for what, change := range map[string]func(*Source){
		"no right": func(s *Source) { s.Needs = nil }, "no such right": func(s *Source) { s.Needs = []org.Right{"sell", "sel"} }, "no kind": func(s *Source) { s.Kind = "" },
		"a kind that the log hides": func(s *Source) { s.Kind = "test.my-kind" }, "the same kind": func(s *Source) { s.Kind = good.Kind }, "no count": func(s *Source) { s.Count = nil },
		"a count and a list": func(s *Source) {
			s.List = func(context.Context, db.Reader) (Listed, error) { return Listed{}, nil }
		},
		"no such right, one of which is enough": func(s *Source) { s.Needs, s.AnyOf = nil, []org.Right{"sell", "sel"} },
	} {
		wrong := other
		change(&wrong)
		if !refused(good, wrong) {
			t.Errorf("SYS-07/S10 takes one with %s", what)
		}
	}
}
