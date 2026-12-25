// Package db holds the database migrations, embedded in the server.
//
// One sequence for the whole project. File names say which module owns the change,
// e.g. 00012_stock_add_backorder.sql, and it may change only that module's schema.
// A released file never changes: add a new one.
//
// Version 7 has no file: it is Go code in internal/platform/jobs/schema, which internal/platform/db adds.
package db

import "embed"

//go:embed migrations/*.sql
var Migrations embed.FS
