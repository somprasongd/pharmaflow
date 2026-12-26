package catalog

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// CountWaiting is how many products the shop of the transaction would sell if a pharmacist confirmed them.
func CountWaiting(ctx context.Context, r db.Reader) (int64, error) {
	n, err := catalogdb.New(r).CountPending(ctx, r.Actor().Shop)
	return n.Waiting, err
}

// CountUnchecked is how many drugs that shop can sell and no pharmacist has checked (ADR 0038).
func CountUnchecked(ctx context.Context, r db.Reader) (int64, error) {
	n, err := catalogdb.New(r).CountPending(ctx, r.Actor().Shop)
	return n.Unchecked, err
}
