package stock

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

const chosenOnPage = 50

// Chosen is that somebody chose a lot for what was sold before it came in, although the program had something against that lot. Nil: not known.
type Chosen struct {
	ID, Staff, Product  int64
	At, SoldAt          time.Time
	StaffName           *string
	TradeName, BaseUnit string
	Strength, OnBox     *string // OnBox is the last day on the box, as the seller typed it
	LotNo, ReceivedOn   *string
	RecordedOn          string
	Qty, Undone         int32    // Undone is of Qty: what was taken out of the lot again
	Unfit               []string // as LotUnfit in openapi.yaml
}

// ChosenBetween gives the ones of these days, in the order of ListChosenLots, and how many there are in all, or only those of one person. The days are of when they chose, not of the sale.
func ChosenBetween(ctx context.Context, r db.Reader, since, until time.Time, by *int64) (all []Chosen, total int64, err error) {
	rows, err := stockdb.New(r).ListChosenLots(ctx, stockdb.ListChosenLotsParams{Shop: r.Actor().Shop, By: by, Since: pgtype.Timestamptz{Time: since, Valid: true}, Until: pgtype.Timestamptz{Time: until, Valid: true}, Most: chosenOnPage})
	if err != nil || len(rows) == 0 {
		return nil, 0, err
	}
	products, people := []int64{}, []int64{}
	for _, row := range rows {
		products, people = append(products, row.ProductID), append(people, row.CreatedBy)
	}
	shelf, err := catalog.OnShelf(ctx, r, products)
	if err != nil {
		return nil, 0, err
	}
	names, err := org.NamesHere(ctx, r, people)
	for _, row := range rows {
		product, ok := shelf[row.ProductID]
		if !ok { // one that is left out would look as if nobody had chosen it
			return nil, 0, fmt.Errorf("stock: nobody knows product %d of the chosen lot %d", row.ProductID, row.ID)
		}
		all = append(all, Chosen{ID: row.ID, Staff: row.CreatedBy, Product: row.ProductID, At: row.CreatedAt.Time, SoldAt: row.SoldAt.Time, StaffName: known(names[row.CreatedBy]), TradeName: product.TradeName, BaseUnit: product.BaseUnit, Strength: product.Strength,
			OnBox: known(row.OnBox), LotNo: known(row.LotNo), ReceivedOn: known(row.ReceivedOn), RecordedOn: row.RecordedOn, Qty: row.Qty, Undone: row.Undone, Unfit: row.Unfit})
	}
	return all, rows[0].Total, err
}
