package main

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/dbaddress"
)

func TestAddressOf(t *testing.T) {
	nobody(t)
	for _, c := range []struct{ address, host, query string }{
		{"postgres://postgres@localhost:5432/postgres?sslmode=disable", "localhost:5432", "sslmode=disable"},
	} {
		if _, err := dbaddress.Check(setting, c.address); err != nil {
			t.Fatal(err)
		}
		if got := addressOf(c.address, "someone"); got != "postgres://someone:dev@"+c.host+"/pharmaflow_dev?"+c.query {
			t.Errorf("%s: got %s", c.address, got)
		}
	}
	for _, address := range []string{
		"host=localhost user=postgres", "postgres:///postgres", "",
		"postgres:///postgres?host=/run/postgresql&user=postgres&dbname=a", // accepted before
	} {
		t.Run("log/S23 "+address, func(t *testing.T) {
			err := run(address)
			if err == nil {
				t.Fatal("it is accepted")
			}
			for _, want := range []string{setting, "postgres://บัญชี:รหัส@เครื่อง:พอร์ต/ฐาน", "@%2Frun%2Fpostgresql/"} {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("%s is not in %s", want, err)
				}
			}
		})
	}
}

// serve and migrate take what is written here, and it is the server that was meant.
func TestAddressForTheProgram(t *testing.T) {
	t.Setenv("PGHOST", "/run/of-the-machine")
	t.Setenv("PGPORT", "5439")
	for _, at := range []string{
		"127.0.0.1:55432/postgres?sslmode=disable", "localhost", "localhost:5433", "localhost?sslmode=disable", ":5433/postgres", "/postgres",
		"[::1]:5433/postgres", "[::1]/postgres", "localhost,[::1]/postgres", "localhost,127.0.0.1:5433/postgres",
		"%2Frun%2Fpostgresql/postgres", "%2Frun%2Fpostgresql:5433", "%2Frun%2Fa,%2Frun%2Fb/postgres", "%2Frun%2Fa+b:1,%2Frun%2Fb:2/postgres",
		"localhost/postgres?options=-c%20work_mem%3D1MB&application_name=a%40b&connect_timeout=5", "localhost/postgres?",
	} {
		t.Run("log/S23 "+at, func(t *testing.T) {
			address := "postgres://postgres:x%40y@" + at
			got := addressOf(address, "pharmaflow_app")
			if _, err := dbaddress.Check(setting, address); err != nil {
				t.Fatal(err)
			}
			if place, err := dbaddress.Check("PF_DATABASE_URL", got); err != nil || place.Database != name {
				t.Error(place, err)
			}
			before, after := read(t, address), read(t, got)
			if after.User != "pharmaflow_app" || after.Password != "dev" {
				t.Error("another account")
			}
			if before.ConnectTimeout != after.ConnectTimeout || len(before.RuntimeParams) != len(after.RuntimeParams) {
				t.Error("other options")
			}
			for key, value := range before.RuntimeParams {
				if after.RuntimeParams[key] != value {
					t.Errorf("%s was %q and is %q", key, value, after.RuntimeParams[key])
				}
			}
			if was, is := places(before), places(after); !slices.Equal(was, is) {
				t.Errorf("it was %v and is %v", was, is)
			}
		})
	}
}

func TestTheDatabaseThatTheAddressNames(t *testing.T) {
	for at, want := range map[string]string{
		"localhost": name, "localhost/": name, "localhost?sslmode=disable": name, "localhost/postgres?sslmode=disable": name,
		"localhost/mine": "mine", "localhost:5433/Mine-2.x?sslmode=disable": "Mine-2.x", "localhost/m%69ne": "mine", "%2Frun%2Fpostgresql/mine": "mine",
	} {
		t.Run("chores/S26 "+at, func(t *testing.T) {
			t.Setenv("PGDATABASE", "of-the-machine")
			address := "postgres://postgres:x%40y@" + at
			if _, err := dbaddress.Check(setting, address); err != nil {
				t.Fatal(err)
			}
			for _, account := range []string{"pharmaflow_app", "pharmaflow_owner"} {
				if got := read(t, addressOf(address, account)); got.Database != want || got.User != account {
					t.Error(got.Database, got.User)
				}
			}
			before, admin := read(t, address), read(t, in(address, "postgres"))
			if admin.Database != "postgres" || admin.User != "postgres" || admin.Password != "x@y" || !slices.Equal(places(before), places(admin)) {
				t.Error("another account or server", admin.Database, admin.User)
			}
		})
	}
}

// Only a server on this machine gets the accounts with the known password. The one that is asked is read from
// the same address, so nothing in it can look like this machine and be another.
func TestOnlyThisMachine(t *testing.T) {
	nobody(t)
	for _, address := range []string{
		"postgres://postgres:x@db.invalid/postgres?sslmode=disable",
		"postgres://postgres:x@localhost,db.invalid/postgres?sslmode=disable",
		"postgres://postgres:x@[2001:db8::1]/postgres?sslmode=disable",
	} {
		t.Run("log/S23 "+address, func(t *testing.T) {
			if err := run(address); !errors.Is(err, dbtest.ErrElsewhere) {
				t.Error(err)
			}
		})
	}
	for _, address := range []string{
		"postgres://postgres:12?a=b@localhost/postgres", "postgres://postgres:12/a@localhost/postgres", "postgres://db.invalid/postgres?host=localhost",
		"postgres://postgres:x@db.invalid/postgres?host=/run/a;b",
	} {
		t.Run("log/S23 "+address, func(t *testing.T) {
			if err := run(address); err == nil || !strings.Contains(err.Error(), "ที่อยู่ฐานข้อมูลใน "+setting+" ใช้ไม่ได้") {
				t.Error(err)
			}
		})
	}
}

// nobody listens where an address without a host or a port leads, if one of these is accepted by mistake.
func nobody(t *testing.T) {
	t.Setenv("PGHOST", "127.0.0.1")
	t.Setenv("PGPORT", "1")
}

func read(t *testing.T, address string) *pgx.ConnConfig {
	t.Helper()
	conf, err := pgx.ParseConfig(address)
	if err != nil {
		t.Fatal(err)
	}
	return conf
}

type server struct {
	host string
	port uint16
	tls  bool
}

// places is whom the driver would ask, in its order.
func places(conf *pgx.ConnConfig) []server {
	all := []server{{conf.Host, conf.Port, conf.TLSConfig != nil}}
	for _, one := range conf.Fallbacks {
		all = append(all, server{one.Host, one.Port, one.TLSConfig != nil})
	}
	return all
}
