package drugref_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// Every formula of the real items against what label_target says. No text of the data stands here.
func TestLabelsOfCentralItems(t *testing.T) {
	d := dbtest.NewWithCentralData(t)
	lines := func(sql string) map[string]string {
		found := map[string]string{}
		for _, row := range all[string](t, d.Owner, sql) {
			key, rest, _ := strings.Cut(row, " ")
			found[key] = rest
		}
		return found
	}
	const inUse = `drugref.label_target t join drugref.content c on c.current_revision_id = t.revision_id and c.withdrawn_at is null`
	const formulas = `drugref.item_formula f join drugref.item i on i.current_revision_id = f.item_revision_id where i.level = 'product' and i.kind = 'drug' and f.formula is not null`
	// By one item of each formula. There is none where a label is not found but by a person.
	ids := all[int64](t, d.Owner, "select min(i.id) from "+formulas+" group by f.formula")
	wanted := lines(`with f as materialized (select f.formula, min(i.id) as id from ` + formulas + ` group by 1), t as materialized (select c.code, drugref.main_formula(t.formula) as formula from ` + inUse + `)
		select f.id || ' ' || string_agg(distinct t.code, ' ' order by t.code) from f join t using (formula) group by f.id`)
	// How many drugs are in what the label is for, and how much belongs to its text.
	about := lines(`select distinct c.code || ' ' || cardinality(string_to_array(t.formula, '+')) || ' ' || (select count(*) from drugref.label_line n where n.revision_id = t.revision_id)
		|| ' ' || (select count(*) from drugref.revision_document s where s.revision_id = t.revision_id) from ` + inUse)
	drugs, exact := drugref.New(), 0
	for some := range slices.Chunk(ids, 500) { // each with a time of its own to answer
		if err := dbtest.Unscoped(t, db.New(d.App), func(ctx context.Context, r *db.Tx) error {
			found, err := drugs.ListItems(ctx, r, some)
			if err != nil {
				return err
			}
			for _, i := range found {
				labels, why, err := drugs.ListLabels(ctx, r, *i.DosageForm, *i.Route, i.Ingredients)
				if err != nil {
					return err
				}
				var got []string
				for _, l := range labels {
					if l.IsExact {
						got = append(got, l.Code)
					}
					if want := fmt.Sprint(len(i.Ingredients), len(l.Lines), len(l.Sources)); about[l.Code] != want {
						t.Errorf("LBL-03/S3 LBL-03/S9 item %d gets %s, which is about %s, want %s", i.ID, l.Code, about[l.Code], want)
					}
					if slices.ContainsFunc(l.Lines, func(n drugref.LabelLine) bool { return strings.ContainsAny(n.Text, "{}") }) {
						t.Errorf("LBL-03/S2 %s is printed without its numbers", l.Code)
					}
				}
				if (why == "") != (len(got) > 0) {
					t.Errorf("LBL-03/S5 item %d gets %v because %q", i.ID, got, why)
				}
				if exact += len(got); strings.Join(got, " ") != wanted[fmt.Sprint(i.ID)] {
					t.Errorf("LBL-03/S9 item %d gets %v, want %s", i.ID, got, wanted[fmt.Sprint(i.ID)])
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	if exact == 0 {
		t.Error("LBL-03/S9 nothing was compared")
	}
	t.Logf("%d formulas, %d of them with a label", len(ids), len(wanted))
}
