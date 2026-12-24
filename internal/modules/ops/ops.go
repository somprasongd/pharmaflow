// Package ops looks after the running system: health now; backup, upgrade and alerts later.
// It does not know about sales, stock or customers.
package ops

import (
	"context"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/ops/internal/opsdb"
)

type Service struct {
	version string
	db      *opsdb.Queries
}

func New(version string, pool *pgxpool.Pool) *Service {
	return &Service{version: version, db: opsdb.New(pool)}
}

type Health struct {
	Version         string
	DatabaseVersion string
}

// Health asks the database, so an error means the shop cannot save anything.
func (s *Service) Health(ctx context.Context) (Health, error) {
	v, err := s.db.DatabaseVersion(ctx)
	return Health{Version: s.version, DatabaseVersion: v}, err
}
