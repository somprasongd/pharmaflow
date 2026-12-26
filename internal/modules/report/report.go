// Package report shows what comes from several modules at once: the pending work now, the dashboard and reports later. It
// keeps nothing of its own and changes nothing.
package report

import (
	"cmp"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

type Service struct {
	db      *db.DB
	sources []Source
}

// New takes the sources in the order to show them. The urgent ones come first in any case.
func New(d *db.DB, sources ...Source) *Service {
	first := func(s Source) int {
		if s.Urgent {
			return 0
		}
		return 1
	}
	return &Service{d, slices.SortedStableFunc(slices.Values(sources), func(a, b Source) int { return cmp.Compare(first(a), first(b)) })}
}
