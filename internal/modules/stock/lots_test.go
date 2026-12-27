package stock

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

func changes(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	return rows(t, pool, "select count(*)::text from stock.lot_change")
}

func TestNoCorrectionWithoutHistory(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 10, nil))
	const add = "insert into stock.lot_change (lot_id, version, lot_no, reason"
	for sql, want := range map[string]string{
		"select set_config('pf.action', 'lot.corrected', true); update stock.lot set lot_no = 'x'":            "42501 ",
		"select set_config('pf.action', 'lot.corrected', true); update stock.lot set mfg_date = '2026-01-01'": "42501 ",
		"select set_config('pf.action', 'lot.corrected', true); update stock.lot set exp_date = '2099-01-01'": "42501 ",
		"update stock.lot_change set reason = 'x'":                                                            "42501 ",
		"delete from stock.lot_change":                                                                        "42501 ",
		add + ", old_lot_no) values (1, 1, 'x', 'x', 'made up')":                                              "42501 ",
		add + ", shop_id) values (1, 1, 'x', 'x', 2)":                                                         "42501 ",
		add + ") values (1, 2, 'x', 'x')":                                                                     "23001 lot_change_in_turn",
		"select set_config('pf.action', 'lot.corrected', true); " + add + ") values (1, 1, null, 'x')":        "23514 lot_change_of_something",
		"select set_config('pf.action', 'lot.corrected', true); " + add + ") values (1, 1, 'x', null)":        "23502 ",
		"select set_config('pf.action', 'lot.corrected', true); " + add + ") values (1, 1, 'x', ' ')":         "23514 lot_change_reason_check",
		"select set_config('pf.action', 'lot.corrected', true); " + add + ") values (99, 1, 'x', 'x')":        "23503 lot_change_shop_id_lot_id_fkey",
		add + ", created_by) values (1, 1, 'x', 'x', 2)":                                                      "42501 ",
		add + ") values (1, 1, ' ', 'x')":                                                                     "23514 lot_change_number",
		add + ", mfg_date) values (1, 1, 'x', 'x', '0026-01-01')":                                             "23514 lot_change_made_from_2000",
		add + ", mfg_date) values (1, 1, 'x', 'x', '2569-01-01')":                                             "23514 lot_change_made_from_2000",
		add + ", exp_date) values (1, 1, 'x', 'x', '0026-12-31')":                                             "23514 lot_change_expires_from_2000",
		add + ", exp_date) values (1, 1, 'x', 'x', '2569-12-31')":                                             "23514 lot_change_expires_from_2000",
		add + ", mfg_date, exp_date) values (1, 1, 'x', 'x', '2027-01-01', '2026-12-31')":                     "23514 lot_change_made_before_it_expires",
		"insert into stock.lot (product_id, mfg_date, created_by, updated_by) values (1, '0026-01-01', 1, 1)": "23514 lot_made_from_2000",
		"insert into stock.lot (product_id, exp_date, created_by, updated_by) values (1, '0026-12-31', 1, 1)": "23514 lot_expires_from_2000",
		add + ") values (1, 1, 'x', 'x')":                                                                     "P0001 ", // nobody said what is done (audit.Do)
	} {
		err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) (err error) {
			for _, one := range strings.Split(sql, "; ") {
				if _, err = tx.Exec(ctx, one); err != nil {
					break
				}
			}
			return err
		})
		equal(t, "STK-11/S11 "+sql, said(err), want)
		if pg, ok := errors.AsType[*pgconn.PgError](err); ok && strings.Contains(pg.Detail, "Failing row") {
			t.Errorf("STK-11/S11 %s: the log of PostgreSQL gets the row: %s", sql, pg.Detail)
		}
	}
	equal(t, "STK-11/S11", changes(t, pool)+rows(t, pool, "select num_nonnulls(lot_no, mfg_date, exp_date)::text from stock.lot"), "00")
}

// waiting returns when so many others wait for a lock.
func waiting(t *testing.T, pool *pgxpool.Pool, want string) error {
	t.Helper()
	const waits = `select count(distinct w.pid)::text from pg_locks w where not w.granted
		and exists (select from pg_locks h where h.pid = w.pid and h.database = (select oid from pg_database where datname = current_database()))`
	for end := time.Now().Add(20 * time.Second); rows(t, pool, waits) != want; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			return errors.New("nobody waits")
		}
	}
	return nil
}

func TestHistoryOfLot(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 10, nil))
	add := func(ctx context.Context, tx *db.Tx, values string) error {
		_, err := tx.Exec(ctx, "select set_config('pf.action', 'lot.corrected', true)")
		if err == nil {
			_, err = tx.Exec(ctx, "insert into stock.lot_change (lot_id, reason, version, lot_no, mfg_date, exp_date) values (1, 'สมมติ', "+values+")")
		}
		return err
	}
	save := func(who db.Actor, values string) string {
		return said(s.db.Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) error { return add(ctx, tx, values) }))
	}
	colleague := db.Actor{Shop: 1, Staff: 2}
	equal(t, "STK-11/S11 the first", save(colleague, "1, 'A1', '2026-01-01', null"), "<nil>")
	equal(t, "STK-11/S11 the same version again", save(owner, "1, 'B1', null, null"), "23001 lot_change_in_turn")
	second := make(chan string, 1)
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		if err := add(ctx, tx, "2, 'A2', null, '2099-12-31'"); err != nil {
			return err
		}
		go func() { second <- save(colleague, "2, 'B2', null, null") }()
		return waiting(t, pool, "1")
	}); err != nil {
		t.Fatal("STK-11/S11 ", err)
	}
	equal(t, "STK-11/S11 at the same moment", soon.From(t, "the other", second), "23001 lot_change_in_turn")
	equal(t, "STK-11/S11 all not known, and one more in the same statement", save(colleague, "3, null, null, null), (1, 'สมมติ', 4, 'A4', null, null"), "<nil>")
	equal(t, "STK-11/S11 who, and what was there before", rows(t, pool, "select format('%s %s: %s %s %s > %s %s %s', version, created_by, coalesce(old_lot_no, '-'), coalesce(old_mfg_date::text, '-'), coalesce(old_exp_date::text, '-'), coalesce(lot_no, '-'), coalesce(mfg_date::text, '-'), coalesce(exp_date::text, '-')) from stock.lot_change order by version"),
		"1 2: - - - > A1 2026-01-01 -, 2 1: A1 2026-01-01 - > A2 - 2099-12-31, 3 2: A2 - 2099-12-31 > - - -, 4 2: - - - > A4 - -")
	equal(t, "STK-11/S11 who changed the lot last", rows(t, pool, "select updated_by::text from stock.lot"), "2")
	if _, err := pool.Exec(t.Context(), "select set_config('pf.action', 'made.up', true), set_config('pf.staff_id', '1', true); update stock.lot_change set old_lot_no = 'x' where version = 2; delete from stock.lot_change where version = 3"); err != nil {
		t.Fatal(err)
	}
	equal(t, "STK-11/S11 who can change the history leaves a trace", rows(t, pool, "select concat_ws(' ', change, before ->> 'old_lot_no', after ->> 'old_lot_no') from platform.audit_log where entity = 'stock.lot_change' order by id"),
		"update A1 x, delete A2")
}
