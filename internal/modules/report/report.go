// Package report shows what comes from several modules at once: the pending work now, the dashboard and reports later. It
// keeps nothing of its own and changes nothing.
package report

import (
	"cmp"
	"fmt"
	"slices"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

type Service struct {
	db      *db.DB
	sources []Source

	patience, patienceForAll time.Duration
}

// New takes the sources in the order to show them. The urgent ones come first in any case. It panics
// when one is wrong, because its work would be missing and nobody would know: that is a mistake in the program, which every
// test of the server finds.
func New(d *db.DB, sources ...Source) *Service {
	kinds := map[string]bool{}
	for _, one := range sources {
		if !log.IsJob(one.Kind) || kinds[one.Kind] || (one.Count == nil) == (one.List == nil) || len(one.Needs)+len(one.AnyOf) == 0 || slices.ContainsFunc(slices.Concat(one.Needs, one.AnyOf), func(r org.Right) bool { return !org.Known(r) }) {
			panic(fmt.Sprintf("report: the source %q needs a kind of its own such as product.waiting, known rights, and a count or a list", one.Kind))
		}
		kinds[one.Kind] = true
	}
	first := func(s Source) int {
		if s.Urgent {
			return 0
		}
		return 1
	}
	return &Service{d, slices.SortedStableFunc(slices.Values(sources), func(a, b Source) int { return cmp.Compare(first(a), first(b)) }), patience, patienceForAll}
}

// Waiting is the service that waits so long for one source and for all of them. It is for tests that are not about the time:
// a busy machine needs more than a shop waits for.
func (s Service) Waiting(one, all time.Duration) *Service {
	s.patience, s.patienceForAll = one, all
	return &s
}
