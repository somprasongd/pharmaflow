package catalog

import (
	"cmp"
	"context"
	"slices"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// FromTill is a product of CountFromTill.
type TillWaits struct {
	ID          int64
	Name, Unit  string
	Satang      *int64 // what one of Unit costs now without anything off. Nil: no price was set
	IsElsewhere bool   // another shop added it, and nobody here hears who, when and with what
	Device      string
	By          *string    // as the till says. Nil: not known
	At          *time.Time // as By
	Badge       string     // in Thai: why it comes before others
}

// MostCompared is how many of them are compared with the names of drugs: those that wait longest.
const MostCompared = 200

// ListFromTill gives the first of them: those named like a drug, those with an everyday word that is also in the name of one,
// and then what waits longest. n is how many there are. isCompared: the names could be compared. Without that the longest is first.
func ListFromTill(ctx context.Context, r db.Reader, most int) (all []TillWaits, n int64, isCompared bool, err error) {
	q, shop := catalogdb.New(r), r.Actor().Shop
	if n, err = CountFromTill(ctx, r); err != nil || n == 0 {
		return nil, n, true, err
	}
	rows, err := q.ListFromTill(ctx, catalogdb.ListFromTillParams{Shop: shop, Most: MostCompared})
	if err != nil {
		return nil, 0, false, err
	}
	names := make([][]*string, len(rows))
	for i, row := range rows {
		if !row.IsDrug {
			names[i] = []*string{&row.TradeName, row.NameTh, row.GenericName}
		}
	}
	like, err := compareNames(ctx, r, drugref.New(), "900ms", names) // report gives a source 1.5 seconds, and what is left has to be read in them too
	if err != nil {
		return nil, 0, false, err
	}
	type placed struct {
		catalogdb.ListFromTillRow
		place int
		badge string
	}
	first := make([]placed, len(rows))
	for i, row := range rows {
		first[i] = placed{row, 2, ""}
		if like != nil && len(like[i]) > 0 {
			first[i].place, first[i].badge = badgeOf(like[i][0])
		}
	}
	slices.SortStableFunc(first, func(a, b placed) int { return cmp.Compare(a.place, b.place) })
	first = first[:min(len(first), most)]
	var units, staff []int64
	for _, row := range first {
		units = append(units, row.UnitID)
		if row.IsHere && row.SaidBy != nil {
			staff = append(staff, *row.SaidBy)
		}
	}
	people, err := org.NamesHere(ctx, r, staff)
	if err != nil {
		return nil, 0, false, err
	}
	devices, err := org.DeviceNames(ctx, r)
	if err != nil {
		return nil, 0, false, err
	}
	now, err := q.Clock(ctx)
	if err != nil {
		return nil, 0, false, err
	}
	from, err := q.PricesFrom(ctx, catalogdb.PricesFromParams{Shop: shop, Units: units, At: now})
	if err != nil {
		return nil, 0, false, err
	}
	holds := prices(from).at(now.Time)
	for _, row := range first {
		one := TillWaits{ID: row.ID, Name: row.TradeName, Unit: row.Unit, IsElsewhere: !row.IsHere, Badge: row.badge}
		if at := slices.IndexFunc(holds, func(p catalogdb.PricesFromRow) bool { return p.ProductUnitID == row.UnitID && isRetail(p) }); at >= 0 {
			one.Satang = holds[at].PriceSatang
		}
		if row.IsHere {
			one.Device, one.At = devices[row.FromDevice], timeOf(row.SaidAt)
			if row.SaidBy != nil && people[*row.SaidBy] != "" {
				one.By = new(people[*row.SaidBy])
			}
		}
		all = append(all, one)
	}
	return all, n, like != nil, nil
}

// badgeOf says what a product is named like in the words of its page, and how far to the front it goes.
func badgeOf(like catalogapi.LikeDrug) (place int, badge string) {
	switch {
	case !like.IsEveryday:
		return 0, "ชื่อคล้ายยา " + like.Name
	case like.IsTradeName:
		return 1, "มีคำที่ตรงกับชื่อการค้าของยา " + like.Name
	case like.ProductId != nil && like.Ingredient != nil: // the word is what is in it, and not what it is called
		return 1, "มีคำที่ตรงกับชื่อตัวยา " + *like.Ingredient
	}
	return 1, "มีคำที่ตรงกับชื่อตัวยา " + like.Name
}

// isRetail: it is what one costs without anything off.
func isRetail(p catalogdb.PricesFromRow) bool {
	return p.PriceType == string(catalogapi.PriceRetail) && p.MinQty == 1
}
