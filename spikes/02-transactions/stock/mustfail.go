//go:build mustfail

package stock

import (
	"context"

	"spike/db"
)

// A query that calls a command. This must not compile.
func (s *Service) queryCallsCommand(ctx context.Context, r db.Reader) error {
	return s.Receive(ctx, r, "p", 1, func() {})
}
