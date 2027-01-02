package customer

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerapi"
	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// Two files of one customer (test/scenarios/CUS-03.md). One counts as the other, the main one, until they are split: no row moves. To merge two people is worse
// than to have one twice, as what they may not take would be mixed up. So only a pharmacist does it, after a look at both.

const (
	customerMerged = "customer.merged"
	customerSplit  = "customer.split"
)

var (
	errPharmacistOnly = problem.New(problem.Forbidden, "pharmacist_only", "รวมหรือแยกแฟ้มลูกค้า และดูหรือตอบว่าแฟ้มใดเป็นคนละคน ได้เฉพาะเภสัชกรที่มีเลขใบประกอบ")
	errConfirm        = problem.New(problem.Conflict, "confirm_required", "ดูทั้งสองแฟ้มก่อน ถ้าเป็นคนเดียวกันแน่นอนจึงยืนยัน")
	errSameCustomer   = problem.New(problem.Conflict, "same_customer", "เลือกอีกแฟ้ม รวมกับตัวเองไม่ได้")
	errMerged         = problem.New(problem.Conflict, "merged", "แฟ้มนี้รวมกับแฟ้มอื่นแล้ว จึงยังไม่ได้บันทึก เปิดแฟ้มอีกครั้งเพื่อดูและแก้ที่แฟ้มหลัก")
	errMainMerged     = problem.New(problem.Conflict, "main_merged", "แฟ้มหลักที่เลือกรวมกับแฟ้มอื่นอยู่ เลือกแฟ้มที่มันรวมอยู่ด้วยแทน")
	errIsMain         = problem.New(problem.Conflict, "is_main", "มีแฟ้มอื่นรวมอยู่กับแฟ้มนี้ แยกแฟ้มนั้นออกก่อน หรือใช้แฟ้มนี้เป็นแฟ้มหลัก")
	errMergedAgain    = problem.New(problem.Conflict, "changed", "แฟ้มนี้ถูกแยกแล้วรวมใหม่ จึงยังไม่ได้แยก เปิดแฟ้มอีกครั้งเพื่อดูการรวมล่าสุด")
	errNoMerge        = problem.New(problem.NotFound, "merge_not_found", "ไม่พบการรวมนี้")
)

// Bills counts the bills for the customer with a key that this person may see, of all their files. With since only those that say this very key, and were sold
// from then on. Nil: they may see none. The module of the sale knows it.
type Bills func(ctx context.Context, who db.Actor, key pgtype.UUID, since time.Time) (*int64, error)

// Counting is the service that can merge files.
func (s *Service) Counting(bills Bills) *Service { return &Service{s.db, bills} }

// Files are all files of one customer. The first is the one that they count as. No IDs: this legal entity has no file with the key that was asked for.
type Files struct {
	IDs  []int64
	Keys []pgtype.UUID
}

// FilesOf gives the files of the customer with this key, for another module. Nothing tells whether another legal entity has one.
func FilesOf(ctx context.Context, r db.Reader, key pgtype.UUID) (Files, error) {
	row, _, err := readMain(ctx, r, key)
	if db.NoRow(err) {
		return Files{Keys: []pgtype.UUID{key}}, nil
	} else if err != nil {
		return Files{}, err
	}
	out := Files{[]int64{row.ID}, []pgtype.UUID{row.Key}}
	merged, err := customerdb.New(r).ListMerged(ctx, row.ID)
	for _, m := range merged {
		out.IDs, out.Keys = append(out.IDs, m.CustomerID), append(out.Keys, m.Key)
	}
	return out, err
}

// mergedInto is errMerged with the key of the main file, for who wanted to change the other one.
type mergedInto struct {
	error
	main uuid.UUID
}

func (m mergedInto) Unwrap() error { return m.error }

// readMain reads the file that the one with this key counts as. isMerged: that is another one.
func readMain(ctx context.Context, r db.Reader, key pgtype.UUID) (row customerdb.ReadCustomerRow, isMerged bool, err error) {
	row, err = customerdb.New(r).ReadCustomer(ctx, key)
	if err == nil && row.IntoKey.Valid {
		isMerged = true
		row, err = customerdb.New(r).ReadCustomer(ctx, row.IntoKey)
	}
	return row, isMerged, err
}

// lockToMerge is for who merges, splits or says that two are different people, before anything tells them whether there is such a file.
func lockToMerge(ctx context.Context, tx *db.Tx) error {
	if err := org.LockRights(ctx, tx, org.ViewCustomers); err != nil {
		return err
	}
	err := org.LockRights(ctx, tx, org.Classify) // what only a pharmacist with a licence number has
	if errors.Is(err, org.ErrForbidden) {
		return errPharmacistOnly
	}
	return err
}

// merge says that two files are of one customer, when who asks has seen both as they are now. Otherwise ask is what they have to look at first.
func (s *Service) merge(ctx context.Context, who db.Actor, key pgtype.UUID, in customerapi.CustomerMerge) (ask customerapi.CustomerMergeRefused, err error) {
	into := pgtype.UUID{Bytes: in.IntoKey, Valid: true}
	var bills [2]*int64
	for i, of := range []pgtype.UUID{key, into} {
		if bills[i], err = s.bills(ctx, who, of, time.Time{}); err != nil {
			return ask, err
		}
	}
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		ask = customerapi.CustomerMergeRefused{} // Write may run again
		if err := lockToMerge(ctx, tx); err != nil {
			return err
		} else if key == into {
			return errSameCustomer
		}
		q := customerdb.New(tx)
		if err := q.LockCustomers(ctx, []pgtype.UUID{key, into}); err != nil {
			return err
		}
		one, err := q.ReadCustomer(ctx, key)
		main, mainErr := q.ReadCustomer(ctx, into)
		if err = cmp.Or(err, mainErr); db.NoRow(err) { // the same answer whichever is not there
			return errNoCustomer
		} else if err != nil {
			return err
		}
		merged, err := q.ListMerged(ctx, one.ID)
		if err != nil {
			return err
		}
		switch {
		case one.IntoKey == into:
			return nil // sent again, or somebody else said the same
		case one.IntoKey.Valid:
			return errMerged
		case main.IntoKey.Valid:
			return errMainMerged
		case len(merged) > 0:
			return errIsMain
		}
		withMain, err := q.ListMerged(ctx, main.ID)
		if err != nil {
			return err
		}
		steps, err := q.CountMergeSteps(ctx, []int64{one.ID, main.ID})
		if err != nil {
			return err
		}
		now := customerapi.CustomerMergeRefused{Code: errConfirm.Code, Message: errConfirm.Message,
			File: &customerapi.ComparedCustomer{Name: one.Name, Phone: one.Phone, Bills: bills[0]},
			Into: &customerapi.ComparedCustomer{Name: main.Name, Phone: main.Phone, Bills: bills[1], Files: len(withMain)}}
		// It is another one for the same two after they were merged and split, and when the main one is the other.
		plain, err := json.Marshal([]any{now, one.ID, one.Version, main.ID, main.Version, steps})
		if err != nil {
			return err
		}
		now.Seen = fmt.Sprintf("%x", sha256.Sum256(plain))
		if in.Seen == nil || *in.Seen != now.Seen {
			ask = now
			return filesInTrace(ctx, tx, customerOpened, one.ID, main.ID) // they see all of both
		}
		if err := audit.Do(ctx, tx, customerMerged, ""); err != nil {
			return err
		} else if err := q.MergeCustomer(ctx, customerdb.MergeCustomerParams{ID: one.ID, IntoID: main.ID, IntoVersion: main.Version, By: who.Staff}); err != nil {
			return err
		}
		return filesInTrace(ctx, tx, customerMerged, one.ID, main.ID)
	})
	if err != nil {
		return customerapi.CustomerMergeRefused{}, err
	}
	return ask, nil
}

// filesInTrace puts the number of each file in the trace. The row of the merge itself is there without them, as no entry has a value of a customer.
func filesInTrace(ctx context.Context, tx *db.Tx, action string, ids ...int64) error {
	for _, id := range ids {
		if err := audit.Event(ctx, tx, action, "", audit.Row{Table: "customer.customer", ID: id}); err != nil {
			return err
		}
	}
	return nil
}

// split ends one merge of a file. What came to the main one meanwhile stays there.
func (s *Service) split(ctx context.Context, who db.Actor, key pgtype.UUID, merge int64) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := lockToMerge(ctx, tx); err != nil {
			return err
		}
		q, its := customerdb.New(tx), customerdb.ReadMergeParams{Merge: merge, Key: key}
		was, err := q.ReadMerge(ctx, its)
		if db.NoRow(err) {
			return errNoMerge
		} else if err != nil {
			return err
		} else if err := q.LockCustomers(ctx, []pgtype.UUID{key, was.IntoKey}); err != nil {
			return err
		}
		now, err := q.ReadMerge(ctx, its) // as it is with the locks
		if err != nil {
			return err
		} else if now.IsUndone {
			one, err := q.ReadCustomer(ctx, key)
			if err == nil && one.IntoKey.Valid { // somebody merged it again, and who asks has not seen that
				return errMergedAgain
			}
			return err
		} else if err := audit.Do(ctx, tx, customerSplit, ""); err != nil {
			return err
		} else if err := q.SplitCustomer(ctx, customerdb.SplitCustomerParams{Merge: merge, By: who.Staff}); err != nil {
			return err
		}
		return filesInTrace(ctx, tx, customerSplit, now.ID, now.IntoID)
	})
}
