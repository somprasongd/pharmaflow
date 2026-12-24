package main

import "testing"

func TestAddressOf(t *testing.T) {
	for _, c := range []struct{ address, host, query string }{
		{"postgres://postgres@localhost:5432/postgres?sslmode=disable", "localhost:5432", "sslmode=disable"},
		{"postgres:///postgres?host=/run/postgresql&user=postgres&dbname=a", "", "host=%2Frun%2Fpostgresql"},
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
