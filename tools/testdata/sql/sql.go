// Package sql runs SQL that was put together by hand, in every way the lint must refuse.
// Go skips testdata. Only the test of gate/S19 lints it: each line marked "want" must be reported.
package sql

import (
	"context"
	stdsql "database/sql"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/pressly/goose/v3/database"
)

type (
	wrapped     struct{ pgx.Tx }
	wrappedRaw  struct{ *pgconn.PgConn }
	wrappedPipe struct{ *pgconn.Pipeline }
	wrappedStd  struct{ *stdsql.DB }
)

// A method of ours that has nothing to do with SQL is fine.
type printer struct{}

func (printer) Queue(string) {}

type declared interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

func run(ctx context.Context, pool *pgxpool.Pool, conn *pgx.Conn, tx pgx.Tx, raw *pgconn.PgConn, std *stdsql.DB, w wrapped, d declared, migrating database.DBTxConn, get func() *pgx.Conn, name string) (err error) {
	sql := "select '" + name + "'"
	_, _ = pool.Exec(ctx, sql)                                // want
	_, _ = pool.Query(ctx, sql)                               // want
	_ = pool.QueryRow(ctx, sql).Scan(&name)                   // want
	_, _ = conn.Exec(ctx, sql)                                // want
	_, _ = conn.Prepare(ctx, name, sql)                       // want
	_, _ = tx.Exec(ctx, sql)                                  // want
	_, _ = w.Exec(ctx, sql)                                   // want
	_, _ = d.Exec(ctx, sql)                                   // want
	_, _ = get().Exec(ctx, sql)                               // want
	_, _ = (*pgx.Conn).Exec(conn, ctx, sql)                   // want
	_ = raw.Exec(ctx, sql).Close()                            // want
	_ = raw.ExecParams(ctx, sql, nil, nil, nil, nil).Read()   // want
	_, _ = raw.CopyTo(ctx, nil, sql)                          // want
	_, _ = std.ExecContext(ctx, sql)                          // want
	_ = std.QueryRow(sql).Scan(&name)                         // want
	_, _ = conn.Exec(ctx, sql)                                //permit:conn.Exec want
	(&pgx.Batch{}).Queue(sql)                                 // want
	(&pgconn.Batch{}).ExecParams(sql, nil, nil, nil, nil)     // want
	_, _ = pool.CopyFrom(ctx, pgx.Identifier{name}, nil, nil) // want
	_, _ = raw.CopyFrom(ctx, nil, sql)                        // want
	pipeline := raw.StartPipeline(ctx)
	pipeline.SendQueryParams(sql, nil, nil, nil, nil) // want
	pipeline.SendPrepare(name, sql, nil)              // want
	_, _ = std.QueryContext(ctx, sql)                 // want
	_ = std.QueryRowContext(ctx, sql).Scan(&name)     // want
	_, _ = std.PrepareContext(ctx, sql)               // want
	batch := &pgx.Batch{
		QueuedQueries: []*pgx.QueuedQuery{{SQL: sql}}, // want
	}
	_ = pool.SendBatch(ctx, batch).Close() // want
	_, _ = conn.BeginTx(ctx, pgx.TxOptions{
		BeginQuery:  sql, // want
		CommitQuery: sql, // want
	})
	_, _ = migrating.ExecContext(ctx, sql) // want
	printer{}.Queue(sql)
	_, _ = w.Query(ctx, sql)                               // want
	_ = w.QueryRow(ctx, sql).Scan(&name)                   // want
	_ = w.SendBatch(ctx, batch).Close()                    // want
	_, _ = w.CopyFrom(ctx, pgx.Identifier{name}, nil, nil) // want
	stmt := &pgconn.StatementDescription{SQL: sql}
	wr, wp, ws := wrappedRaw{raw}, wrappedPipe{pipeline}, wrappedStd{std}
	_ = wr.ExecParams(ctx, sql, nil, nil, nil, nil).Read() // want
	_ = raw.ExecPrepared(ctx, name, nil, nil, nil).Read()  // want
	_ = wr.ExecPrepared(ctx, name, nil, nil, nil).Read()   // want
	_ = raw.ExecStatement(ctx, stmt, nil, nil, nil).Read() // want
	_ = wr.ExecStatement(ctx, stmt, nil, nil, nil).Read()  // want
	pipeline.SendQueryPrepared(name, nil, nil, nil)        // want
	pipeline.SendQueryStatement(stmt, nil, nil, nil)       // want
	wp.SendQueryPrepared(name, nil, nil, nil)              // want
	wp.SendQueryStatement(stmt, nil, nil, nil)             // want
	_, _ = wr.CopyTo(ctx, nil, sql)                        // want
	wp.SendQueryParams(sql, nil, nil, nil, nil)            // want
	wp.SendPrepare(name, sql, nil)                         // want
	_, _ = ws.ExecContext(ctx, sql)                        // want
	_, _ = ws.QueryContext(ctx, sql)                       // want
	_ = ws.QueryRowContext(ctx, sql).Scan(&name)           // want
	_, _ = ws.PrepareContext(ctx, sql)                     // want
	later := conn.Exec                                     // want
	_, err = later(ctx, sql)
	return err
}

var _ = run
