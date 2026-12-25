// Command devdb prepares the database of make dev and prints its address for each account.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/dbaddress"
)

const (
	setting = "PF_DEV_DATABASE_URL"
	name    = "pharmaflow_dev"
)

func main() {
	log.SetFlags(0)
	if err := run(os.Getenv(setting)); err != nil {
		log.Fatal(err)
	}
}

func run(address string) error {
	if _, err := dbaddress.Check(setting, address); err != nil {
		return err
	}
	ctx := context.Background()
	err := dbtest.Create(ctx, address, name)
	if pg, ok := errors.AsType[*pgconn.PgError](err); err != nil && (!ok || pg.Code != "42P04") { // it exists already
		return err
	}
	for _, account := range []string{"pharmaflow_app", "pharmaflow_owner"} {
		conn, err := pgx.Connect(ctx, addressOf(address, account))
		if err != nil {
			return fmt.Errorf("เข้าด้วยบัญชี %s ไม่ได้ ถ้าบัญชีนี้มีอยู่ก่อนและใช้รหัสอื่น ให้ใช้ PostgreSQL อีกชุดสำหรับพัฒนา: %w", account, err)
		}
		if err := conn.Close(ctx); err != nil {
			return err
		}
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]string{
		"app": addressOf(address, "pharmaflow_app"), "owner": addressOf(address, "pharmaflow_owner"),
	})
}

// addressOf is an address that was checked, for another account and the database of make dev. The hosts and the
// options stay as they are written, so the driver reads the same servers from it.
func addressOf(address, account string) string {
	_, rest, _ := strings.Cut(address, "@") // it has one
	rest, options, some := strings.Cut(rest, "?")
	servers, _, _ := strings.Cut(rest, "/")
	if some {
		options = "?" + options
	}
	return "postgres://" + account + ":dev@" + servers + "/" + name + options
}
