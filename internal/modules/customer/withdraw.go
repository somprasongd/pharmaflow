package customer

import (
	"context"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerapi"
	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const differentWithdrawn = "customer.different_withdrawn"

var errNoAnswer = problem.New(problem.NotFound, "answer_not_found", "ไม่พบคำตอบที่จะถอน จึงยังไม่ได้ถอนคำตอบใด")

// withdraw takes back those of these answers that still hold, and says how many that were. Whoever came too late changes nothing and hears it from the number.
func (s *Service) withdraw(ctx context.Context, who db.Actor, answers []int64) (n int, err error) {
	slices.Sort(answers)
	answers = slices.Compact(answers)
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := lockToMerge(ctx, tx); err != nil {
			return err
		}
		q, keys, files := customerdb.New(tx), []pgtype.UUID{}, []int64{}
		rows, err := q.ListAnswers(ctx, answers)
		if err != nil {
			return err
		} else if len(rows) == 0 || len(rows) < len(answers) {
			return errNoAnswer
		}
		for _, one := range rows {
			keys = append(keys, one.Key, one.OtherKey)
		}
		if err := q.LockCustomers(ctx, keys); err != nil {
			return err
		}
		done, err := q.WithdrawDifferent(ctx, answers)
		if err != nil {
			return err
		}
		for _, one := range done {
			files = append(files, one.CustomerID, one.OtherID)
		}
		n = len(done)
		slices.Sort(files)
		return filesInTrace(ctx, tx, differentWithdrawn, slices.Compact(files)...)
	})
	return n, err
}

// differences gives the answers about one customer that hold now.
func (s *Service) differences(ctx context.Context, who db.Actor, key pgtype.UUID) (customerapi.CustomerDifferences, error) {
	out := customerapi.CustomerDifferences{Answers: []customerapi.DifferentAnswer{}}
	err := s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		if err := mayMerge(ctx, r); err != nil {
			return err
		}
		file, _, err := readMain(ctx, r, key)
		if db.NoRow(err) {
			return errNoCustomer
		} else if err != nil {
			return err
		}
		rows, err := customerdb.New(r).ListDifferentOf(ctx, customerdb.ListDifferentOfParams{ID: file.ID, Most: onFile + 1})
		if err != nil {
			return err
		}
		nameOf := naming(ctx, r, &err)
		out.IsMore = len(rows) > onFile
		for _, one := range rows[:min(len(rows), onFile)] {
			out.Answers = append(out.Answers, customerapi.DifferentAnswer{Id: one.ID, Key: one.Key.Bytes, Name: one.Name, PhoneEnd: endOf(one.Phone), SaidAt: one.SaidAt.Time, SaidBy: nameOf(&one.SaidBy), IsBeforeMerge: one.BeforeMerge})
		}
		return err
	})
	return out, err
}
