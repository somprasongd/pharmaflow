// Package dbtest gives each test its own PostgreSQL database.
package dbtest

import (
	"context"
	"crypto/rand"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Empty returns a new database without any structure. It is dropped after the test.
func Empty(t testing.TB) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("PF_TEST_DATABASE_URL")
	if url == "" {
		t.Fatal("PF_TEST_DATABASE_URL is not set: run make test")
	}
	name := "pf_test_" + strings.ToLower(rand.Text())
	admin(t, url, "create database "+name)

	conf, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	conf.ConnConfig.Database = name
	pool, err := pgxpool.NewWithConfig(t.Context(), conf)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		admin(t, url, "drop database "+name+" with (force)")
	})
	return pool
}

// New returns a new database with the current structure.
func New(t testing.TB) *pgxpool.Pool {
	t.Helper()
	pool := Empty(t)
	if _, err := db.Migrate(t.Context(), pool); err != nil {
		t.Fatal(err)
	}
	return pool
}

func admin(t testing.TB, url, sql string) {
	t.Helper()
	ctx := context.Background() // cleanup runs after the test's own context has ended
	conn, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	if _, err := conn.Exec(ctx, sql); err != nil { //nolint:forbidigo // creates and drops databases that only the tests use
		t.Fatal(err)
	}
}
