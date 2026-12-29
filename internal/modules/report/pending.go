package report

import (
	"context"
	"slices"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/report/internal/reportapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// Source is one kind of pending work. The module that has the data counts it, and internal/server has the list.
type Source struct {
	Kind   string // named after what it is about, such as product.waiting
	Title  string // in Thai
	OpenAt string // the page of the web app where it is done
	Urgent bool   // something cannot go on until it is done

	// Needs are the rights to do this work. Who lacks one does not hear of it. AnyOf: one of these is enough.
	Needs, AnyOf []org.Right

	// Count is how many there are now in the shop of the transaction. Nothing is kept about the work, so it is gone when
	// what causes it is.
	Count func(ctx context.Context, r db.Reader) (int64, error)
	// List is in place of Count, of a kind whose work is told one by one: the first of them, how many there are, and what more the address of the page needs to show them.
	List func(ctx context.Context, r db.Reader) (items []Item, n int64, more string, err error)
}

// Item is one piece of work. Since nil: nobody knows.
type Item struct {
	Title, Detail, OpenAt string
	Since                 *time.Time
}

// patience is how long one source may take, so that a slow one does not hide the others. They are asked one after the
// other, and patienceForAll is for all of them, however many there are: the web app gives up after 10 seconds.
var patience, patienceForAll = 1500 * time.Millisecond, 6 * time.Second

// pending asks each source in a transaction of its own: PostgreSQL ends one after the first error.
func (s *Service) pending(ctx context.Context, who org.Caller) []reportapi.PendingWork {
	out := []reportapi.PendingWork{}
	inTime, cancel := context.WithTimeout(ctx, patienceForAll)
	defer cancel()
	for _, one := range s.sources {
		if slices.ContainsFunc(one.Needs, func(r org.Right) bool { return !who.May(r) }) || len(one.AnyOf) > 0 && !slices.ContainsFunc(one.AnyOf, who.May) {
			continue
		}
		work := reportapi.PendingWork{Kind: one.Kind, Title: one.Title, IsUrgent: one.Urgent, OpenAt: one.OpenAt}
		if items, n, more, err := s.ask(inTime, who.Actor, one); err != nil {
			log.Error(ctx, "pending work could not be counted, and is shown as not known", log.Job(one.Kind), log.Err(err))
		} else if n == 0 {
			continue
		} else {
			work.Count = &n
			work.OpenAt += more
			if one.List != nil {
				work.Items = &[]reportapi.PendingItem{}
			}
			for _, item := range items {
				*work.Items = append(*work.Items, reportapi.PendingItem{Title: item.Title, Detail: item.Detail, Since: item.Since, OpenAt: item.OpenAt})
			}
		}
		out = append(out, work)
	}
	return out
}

func (s *Service) ask(ctx context.Context, who db.Actor, one Source) (items []Item, n int64, more string, err error) {
	ctx, cancel := context.WithTimeout(ctx, patience)
	defer cancel()
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		if one.List != nil {
			items, n, more, err = one.List(ctx, r)
		} else {
			n, err = one.Count(ctx, r)
		}
		return err
	})
	return items, n, more, err
}
