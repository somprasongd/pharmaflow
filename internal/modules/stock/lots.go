package stock

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

const emptyOnPage = 50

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

// LotsByID gives these lots of this shop as they are now, by their numbers. No cost.
func LotsByID(ctx context.Context, r db.Reader, ids []int64) (map[int64]Lot, error) {
	rows, err := stockdb.New(r).LotsByID(ctx, stockdb.LotsByIDParams{Shop: r.Actor().Shop, Lots: ids})
	lots := map[int64]Lot{}
	for _, row := range rows {
		lots[row.ID] = Lot{row.ID, row.LotNo, known(row.Made), known(row.Expires), row.IsCorrected}
	}
	return lots, err
}

// emptyLots reads one page of the lots of a product with nothing left.
func (s *Service) emptyLots(ctx context.Context, who db.Actor, product int64, before *int64) (out stockapi.EmptyLotPage, err error) {
	var rows []stockdb.ListEmptyLotsRow
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) (err error) {
		rows, err = stockdb.New(r).ListEmptyLots(ctx, stockdb.ListEmptyLotsParams{Shop: who.Shop, Product: product, Before: before, Most: emptyOnPage + 1})
		return err
	})
	if len(rows) > emptyOnPage {
		rows = rows[:emptyOnPage]
		out.Next = &rows[emptyOnPage-1].ID
	}
	out.Lots = []stockapi.ProductLot{}
	for _, l := range rows {
		out.Lots = append(out.Lots, stockapi.ProductLot{Id: l.ID, LotNo: l.LotNo, MadeOn: known(l.Made), ExpiresOn: known(l.Expires), IsExpired: l.IsExpired, ReceivedAt: l.CreatedAt.Time})
	}
	return out, err
}

// AddedAfter gives those of these lots that this shop got after a time.
func AddedAfter(ctx context.Context, r db.Reader, lots []int64, at time.Time) ([]int64, error) {
	return stockdb.New(r).LotsAddedAfter(ctx, stockdb.LotsAddedAfterParams{Shop: r.Actor().Shop, Lots: lots, At: pgtype.Timestamptz{Time: at, Valid: true}})
}

// Incomplete gives the numbers of the lines of one kind of document, such as purchase.goods_receipt_line, whose lot has no
// number or no last day now.
func Incomplete(ctx context.Context, r db.Reader, kind string) ([]int64, error) {
	return stockdb.New(r).IncompleteLines(ctx, stockdb.IncompleteLinesParams{Shop: r.Actor().Shop, Kind: kind})
}

// LotForDevice is a lot as a device keeps it to sell without the server: no cost. Nil: not known.
type LotForDevice struct {
	ID, Product                      int64
	LotNo, Expires                   *string // the number as it is on the box
	Sellable, Quarantined, ToDestroy int32
}

// LotsForDevice gives every lot of these products in this shop with something left, also what has expired or is kept apart,
// in the order in which Take takes them.
func LotsForDevice(ctx context.Context, r db.Reader, products []int64) ([]LotForDevice, error) {
	rows, err := stockdb.New(r).ListLotsForDevice(ctx, stockdb.ListLotsForDeviceParams{Shop: r.Actor().Shop, Products: products})
	all := make([]LotForDevice, len(rows))
	for i, l := range rows {
		all[i] = LotForDevice{l.ID, l.ProductID, l.LotNo, known(l.Expires), l.Sellable, l.Quarantined, l.ToDestroy}
	}
	return all, err
}
