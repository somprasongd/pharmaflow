package dbtest

import (
	"context"
	"crypto/rand"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestPrepareTakesOnlyWhatIsOurs(t *testing.T) {
	name := "pf_test_Dev-" + rand.Text()
	t.Cleanup(func() { drop(t, address(t), pgx.Identifier{name}.Sanitize()) })
	for _, when := range []string{"it is new", "it is empty"} {
		if err := Prepare(t.Context(), address(t), name); err != nil {
			t.Fatalf("chores/S26 %s: %v", when, err)
		}
	}
	if got := rows(t, As(t, name, "pharmaflow_owner"), "select pg_get_userbyid(datdba)::text from pg_database where datname = current_database()"); got[0] != "pharmaflow_owner" {
		t.Error("chores/S26 the owner is", got)
	}
	if err := Prepare(t.Context(), address(t), New(t).Owner.Config().ConnConfig.Database); err != nil {
		t.Error("chores/S26 one that has our tables:", err)
	}
	for _, name := range []string{"template0", "template1"} {
		if err := Prepare(t.Context(), address(t), name); err == nil || !strings.Contains(err.Error(), name) {
			t.Error("chores/S26 one that PostgreSQL copies:", err)
		}
	}

	for made, sql := range map[string]string{
		"public.shop_list": "create table shop_list (n int); insert into shop_list values (7)",
		"public.add_one":   "create function add_one() returns int language sql return 1",
		"public.color":     "create type color as enum ('red')",
		"other.other":      "create schema other",
	} {
		theirs := Empty(t).Owner.Config().ConnConfig.Database
		conf, err := pgx.ParseConfig(address(t))
		if err != nil {
			t.Fatal(err)
		}
		conf.Database = theirs
		conn, err := pgx.ConnectConfig(t.Context(), conf)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = conn.Close(context.Background()) }()
		if err := run(t.Context(), conn, sql); err != nil {
			t.Fatal(err)
		}
		if err := Prepare(t.Context(), address(t), theirs); err == nil || !strings.Contains(err.Error(), theirs) || !strings.Contains(err.Error(), made) {
			t.Errorf("chores/S26 %s: %v", made, err)
		}
		if made == "public.shop_list" {
			if left, err := ask(t.Context(), conn, "select n from shop_list"); err != nil || left[0] != "7" {
				t.Error("chores/S26 what was there is changed:", left, err)
			}
		}
	}
}
