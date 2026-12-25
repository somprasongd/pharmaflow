package main

import (
	"slices"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestAddressOf(t *testing.T) {
	for _, c := range []struct{ address, host, query string }{
		{"postgres://postgres@localhost:5432/postgres?sslmode=disable", "localhost:5432", "sslmode=disable"},
		{"postgres:///postgres?host=/run/postgresql&user=postgres&dbname=a", "%2Frun%2Fpostgresql", ""},
	} {
		at, err := parse(c.address)
		if err != nil {
			t.Fatal(err)
		}
		if got := addressOf(at, "someone"); got != "postgres://someone:dev@"+c.host+"/pharmaflow_dev?"+c.query {
			t.Errorf("%s: got %s", c.address, got)
		}
	}
	for _, address := range []string{"host=localhost user=postgres", "postgres:///postgres", ""} {
		if _, err := parse(address); err == nil {
			t.Errorf("%q is accepted", address)
		}
	}
}

// The program must accept what stands here. It is another command, so TestAddressOfMakeDev there has the same
// addresses: change both.
func TestAddressForTheProgram(t *testing.T) {
	for _, c := range []struct{ name, address, want string }{
		{"a host", "postgres://postgres:x@127.0.0.1:55432/postgres?sslmode=disable", "postgres://pharmaflow_app:dev@127.0.0.1:55432/pharmaflow_dev?sslmode=disable"},
		{"a socket", "postgres:///postgres?host=/run/postgresql&user=postgres", "postgres://pharmaflow_app:dev@%2Frun%2Fpostgresql/pharmaflow_dev?"},
		{"a socket with a port", "postgres:///postgres?host=/run/postgresql&port=5433&user=postgres", "postgres://pharmaflow_app:dev@%2Frun%2Fpostgresql:5433/pharmaflow_dev?"},
		{"a port as an option", "postgres://postgres:x@localhost:1/postgres?port=5433&sslmode=disable", "postgres://pharmaflow_app:dev@localhost:5433/pharmaflow_dev?sslmode=disable"},
		{"IPv6", "postgres://postgres:x@[::1]:5433/postgres", "postgres://pharmaflow_app:dev@[::1]:5433/pharmaflow_dev?"},
		{"IPv6 without a port", "postgres://postgres:x@[::1]/postgres", "postgres://pharmaflow_app:dev@[::1]/pharmaflow_dev?"},
		{"IPv6 as an option", "postgres://postgres:x@:5433/postgres?host=::1", "postgres://pharmaflow_app:dev@[::1]:5433/pharmaflow_dev?"},
		{"two hosts", "postgres://postgres:x@localhost,127.0.0.1:5433/postgres", "postgres://pharmaflow_app:dev@localhost,127.0.0.1:5433/pharmaflow_dev?"},
		{"two sockets with one port", "postgres:///postgres?host=/run/a,/run/b&port=5433", "postgres://pharmaflow_app:dev@%2Frun%2Fa:5433,%2Frun%2Fb:5433/pharmaflow_dev?"},
		{"two sockets with two ports", "postgres:///postgres?host=/run/a,/run/b&port=5433,5434", "postgres://pharmaflow_app:dev@%2Frun%2Fa:5433,%2Frun%2Fb:5434/pharmaflow_dev?"},
		{"an option twice, the last one counts", "postgres:///postgres?host=/run/a&host=/run/b", "postgres://pharmaflow_app:dev@%2Frun%2Fb/pharmaflow_dev?"},
		{"an account and a file with passwords", "postgres://localhost:5433/postgres?user=postgres&password=x&passfile=/no/file&database=a", "postgres://pharmaflow_app:dev@localhost:5433/pharmaflow_dev?"},
	} {
		t.Run("log/S23 "+c.name, func(t *testing.T) {
			at, err := parse(c.address)
			if err != nil {
				t.Fatal(err)
			}
			got := addressOf(at, "pharmaflow_app")
			if got != c.want {
				t.Errorf("got %s, want %s", got, c.want)
			}
			if before, after := places(t, c.address), places(t, got); !slices.Equal(before, after) {
				t.Errorf("it was %v and is %v", before, after)
			}
		})
	}
}

type place struct {
	host string
	port uint16
}

// places is what the driver would ask, in its order.
func places(t *testing.T, address string) []place {
	t.Helper()
	conf, err := pgx.ParseConfig(address)
	if err != nil {
		t.Fatal(err)
	}
	all := []place{{conf.Host, conf.Port}}
	for _, one := range conf.Fallbacks {
		all = append(all, place{one.Host, one.Port})
	}
	return all
}
