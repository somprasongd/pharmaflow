package stock

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Lot is what a document shows about a lot that it brought in. Nil: not known.
type Lot struct {
	ID                   int64
	LotNo, Made, Expires *string
	IsCorrected          bool // since it came in
}

// LotsOf gives the lot of each of these lines of documents as it is now, by Receipt.Ref. The numbers and dates of a lot are
// only right here: a document keeps what was typed when it was confirmed.
func LotsOf(ctx context.Context, r db.Reader, refs []string) (map[string]Lot, error) {
	rows, err := stockdb.New(r).LotsOfLines(ctx, stockdb.LotsOfLinesParams{Shop: r.Actor().Shop, Refs: refs})
	lots := map[string]Lot{}
	for _, row := range rows {
		lots[row.Ref] = Lot{row.ID, row.LotNo, known(row.Made), known(row.Expires), row.Version > 0}
	}
	return lots, err
}

// Incomplete gives the numbers of the lines of one kind of document, such as purchase.goods_receipt_line, whose lot has no
// number or no last day now.
func Incomplete(ctx context.Context, r db.Reader, kind string) ([]int64, error) {
	return stockdb.New(r).IncompleteLines(ctx, stockdb.IncompleteLinesParams{Shop: r.Actor().Shop, Kind: kind})
}
