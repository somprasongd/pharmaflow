package stock

import (
	"context"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func changes(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	return rows(t, pool, "select count(*)::text from stock.lot_change")
}

func TestNoCorrectionWithoutHistory(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 10, nil))
	const add = "insert into stock.lot_change (created_by, lot_id, version, lot_no, reason"
	for sql, want := range map[string]string{
		"select set_config('pf.action', 'lot.corrected', true); update stock.lot set lot_no = 'x'":            "42501 ",
		"select set_config('pf.action', 'lot.corrected', true); update stock.lot set mfg_date = '2026-01-01'": "42501 ",
		"select set_config('pf.action', 'lot.corrected', true); update stock.lot set exp_date = '2099-01-01'": "42501 ",
		"update stock.lot_change set reason = 'x'":                                                            "42501 ",
		"delete from stock.lot_change":                                                                    "42501 ",
		add + ", old_lot_no) values (1, 1, 1, 'x', 'x', 'made up')":                                       "42501 ",
		add + ", shop_id) values (1, 1, 1, 'x', 'x', 2)":                                                  "42501 ",
		add + ") values (1, 1, 2, 'x', 'x')":                                                              "23001 lot_change_in_turn",
		"select set_config('pf.action', 'lot.corrected', true); " + add + ") values (1, 1, 1, null, 'x')": "23514 lot_change_of_something",
		"select set_config('pf.action', 'lot.corrected', true); " + add + ") values (1, 1, 1, 'x', null)": "23502 ",
		"select set_config('pf.action', 'lot.corrected', true); " + add + ") values (1, 1, 1, 'x', ' ')":  "23514 lot_change_reason_check",
		"select set_config('pf.action', 'lot.corrected', true); " + add + ") values (1, 99, 1, 'x', 'x')": "23503 lot_change_shop_id_lot_id_fkey",
		add + ") values (1, 1, 1, 'x', 'x')":                                                              "P0001 ", // nobody said what is done (audit.Do)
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
	}
	equal(t, "STK-11/S11", changes(t, pool)+rows(t, pool, "select num_nonnulls(lot_no, mfg_date, exp_date)::text from stock.lot"), "00")
}
