package org

import (
	"context"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

func TestPendingTopics(t *testing.T) {
	l, who := withLogos(t), at(1, boss)
	exec(t, l.owner, "insert into org.shop_option (shop_id, key, enabled, reason, switched_at, switched_by, updated_by) values (1, 'sell_tramadol', true, 'สมมติ', now(), 1, 1)")
	holds := func(scenario string, want int64) {
		t.Helper()
		var n, clinical int64
		if err := dbtest.Read(t, l.db, who, func(ctx context.Context, r db.Reader) (err error) {
			if n, err = CountUnconfirmed(ctx, r); err != nil {
				return err
			}
			clinical, err = CountUnconfirmedClinical(ctx, r)
			return err
		}); err != nil || n != want || clinical != 1 {
			t.Errorf("%s %d topics, want %d, and %d that take a PIN, want 1: %v", scenario, n, want, clinical, err)
		}
	}
	exec(t, l.owner, "insert into org.shop_option (shop_id, key, enabled, reason, switched_at, switched_by, updated_by) values (2, 'drug_bulk_price', true, 'สมมติ', now(), 5, 5)")
	holds("SYS-07/S6", 0)
	for _, key := range prices[:2] {
		if err := l.openTopic(t.Context(), Session{Actor: who}, key, because, 0, nil); err != nil {
			t.Fatal(err)
		}
	}
	holds("SYS-07/S3", 2)
	if err := l.closeTopic(t.Context(), Session{Actor: who}, DrugBulkPrice); err != nil {
		t.Fatal(err)
	}
	holds("SYS-07/S4", 1)
	told := l.told(t, who, can, "สมมติ 1/2569")
	holds("SYS-07/S4", 1) // the letter itself is missing
	if got := l.attach(t, who, told, 0, "", letter()); got != "<nil>" {
		t.Fatal(got)
	}
	holds("SYS-07/S4", 0)
}
