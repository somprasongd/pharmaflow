//go:build mustfail

package spike

import (
	"context"

	"spike/db"
)

func writesWithoutNamingTheBranch(ctx context.Context, e *db.EntityTx, add func(context.Context, *db.Tx) error) error {
	return add(ctx, e) // must not compile: an EntityTx is not a Tx
}
