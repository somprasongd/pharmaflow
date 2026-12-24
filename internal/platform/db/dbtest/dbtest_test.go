package dbtest

import (
	"errors"
	"testing"
)

func TestOnlyOnThisMachine(t *testing.T) {
	for _, address := range []string{
		"postgres://postgres:x@db.example.com/postgres",
		"postgres://postgres:x@192.0.2.1:5432/postgres",
		"postgres://postgres:x@localhost,db.example.com/postgres",
		"host=db.example.com user=postgres",
	} {
		if err := Create(t.Context(), address, "pf_test_never"); !errors.Is(err, ErrElsewhere) {
			t.Errorf("db/S15 %s: %v", address, err)
		}
	}
	for _, host := range []string{"localhost", "127.0.0.1", "::1", "/var/run/postgresql"} {
		if !here(host) {
			t.Errorf("db/S15 %s is this machine", host)
		}
	}
}
