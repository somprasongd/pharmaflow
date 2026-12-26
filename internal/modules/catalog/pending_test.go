package catalog

import (
	"context"
	"fmt"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// todo is how many products wait for a pharmacist in the shop of who, have no kind, and are not checked.
func todo(t *testing.T, s *Service, who db.Actor) string {
	t.Helper()
	var waiting, unknown, unchecked int64
	if err := s.db.Read(t.Context(), who, func(ctx context.Context, r db.Reader) (err error) {
		if waiting, err = CountWaiting(ctx, r); err != nil {
			return err
		}
		if unknown, err = CountKindUnknown(ctx, r); err != nil {
			return err
		}
		unchecked, err = CountUnchecked(ctx, r)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return fmt.Sprint(waiting, unknown, unchecked)
}

func TestPendingProducts(t *testing.T) {
	s, d := setup(t)
	a := inShop(t, s, owner, add(t, s, owner, false, drug()))
	inShop(t, s, owner, add(t, s, owner, false, named("Made-up product a"))) // the name of a drug in the central data
	thing := inShop(t, s, owner, add(t, s, owner, false, bare(nil)))         // anybody who edits products says what it is
	food := inShop(t, s, owner, add(t, s, owner, false, named("Food")))
	elsewhere := add(t, s, owner, false, drug())
	if got := todo(t, s, owner); got != "2 1 1" {
		t.Errorf("SYS-07/S1 SYS-07/S9 %s", got)
	}
	inShop(t, s, stranger, add(t, s, stranger, false, drug()))
	inShop(t, s, branch, elsewhere)
	if here, there, other := todo(t, s, owner), todo(t, s, branch), todo(t, s, stranger); here != "2 1 1" || there != "1 0 0" || other != "1 0 0" {
		t.Errorf("SYS-07/S6 this shop %s, another of the group %s, another group %s", here, there, other)
	}
	exec(t, d.Owner, fmt.Sprintf("update catalog.product set needs_pharmacist = false where id = %d", a)) // as a copy of the central data
	if got := todo(t, s, owner); got != "1 1 2" {
		t.Errorf("SYS-07/S2 %s", got)
	}
	if got := suspend(s, t, owner, a, 1, true, "สมมติ"); got != "<nil>" || todo(t, s, owner) != "1 1 1" {
		t.Errorf("SYS-07/S4 suspended: %s, %s", got, todo(t, s, owner))
	}
	if got := suspend(s, t, owner, a, 2, false, "สมมติ"); got != "<nil>" || todo(t, s, owner) != "1 1 2" {
		t.Errorf("SYS-07/S4 sold again: %s, %s", got, todo(t, s, owner))
	}
	for i, id := range []int64{a, food} {
		if err := s.changeProduct(t.Context(), pharmacist, id, 1, true, read(t, s, owner, id).details); err != nil || todo(t, s, owner) != fmt.Sprint("1 1 ", 1-i) {
			t.Errorf("SYS-07/S4 confirmed: %v, %s", err, todo(t, s, owner))
		}
	}
	if err := s.changeProduct(t.Context(), owner, thing, 1, false, bare(ptr("household"))); err != nil || todo(t, s, owner) != "1 0 1" {
		t.Errorf("SYS-07/S4 its kind is said: %v, %s", err, todo(t, s, owner))
	}
}
