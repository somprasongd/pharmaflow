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

// TillWaits is a product of CountFromTill.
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

// CompareWithin is how long a shop waits for that, so that it does not use up the time of its caller.
const CompareWithin = 900 * time.Millisecond

// toRead is the time that ListFromTill leaves for what else it reads, of what its caller gives it.
const toRead = 500 * time.Millisecond

// Waiting is the first of them, and N is how many there are.
type Waiting struct {
	All        []TillWaits
	N          int64
	IsCompared bool // the names could be compared
	Cut        int  // how many have a name of which only the beginning was
}

// ListFromTill gives those named like a drug, those with an everyday word that is also in the name of one, and then the
// others. In each group what waits longest is first, and what another shop added is last: where it stands says nothing of when.
// Comparing the names may take as long as limit: CompareWithin, and longer in a test that is not about the time.
func ListFromTill(ctx context.Context, r db.Reader, most int, limit time.Duration) (out Waiting, err error) {
	q, shop := catalogdb.New(r), r.Actor().Shop
	if out.N, err = CountFromTill(ctx, r); err != nil || out.N == 0 {
		return Waiting{N: out.N, IsCompared: true}, err
	}
	rows, err := q.ListFromTill(ctx, catalogdb.ListFromTillParams{Shop: shop, Most: MostCompared})
	if err != nil {
		return out, err
	}
	names := make([][]*string, len(rows))
	for i, row := range rows {
		if !row.IsDrug {
			names[i] = []*string{&row.TradeName, row.NameTh, row.GenericName}
		}
	}
	if end, ok := ctx.Deadline(); ok {
		limit = min(limit, time.Until(end)-toRead)
	}
	like, cut, err := compareNames(ctx, r, drugref.New(), limit, names)
	out.IsCompared = like != nil
	for _, is := range cut {
		if is {
			out.Cut++
		}
	}
	if err != nil {
		return out, err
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
		if first[i].place *= 2; !row.IsHere {
			first[i].place++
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
		return out, err
	}
	devices, err := org.DeviceNames(ctx, r)
	if err != nil {
		return out, err
	}
	now, err := q.Clock(ctx)
	if err != nil {
		return out, err
	}
	from, err := q.PricesFrom(ctx, catalogdb.PricesFromParams{Shop: shop, Units: units, At: now})
	if err != nil {
		return out, err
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
		out.All = append(out.All, one)
	}
	return out, nil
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
