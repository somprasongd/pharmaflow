package sale

import (
	"context"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// asMain is b as the stock, the law and the costs see it: a line of a product that was merged into another one is so many of the unit of that one that is as
// much. What it was called and cost is only in b itself. units: of the products of b, and what comes back has those of the main ones too. Locks: the main
// ones, after all that b names, as catalog.product_merge takes them.
func asMain(ctx context.Context, tx *db.Tx, b Bill, units []catalog.Unit) (Bill, []catalog.Unit, error) {
	into, mains := map[int64]catalog.Main{}, []int64{}
	for _, u := range units {
		if u.Main != nil {
			into[u.Product], mains = *u.Main, append(mains, u.Main.Product)
		}
	}
	if len(mains) == 0 {
		return b, units, nil
	}
	more, err := catalog.KeepUnits(ctx, tx, mains)
	b.Lines = slices.Clone(b.Lines)
	for i, l := range b.Lines {
		main, isMerged := into[l.Product]
		if !isMerged {
			continue
		}
		its := &b.Lines[i]
		its.Product, its.Unit, its.Qty, its.Factor = main.Product, main.Unit, 0, main.Factor // 0: QtyWrong
		if base := inBase(l.Qty, l.Factor); base != nil {
			its.Qty = *base
		}
		if !isUnitOf(units, l) { // UnitOther
			its.Unit = 0
		}
	}
	return b, append(slices.Clone(units), more...), err
}

// ofMain is why nobody may sell a product that was merged: what it is, is what the main one is, and the shop still sold it by its own number.
func ofMain(its, main catalog.ToPrice) (whys []string) {
	isOfProduct := func(why string) bool { return !ofShopOnly(why) }
	return append(slices.DeleteFunc(slices.Clone(its.CannotSell), isOfProduct), slices.DeleteFunc(slices.Clone(main.CannotSell), ofShopOnly)...)
}

func (h handlers) ListMergedProducts(ctx context.Context, r saleapi.ListMergedProductsRequestObject) (saleapi.ListMergedProductsResponseObject, error) {
	all, err := h.s.mergedInto(ctx, org.CallerOf(ctx).Actor, r.Id)
	return saleapi.ListMergedProducts200JSONResponse{Products: all}, err
}

// mergedInto is what the page of a main product says about those that count as it, with what a split would not take back.
func (s *Service) mergedInto(ctx context.Context, who db.Actor, main int64) (all []saleapi.MergedProduct, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		all = []saleapi.MergedProduct{}
		merged, err := catalog.MergedInto(ctx, r, []int64{main})
		if err != nil || len(merged) == 0 {
			return err
		}
		since, staff := make([]pgtype.Timestamptz, len(merged)), make([]int64, len(merged))
		for i, m := range merged {
			since[i], staff[i] = pgtype.Timestamptz{Time: m.At, Valid: true}, m.By
		}
		people, err := org.NamesHere(ctx, r, staff)
		if err != nil {
			return err
		}
		bills, err := saledb.New(r).CountBillsWith(ctx, saledb.CountBillsWithParams{Shop: who.Shop, Product: main, Since: since})
		if err != nil {
			return err
		}
		for i, m := range merged {
			one := saleapi.MergedProduct{MergeId: m.ID, ProductId: m.Product, TradeName: m.Name, StrengthText: m.Strength, Unit: m.Unit, Factor: m.Factor, MergedAt: m.At, NeedsClassifier: m.NeedsClassifier, NeedsPharmacist: m.Waits, IsNoDrug: m.IsNoDrug, BillsWithMainSinceMerge: bills[i]}
			if name := people[m.By]; name != "" {
				one.MergedBy = &name
			}
			all = append(all, one)
		}
		return nil
	})
	return all, err
}
