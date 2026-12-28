package org

import (
	"context"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Standing is what somebody was in a shop at a time that is over.
type Standing int

const (
	NotHere     Standing = iota // had no role there, or nobody has that number
	Closed                      // in every shop
	NobodyKnows                 // somebody saved the person, a role or a right since
	Worked
)

// Was is one person in the shop of the transaction at that time. Only who Worked there has a role or a right.
type Was struct {
	Standing Standing
	roles    []Role
	rights   map[Right]lastDay
}

func (w Was) Is(role Role) bool { return slices.Contains(w.roles, role) }
func (w Was) May(r Right) bool  { return w.rights[r] != "" }

// PeopleAt tells what these people were at a time. It asks the database once, for one as for a thousand. Whom it does not
// know has no entry, which reads as NotHere.
func PeopleAt(ctx context.Context, r db.Reader, at time.Time, people []int64) (map[int64]Was, error) {
	rows, err := orgdb.New(r).PeopleAt(ctx, orgdb.PeopleAtParams{At: pgtype.Timestamptz{Time: at, Valid: true}, People: people})
	all := make(map[int64]Was, len(rows))
	for _, row := range rows {
		switch {
		case row.IsChanged:
			all[row.ID] = Was{Standing: NobodyKnows}
		case !row.Active:
			all[row.ID] = Was{Standing: Closed}
		case len(row.Roles) > 0:
			p := person{licensed: row.Licensed, given: texts[Right](row.Given), taken: texts[Right](row.Taken)}
			for _, role := range row.Roles {
				p.roles = append(p.roles, staffRole{role: Role(role)}) // those that had ended by then are not here
			}
			all[row.ID] = Was{Worked, texts[Role](row.Roles), p.rights()}
		}
	}
	return all, err
}

// NotAddedBy gives those of these numbers that no person had at a time, in any shop. Somebody may have one now, or get it later.
func NotAddedBy(ctx context.Context, r db.Reader, people []int64, at time.Time) ([]int64, error) {
	return orgdb.New(r).NotAddedBy(ctx, orgdb.NotAddedByParams{People: people, At: pgtype.Timestamptz{Time: at, Valid: true}})
}
