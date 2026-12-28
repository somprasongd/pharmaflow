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

// CountWaitingPictures is how many pictures wait in that shop for somebody who may edit products.
func CountWaitingPictures(ctx context.Context, r db.Reader) (int64, error) {
	return catalogdb.New(r).CountWaitingPictures(ctx, r.Actor().Shop)
}

// CountKindUnknown is how many that shop would sell if somebody said what kind they are.
func CountKindUnknown(ctx context.Context, r db.Reader) (int64, error) {
	n, err := catalogdb.New(r).CountPending(ctx, r.Actor().Shop)
	return n.KindUnknown, err
}

// CountUnchecked is how many that shop can sell and no pharmacist has checked: copies of drugs (ADR 0038), and what
// somebody said is not a drug (docs/design/02, gate 2).
func CountUnchecked(ctx context.Context, r db.Reader) (int64, error) {
	n, err := catalogdb.New(r).CountPending(ctx, r.Actor().Shop)
	return n.Unchecked, err
}
