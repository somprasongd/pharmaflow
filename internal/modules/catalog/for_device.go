package catalog

import (
	"cmp"
	"context"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// ForDevice is a product as a device keeps it to sell without the server. Nil: not known. No cost, and nobody's name.
type ForDevice struct {
	ID                                    int64
	TradeName                             string
	NameTh, Generic, Strength, DosageForm *string
	BottleMl                              *int32   // how much is in one bottle
	InIt                                  []string // what is in it, by which a search finds it too
	Kind, LegalClass                      *string
	NeedsPharmacist, NamedLikeDrug        bool
	HasIngredient                         *bool
	CannotSell                            []string  // the reasons of catalog.cannot_sell
	TillID                                *[16]byte // the number that this device made for it. Nil: this device did not add it
	IsSold                                bool      // this shop sells it and has not suspended it. Only then its units have prices
	Picture                               *int64    // the one that everybody sees. Nil: none, or its name or strength changed since somebody looked at it
	IsQuick                               bool      // one of the quick buttons of this shop
	Units                                 []UnitForDevice
	Replaces                              []Replaced // what was merged into it
}

type UnitForDevice struct {
	ID        int64
	Name      string
	Factor    int32
	RetiredAt *time.Time
	Barcodes  []BarcodeForDevice
	Prices    []PriceForDevice // for each type and quantity what holds now, and all that begins later, by when they begin
}

type BarcodeForDevice struct {
	Barcode     string
	IsConfirmed bool // it can be sold with: somebody confirmed it, or a till of this shop added it with the product
}

type PriceForDevice struct {
	Type                 string
	MinQty               int32
	Satang               *int64 // nil: from StartsAt on there is no such price
	IsTotal, IsCancelled bool
	StartsAt             time.Time
}

// AllForDevice gives every product of the group, also those that this shop does not sell, but none that was merged into another. It asks the database as often
// for one as for thousands. now is the clock of the database.
func AllForDevice(ctx context.Context, r db.Reader, now time.Time) ([]ForDevice, error) {
	q, shop := catalogdb.New(r), r.Actor().Shop
	rows, err := q.ListForDevice(ctx, catalogdb.ListForDeviceParams{Shop: shop, Device: r.Actor().Device})
	if err != nil {
		return nil, err
	}
	units, err := q.ListUnitsForDevice(ctx)
	if err != nil {
		return nil, err
	}
	barcodes, err := q.ListBarcodesForDevice(ctx, shop)
	if err != nil {
		return nil, err
	}
	merged, err := q.ListMergedForDevice(ctx, catalogdb.ListMergedForDeviceParams{Shop: shop, Device: r.Actor().Device})
	if err != nil {
		return nil, err
	}
	isSold, priced := map[int64]bool{}, []int64{}
	for _, p := range rows {
		isSold[p.ID] = p.IsSold
	}
	for _, u := range units {
		if isSold[u.ProductID] {
			priced = append(priced, u.ID)
		}
	}
	prices, err := q.PricesFrom(ctx, catalogdb.PricesFromParams{Shop: shop, Units: priced, At: pgtype.Timestamptz{Time: now, Valid: true}})
	if err != nil {
		return nil, err
	}

	barcodesOf, pricesOf, unitsOf := map[int64][]BarcodeForDevice{}, map[int64][]PriceForDevice{}, map[int64][]UnitForDevice{}
	replaces, unitNow := map[int64][]Replaced{}, map[int64]int64{} // for each base unit of what was merged, as catalog.barcode_now
	for _, m := range merged {
		one := Replaced{Product: m.ProductID, Unit: m.IntoUnitID, Factor: m.Factor}
		if m.TillID.Valid {
			one.TillID = &m.TillID.Bytes
		}
		replaces[m.IntoID], unitNow[m.BaseUnit] = append(replaces[m.IntoID], one), m.IntoUnitID
	}
	for _, b := range barcodes {
		unit := cmp.Or(unitNow[b.ProductUnitID], b.ProductUnitID)
		barcodesOf[unit] = append(barcodesOf[unit], BarcodeForDevice{b.Barcode, b.IsConfirmed})
	}
	for _, p := range prices {
		pricesOf[p.ProductUnitID] = append(pricesOf[p.ProductUnitID], PriceForDevice{p.PriceType, p.MinQty, p.PriceSatang, p.IsTotal, p.IsCancelled, p.StartsAt.Time})
	}
	for _, u := range units {
		one := UnitForDevice{ID: u.ID, Name: u.Name, Factor: u.Factor, Barcodes: barcodesOf[u.ID], Prices: pricesOf[u.ID]}
		if u.RetiredAt.Valid {
			one.RetiredAt = &u.RetiredAt.Time
		}
		unitsOf[u.ProductID] = append(unitsOf[u.ProductID], one)
	}
	all := make([]ForDevice, len(rows))
	for i, p := range rows {
		all[i] = ForDevice{ID: p.ID, TradeName: p.TradeName, NameTh: p.NameTh, Generic: p.GenericName, Strength: p.StrengthText, DosageForm: p.DosageForm, BottleMl: p.BottleMl, InIt: p.InIt, Kind: p.Kind, LegalClass: p.LegalClass,
			NeedsPharmacist: p.NeedsPharmacist, NamedLikeDrug: p.NamedLikeDrug, HasIngredient: p.HasIngredient, CannotSell: p.CannotSell, IsSold: p.IsSold, IsQuick: p.IsQuick, Units: unitsOf[p.ID], Replaces: replaces[p.ID]}
		if p.TillID.Valid {
			all[i].TillID = &p.TillID.Bytes
		}
		if !p.PictureToCheck { // one of another strength would lead to the wrong box
			all[i].Picture = p.PictureFileID
		}
	}
	return all, nil
}
