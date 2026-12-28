// Command devdb prepares the database of make dev and prints its address for each account.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/url"
	"os"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/dbaddress"
)

const (
	setting = "PF_DEV_DATABASE_URL"
	name    = "pharmaflow_dev" // unless the address names another one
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
	admin := address
	if named(address) != "" { // it may not be there yet, and the one of PostgreSQL itself is
		admin = in(address, "postgres")
	}
	if err := dbtest.Prepare(ctx, admin, databaseOf(address)); err != nil {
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

// named is the database that an address that was checked names itself, or "".
func named(address string) string {
	_, rest, _ := strings.Cut(address, "@") // it has one
	rest, _, _ = strings.Cut(rest, "?")
	_, database, _ := strings.Cut(rest, "/")
	if plain, err := url.PathUnescape(database); err == nil {
		database = plain
	}
	return strings.TrimLeft(database, "/") // as the driver does
}

// databaseOf is the database of make dev. The one of PostgreSQL itself stands in most addresses and is not for tables.
func databaseOf(address string) string {
	if database := named(address); database != "" && database != "postgres" {
		return database
	}
	return name
}

// addressOf is an address that was checked, for another account and the database of make dev.
func addressOf(address, account string) string {
	_, rest, _ := strings.Cut(address, "@")
	return in("postgres://"+account+":dev@"+rest, databaseOf(address))
}

// in is an address that was checked, for another database. The hosts and the options stay as they are written, so the
// driver reads the same servers from it.
func in(address, database string) string {
	account, rest, _ := strings.Cut(address, "@")
	rest, options, some := strings.Cut(rest, "?")
	servers, _, _ := strings.Cut(rest, "/")
	if some {
		options = "?" + options
	}
	return account + "@" + servers + "/" + database + options
}
