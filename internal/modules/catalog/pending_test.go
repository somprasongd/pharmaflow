package catalog

import (
	"context"
	"fmt"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// todo is how many products wait for a pharmacist in the shop of who, and how many drugs are not checked.
func todo(t *testing.T, s *Service, who db.Actor) string {
	t.Helper()
	var waiting, unchecked int64
	if err := s.db.Read(t.Context(), who, func(ctx context.Context, r db.Reader) (err error) {
		if waiting, err = CountWaiting(ctx, r); err != nil {
			return err
		}
		unchecked, err = CountUnchecked(ctx, r)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return fmt.Sprint(waiting, " ", unchecked)
}

func TestPendingProducts(t *testing.T) {
	s, d := setup(t)
	a := inShop(t, s, owner, add(t, s, owner, false, drug()))
	inShop(t, s, owner, add(t, s, owner, false, named("Made-up product a"))) // the name of a drug in the central data
	inShop(t, s, owner, add(t, s, owner, false, bare(nil)))                  // anybody who edits products says what it is
	inShop(t, s, owner, add(t, s, owner, false, named("Food")))
	elsewhere := add(t, s, owner, false, drug())
	if got := todo(t, s, owner); got != "2 0" {
		t.Errorf("SYS-07/S1 %s", got)
	}
	inShop(t, s, stranger, add(t, s, stranger, false, drug()))
	inShop(t, s, branch, elsewhere)
	if here, there, other := todo(t, s, owner), todo(t, s, branch), todo(t, s, stranger); here != "2 0" || there != "1 0" || other != "1 0" {
		t.Errorf("SYS-07/S6 this shop %s, another of the group %s, another group %s", here, there, other)
	}
	exec(t, d.Owner, fmt.Sprintf("update catalog.product set needs_pharmacist = false where id = %d", a)) // as a copy of the central data
	if got := todo(t, s, owner); got != "1 1" {
		t.Errorf("SYS-07/S2 %s", got)
	}
	if got := suspend(s, t, owner, a, 1, true, "สมมติ"); got != "<nil>" || todo(t, s, owner) != "1 0" {
		t.Errorf("SYS-07/S4 suspended: %s, %s", got, todo(t, s, owner))
	}
	if got := suspend(s, t, owner, a, 2, false, "สมมติ"); got != "<nil>" || todo(t, s, owner) != "1 1" {
		t.Errorf("SYS-07/S4 sold again: %s, %s", got, todo(t, s, owner))
	}
	if err := s.changeProduct(t.Context(), pharmacist, a, 1, true, read(t, s, owner, a).details); err != nil || todo(t, s, owner) != "1 0" {
		t.Errorf("SYS-07/S4 confirmed: %v, %s", err, todo(t, s, owner))
	}
}
