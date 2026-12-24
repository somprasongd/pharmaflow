package sql

import (
	"context"

	"github.com/jackc/pgx/v5"
)

func onlywindows(ctx context.Context, conn *pgx.Conn, name string) {
	_, _ = conn.Exec(ctx, "drop table "+name) // want
}

var _ = onlywindows
