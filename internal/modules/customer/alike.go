package customer

import (
	"cmp"
	"context"
	"errors"
	"slices"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerapi"
	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// Files that may be of one customer, as two tills each added the same person (test/scenarios/CUS-03.md from S50). A mother and her child share a phone too, so a
// pharmacist says which it is. They are shown as groups of who shares one phone or name, and not as pairs: a family of six would be 15 questions.

const (
	customersDiffer = "customer.different"
	onAlikePage     = 20 // groups
	inAlikeGroup    = 20 // people. DifferentCustomers takes as many
)

var errDifferChanged = problem.New(problem.Conflict, "changed", "มีแฟ้มที่ถูกแก้หรือรวมกับแฟ้มอื่นไปก่อน จึงยังไม่ได้บันทึกคำตอบ ดูรายการใหม่แล้วตอบอีกครั้ง")

// pairs are the numbers of two main files that are of different people, each both ways round.
type pairs map[[2]int64]bool

// groupsOf gives who shares a phone or a name, without who was compared with all others of the group. The first of a group was compared with the fewest, and who was not
// compared with them comes next: so an answer about the first ones always gets further.
func groupsOf(rows []customerdb.ListAlikeRow, different pairs) (all [][]customerdb.ListAlikeRow) {
	others := map[int64][]int64{}
	for p := range different {
		others[p[0]] = append(others[p[0]], p[1])
	}
	for n := 0; len(rows) > 0; rows = rows[n:] {
		isHere, compared, isDone := map[int64]bool{}, map[int64]int{}, map[int64]int{}
		for n = 0; n < len(rows) && rows[n].Place == rows[0].Place; n++ {
			isHere[rows[n].ID] = true
		}
		for id := range isHere {
			for _, other := range others[id] {
				if isHere[other] {
					compared[id]++
				}
			}
		}
		people := slices.DeleteFunc(slices.Clone(rows[:n]), func(one customerdb.ListAlikeRow) bool { return compared[one.ID] == n-1 })
		if len(people) == 0 {
			continue
		}
		slices.SortStableFunc(people, func(a, b customerdb.ListAlikeRow) int { return cmp.Compare(compared[a.ID], compared[b.ID]) })
		for _, other := range others[people[0].ID] {
			isDone[other] = 1
		}
		slices.SortStableFunc(people, func(a, b customerdb.ListAlikeRow) int { return cmp.Compare(isDone[a.ID], isDone[b.ID]) })
		all = append(all, people)
	}
	return all
}

func readAlike(ctx context.Context, r db.Reader) ([][]customerdb.ListAlikeRow, pairs, error) {
	rows, err := customerdb.New(r).ListAlike(ctx)
	if err != nil {
		return nil, nil, err
	}
	said, err := customerdb.New(r).ListDifferent(ctx)
	different := pairs{}
	for _, one := range said {
		different[[2]int64{one.CustomerID, one.OtherID}], different[[2]int64{one.OtherID, one.CustomerID}] = true, true
	}
	return groupsOf(rows, different), different, err
}

// mayMerge is lockToMerge for who only reads.
func mayMerge(ctx context.Context, r db.Reader) error {
	if err := org.StillMay(ctx, r, org.ViewCustomers); err != nil {
		return err
	}
	err := org.StillMay(ctx, r, org.Classify)
	if errors.Is(err, org.ErrForbidden) {
		return errPharmacistOnly
	}
	return err
}

// CountAlike is how many groups wait for a pharmacist, for the pending work.
func CountAlike(ctx context.Context, r db.Reader) (int64, error) {
	groups, _, err := readAlike(ctx, r)
	return int64(len(groups)), err
}

func (s *Service) alike(ctx context.Context, who db.Actor, after *int64) (customerapi.AlikeCustomers, error) {
	out := customerapi.AlikeCustomers{Groups: []customerapi.AlikeGroup{}}
	err := s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		if err := mayMerge(ctx, r); err != nil {
			return err
		}
		groups, different, err := readAlike(ctx, r)
		last := int64(0)
		for _, people := range groups {
			if after != nil && people[0].Place <= *after {
				continue
			} else if len(out.Groups) == onAlikePage {
				out.Next = &last
				break
			}
			out.Groups, last = append(out.Groups, onPage(people, different)), people[0].Place
		}
		return err
	})
	return out, err
}

func onPage(people []customerdb.ListAlikeRow, different pairs) customerapi.AlikeGroup {
	out := customerapi.AlikeGroup{By: customerapi.Name, IsMore: len(people) > inAlikeGroup}
	if !people[0].ByName {
		out.By, out.PhoneEnd = customerapi.Phone, endOf(people[0].FoundPhone)
	}
	people = people[:min(len(people), inAlikeGroup)]
	for _, one := range people {
		its := customerapi.AlikeCustomer{Key: one.Key.Bytes, Version: one.Version, Name: one.Name, PhoneEnd: endOf(one.Phone), DifferentFrom: []uuid.UUID{}}
		if one.IsMerged {
			its.FoundAs = &one.FoundName
		}
		for _, other := range people {
			if different[[2]int64{one.ID, other.ID}] {
				its.DifferentFrom = append(its.DifferentFrom, other.Key.Bytes)
			}
		}
		out.Customers = append(out.Customers, its)
	}
	return out
}

// endOf is all of a phone that a list shows.
func endOf(phone *string) *string {
	if phone == nil {
		return nil
	}
	return new((*phone)[len(*phone)-endOfPhone:])
}

// differ says that each of these is another person than each of the others, when none of them changed since who asks saw them. added: the
// answers that were not there before, to withdraw them.
func (s *Service) differ(ctx context.Context, who db.Actor, in []customerapi.DifferentCustomer) (added []int64, err error) {
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := lockToMerge(ctx, tx); err != nil {
			return err
		}
		keys := make([]pgtype.UUID, len(in))
		for i, one := range in {
			keys[i] = pgtype.UUID{Bytes: one.Key, Valid: true}
		}
		q, ids, isChanged := customerdb.New(tx), []int64{}, false
		if err := q.LockCustomers(ctx, keys); err != nil {
			return err
		}
		for i, key := range keys {
			now, err := q.ReadCustomer(ctx, key)
			if db.NoRow(err) { // whatever the others are
				return errNoCustomer
			} else if err != nil {
				return err
			}
			ids, isChanged = append(ids, now.ID), isChanged || now.IntoKey.Valid || now.Version != in[i].Version
		}
		if slices.Sort(ids); len(slices.Compact(ids)) < max(len(in), 2) {
			return problem.Wrong(problem.Field{Name: "customers", Message: "เลือกอย่างน้อย 2 แฟ้มที่ไม่ซ้ำกัน"})
		} else if isChanged {
			return errDifferChanged
		} else if added, err = q.SaveDifferent(ctx, ids); err != nil || len(added) == 0 {
			return err
		}
		return filesInTrace(ctx, tx, customersDiffer, ids...)
	})
	return added, err
}
