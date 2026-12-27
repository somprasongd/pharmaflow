package catalog

import (
	"cmp"
	"context"
	"reflect"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	mostSteps     = 5
	MostSatang    = 100_000_000 // a million baht: a barcode that was scanned into the wrong field is more
	pricesOnAPage = 100
)

var errNoPrice = problem.New(problem.NotFound, "price_not_found", "ไม่พบราคาที่ตั้งไว้ล่วงหน้าของเวลานี้")

func (h handlers) ListProductPrices(ctx context.Context, r catalogapi.ListProductPricesRequestObject) (catalogapi.ListProductPricesResponseObject, error) {
	all, err := h.s.productPrices(ctx, org.CallerOf(ctx).Actor, r.Id)
	return catalogapi.ListProductPrices200JSONResponse(all), err
}

func (h handlers) ListPriceChanges(ctx context.Context, r catalogapi.ListPriceChangesRequestObject) (catalogapi.ListPriceChangesResponseObject, error) {
	page, err := h.s.priceChanges(ctx, org.CallerOf(ctx).Actor, r.Id, r.Params.Before)
	return catalogapi.ListPriceChanges200JSONResponse(page), err
}

func (h handlers) SetProductPrice(ctx context.Context, r catalogapi.SetProductPriceRequestObject) (catalogapi.SetProductPriceResponseObject, error) {
	return catalogapi.SetProductPrice204Response{}, h.s.savePrice(ctx, org.CallerOf(ctx).Actor, r.Id, r.Unit, wantedPrice{version: r.Body.Version, seen: &seenUnit{r.Body.Unit, r.Body.BaseUnit, r.Body.ReadAt}, kind: r.Body.PriceType, minQty: r.Body.MinQty,
		satang: r.Body.PriceSatang, isTotal: r.Body.IsTotal, startsAt: r.Body.StartsAt})
}

func (h handlers) CancelProductPrice(ctx context.Context, r catalogapi.CancelProductPriceRequestObject) (catalogapi.CancelProductPriceResponseObject, error) {
	return catalogapi.CancelProductPrice204Response{}, h.s.savePrice(ctx, org.CallerOf(ctx).Actor, r.Id, r.Unit, wantedPrice{version: r.Body.Version, seen: &seenUnit{r.Body.Unit, r.Body.BaseUnit, r.Body.ReadAt}, kind: r.Body.PriceType, minQty: r.Body.MinQty,
		startsAt: &r.Body.StartsAt, cancel: true})
}

// prices are rows of catalog.product_price in the order of catalogdb.PricesFrom: by unit, type and quantity, and then by
// when they begin.
type prices []catalogdb.PricesFromRow

func samePrice(a, b catalogdb.PricesFromRow) bool {
	return a.ProductUnitID == b.ProductUnitID && a.PriceType == b.PriceType && a.MinQty == b.MinQty
}

// at is what holds at a time.
func (all prices) at(t time.Time) (now prices) {
	for _, p := range all {
		if p.IsCancelled || p.StartsAt.Time.After(t) {
			continue
		}
		if last := len(now) - 1; last >= 0 && samePrice(now[last], p) {
			now[last] = p
		} else {
			now = append(now, p)
		}
	}
	return slices.DeleteFunc(now, func(p catalogdb.PricesFromRow) bool { return p.PriceSatang == nil })
}

// beganSince: after then one of them began, also one that ends a price.
func (all prices) beganSince(then, now time.Time) bool {
	return slices.ContainsFunc(all, func(p catalogdb.PricesFromRow) bool {
		return !p.IsCancelled && p.StartsAt.Time.After(then) && !p.StartsAt.Time.After(now)
	})
}

// with is what there will be when p, of the same unit, is added.
func (all prices) with(p catalogdb.PricesFromRow) prices {
	next := slices.DeleteFunc(slices.Clone(all), func(o catalogdb.PricesFromRow) bool { return samePrice(o, p) && o.StartsAt.Time.Equal(p.StartsAt.Time) })
	next = append(next, p)
	slices.SortFunc(next, func(a, b catalogdb.PricesFromRow) int {
		return cmp.Or(cmp.Compare(a.PriceType, b.PriceType), cmp.Compare(a.MinQty, b.MinQty), a.StartsAt.Time.Compare(b.StartsAt.Time))
	})
	return next
}

// tooManySteps: at some time from t on there would be more prices by quantity than a unit may have.
func (all prices) tooManySteps(t time.Time) bool {
	return slices.ContainsFunc(all, func(p catalogdb.PricesFromRow) bool {
		steps := 0
		for _, one := range all.at(slices.MaxFunc([]time.Time{t, p.StartsAt.Time}, time.Time.Compare)) {
			if one.MinQty > 1 {
				steps++
			}
		}
		return steps > mostSteps
	})
}

// wantedPrice is one change of the prices of a unit. version is the one that the person saw. No startsAt: now. No satang:
// there is no such price from then on. cancel: what was to begin at startsAt does not. seen: always there for what a page
// sends.
type wantedPrice struct {
	version  int64
	seen     *seenUnit
	kind     catalogapi.PriceType
	minQty   int32
	satang   *int64
	isTotal  bool
	startsAt *time.Time
	cancel   bool
}

// seenUnit is what the person saw the unit and the base unit called. A unit keeps its number and its version when it gets
// another name, so without this a page from before would set the price of a strip for what is a box now.
// at is when they saw it: what was set for later begins without another version too.
type seenUnit struct {
	name, base string
	at         time.Time
}

func (seen seenUnit) is(unit int64, inUse []catalogdb.ListUnitsRow) bool {
	return !slices.ContainsFunc(inUse, func(u catalogdb.ListUnitsRow) bool {
		return u.ID == unit && u.Name != seen.name || u.IsBase && u.Name != seen.base
	})
}

func (w wantedPrice) wrong() (all []problem.Field) {
	if w.kind != catalogapi.PriceRetail && w.kind != catalogapi.PriceMember {
		all = append(all, problem.Field{Name: "priceType", Message: "เลือกราคาปลีกหรือราคาสมาชิก"})
	}
	if w.minQty < 1 || w.minQty > mostInUnit {
		all = append(all, problem.Field{Name: "minQty", Message: "ใส่จำนวนเต็มตั้งแต่ 1 ถึง 100000"})
	} else if w.kind == catalogapi.PriceMember && w.minQty > 1 {
		all = append(all, problem.Field{Name: "minQty", Message: "ราคาสมาชิกไม่มีขั้นตามจำนวน ใส่ 1"})
	}
	if w.satang != nil && (*w.satang < 1 || *w.satang > MostSatang) {
		all = append(all, problem.Field{Name: "priceSatang", Message: "ใส่ราคามากกว่า 0 ไม่เกิน 1,000,000 บาท ถ้าไม่มีราคาให้เลิกใช้ราคานี้แทน"})
	}
	if w.isTotal && (w.minQty == 1 || w.satang == nil) {
		all = append(all, problem.Field{Name: "isTotal", Message: "ราคารวมใช้ได้เฉพาะราคาตั้งแต่ 2 หน่วยขึ้นไป"})
	}
	return all
}

// savePrice adds one row to the prices of a unit in this shop. Nothing is added when it is so already, as when somebody
// sends again what was saved.
func (s *Service) savePrice(ctx context.Context, who db.Actor, product, unit int64, in wantedPrice) error {
	if wrong := in.wrong(); len(wrong) > 0 {
		return problem.Wrong(wrong...)
	}
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.EditPrices); err != nil {
			return err
		}
		q := catalogdb.New(tx)
		if err := q.LockProduct(ctx, product); err != nil { // so nobody gives the unit another factor meanwhile
			return err
		}
		inUse, err := unitsOf(ctx, q, product)
		if err != nil {
			return err
		} else if !slices.ContainsFunc(inUse, func(u catalogdb.ListUnitsRow) bool { return u.ID == unit }) {
			return errNoUnit
		} else if in.seen != nil && !in.seen.is(unit, inUse) {
			return errChanged
		}
		now, err := q.Clock(ctx)
		if err != nil {
			return err
		}
		rows, err := q.PricesFrom(ctx, catalogdb.PricesFromParams{Shop: who.Shop, Units: []int64{unit}, At: now})
		if err != nil {
			return err
		}
		all := prices(rows)
		next := catalogdb.PricesFromRow{ProductUnitID: unit, PriceType: string(in.kind), MinQty: in.minQty, PriceSatang: in.satang, IsTotal: in.isTotal, IsCancelled: in.cancel, StartsAt: now}
		is := all.at(now.Time) // what it is compared with
		if in.startsAt != nil {
			next.StartsAt = pgtype.Timestamptz{Time: in.startsAt.Truncate(time.Microsecond), Valid: true} // as the database keeps it
			is = slices.DeleteFunc(slices.Clone(all), func(p catalogdb.PricesFromRow) bool { return !p.StartsAt.Time.Equal(next.StartsAt.Time) })
		}
		var there *catalogdb.PricesFromRow
		if i := slices.IndexFunc(is, func(p catalogdb.PricesFromRow) bool { return samePrice(p, next) }); i >= 0 {
			there = &is[i]
		}
		switch {
		case there != nil && there.IsCancelled == in.cancel && there.IsTotal == in.isTotal && reflect.DeepEqual(there.PriceSatang, in.satang),
			there == nil && in.startsAt == nil && in.satang == nil:
			return nil
		}
		last, err := q.LastPrices(ctx, catalogdb.LastPricesParams{Shop: who.Shop, Units: []int64{unit}})
		if err != nil {
			return err
		}
		switch t := next.StartsAt.Time; {
		case versionOf(last, unit) != in.version, in.seen != nil && all.beganSince(in.seen.at, now.Time):
			return errChanged
		case in.startsAt != nil && (!t.After(now.Time) || t.After(now.Time.AddDate(1, 0, 0))):
			return problem.Wrong(problem.Field{Name: "startsAt", Message: "ใส่เวลาหลังจากตอนนี้ ไม่เกิน 1 ปี"})
		case in.cancel && (there == nil || there.IsCancelled):
			return errNoPrice
		case all.with(next).tooManySteps(now.Time):
			return problem.Wrong(problem.Field{Name: "minQty", Message: "หน่วยหนึ่งมีราคาตามจำนวนพร้อมกันได้ไม่เกิน 5 ขั้น รวมที่ตั้งไว้ล่วงหน้า"})
		}
		action := priceSet
		if in.cancel {
			action = priceCancelled
		} else if in.satang == nil {
			action = priceStopped
		}
		if err := audit.Do(ctx, tx, action, ""); err != nil {
			return err
		}
		return q.AddPrice(ctx, catalogdb.AddPriceParams{Unit: unit, PriceType: next.PriceType, MinQty: next.MinQty, PriceSatang: next.PriceSatang, IsTotal: next.IsTotal, IsCancelled: next.IsCancelled,
			StartsAt: next.StartsAt, By: who.Staff})
	})
}

// unitsOf are the units in use of a product that the group has.
func unitsOf(ctx context.Context, q *catalogdb.Queries, product int64) ([]catalogdb.ListUnitsRow, error) {
	all, err := q.ListUnits(ctx, product)
	if err == nil && len(all) == 0 { // each has a base unit
		return nil, errNoProduct
	}
	return all, err
}

func versionOf(all []catalogdb.LastPricesRow, unit int64) int64 {
	for _, one := range all {
		if one.ProductUnitID == unit {
			return one.ID
		}
	}
	return 0
}

// soldLine is so many of one unit.
type soldLine struct {
	unit     int64
	quantity int32
}

// linePrice is what a line costs before any discount. satang for each per of the unit is what the shop set, and from says
// whether that is a price for all (retail), for whoever buys more (quantity) or for a member.
type linePrice struct {
	total, satang int64
	per           int32
	from          string
}

const (
	fromRetail   = "retail"
	fromQuantity = "quantity"
	fromMember   = "member"
)

// pricesOf says what each line costs in the shop of the transaction at a time: the least of what the buyer may have
// (docs/design/02-flows-rules.md section 2). It is the only place on the server with this rule. The terminal has
// it in packages/rules, and test/cases/line-price.json holds for both. nil: the price is not known, which is not 0. Prices begin by the clock of the database, so for now ask catalogdb.Clock. Whether a
// drug may have a price by quantity is what the shop says now, not at that time. No topic lets members pay less for a drug,
// so they do not.
func (s *Service) pricesOf(ctx context.Context, r db.Reader, at time.Time, isMember bool, lines []soldLine) ([]*linePrice, error) {
	q, when, ids := catalogdb.New(r), pgtype.Timestamptz{Time: at, Valid: true}, make([]int64, len(lines))
	for i, l := range lines {
		ids[i] = l.unit
	}
	inUse, err := q.PricedUnits(ctx, catalogdb.PricedUnitsParams{Units: ids, At: when})
	if err != nil {
		return nil, err
	}
	rows, err := q.PricesFrom(ctx, catalogdb.PricesFromParams{Shop: r.Actor().Shop, Units: ids, At: when})
	if err != nil {
		return nil, err
	}
	bulk, err := org.IsOpen(ctx, r, org.DrugBulkPrice)
	if err != nil {
		return nil, err
	}
	now, out := prices(rows).at(at), make([]*linePrice, len(lines))
	for i, l := range lines {
		of := slices.IndexFunc(inUse, func(u catalogdb.PricedUnitsRow) bool { return u.ID == l.unit })
		if of < 0 {
			continue
		}
		usesMember, usesQuantity := usedPrices(inUse[of], bulk)
		out[i] = now.cheapest(l, isMember && usesMember, usesQuantity)
	}
	return out, nil
}

// usedPrices says which prices besides the retail one a unit is sold for. bulk: the shop opened org.DrugBulkPrice.
func usedPrices(u catalogdb.PricedUnitsRow, bulk bool) (member, quantity bool) {
	return !u.AsDrug, !u.AsDrug || bulk
}

// cheapest is nil when the unit has no price that this buyer may have.
func (all prices) cheapest(l soldLine, asMember, byQuantity bool) (best *linePrice) {
	for _, from := range []string{fromRetail, fromMember, fromQuantity} { // of two that are the same the first
		for _, p := range all {
			is := p.PriceType
			if is == fromRetail && p.MinQty > 1 {
				is = fromQuantity
			}
			if is != from || p.ProductUnitID != l.unit || l.quantity < p.MinQty || is == fromMember && !asMember || is == fromQuantity && !byQuantity {
				continue
			}
			one := linePrice{satang: *p.PriceSatang, per: 1, from: from}
			if p.IsTotal {
				one.per = p.MinQty
			}
			if best != nil && one.satang*int64(best.per) >= best.satang*int64(one.per) {
				continue
			}
			// Rounded once, for the whole line. So 3 for 100 baht are 100 baht, and 4 are 133.33.
			one.total = (2*one.satang*int64(l.quantity) + int64(one.per)) / (2 * int64(one.per))
			best = &one
		}
	}
	return best
}

// Retail is what the shop asks everybody for one of a unit.
type Retail struct {
	ID     int64 // of the row that says so: another price is another row
	Unit   Unit
	Satang int64
}

// NextRetail is the next change of it that somebody set for later. No Satang: it has no price from then on.
type NextRetail struct {
	Unit     int64
	Satang   *int64
	StartsAt time.Time
}

// RetailOf gives what the shop of the transaction asks now for those of these units that are in use, the smallest unit
// first, when that was, and what comes next. One without a price is not there.
func RetailOf(ctx context.Context, r db.Reader, units []Unit) (all []Retail, next []NextRetail, at time.Time, err error) {
	ids, q := make([]int64, len(units)), catalogdb.New(r)
	for i, u := range units {
		ids[i] = u.ID
	}
	now, err := q.Clock(ctx)
	if err != nil {
		return nil, nil, at, err
	}
	rows, err := q.PricesFrom(ctx, catalogdb.PricesFromParams{Shop: r.Actor().Shop, Units: ids, At: now})
	if err != nil {
		return nil, nil, at, err
	}
	rows = slices.DeleteFunc(rows, func(p catalogdb.PricesFromRow) bool {
		return p.PriceType != string(catalogapi.PriceRetail) || p.MinQty != 1
	})
	for _, p := range rows { // in the order in which they begin
		if !p.IsCancelled && p.StartsAt.Time.After(now.Time) && !slices.ContainsFunc(next, func(n NextRetail) bool { return n.Unit == p.ProductUnitID }) {
			next = append(next, NextRetail{p.ProductUnitID, p.PriceSatang, p.StartsAt.Time})
		}
	}
	for _, p := range prices(rows).at(now.Time) {
		if u := units[slices.Index(ids, p.ProductUnitID)]; !u.IsRetired {
			all = append(all, Retail{p.ID, u, *p.PriceSatang})
		}
	}
	slices.SortFunc(all, func(a, b Retail) int {
		return cmp.Or(cmp.Compare(a.Unit.Factor, b.Unit.Factor), cmp.Compare(a.Unit.ID, b.Unit.ID))
	})
	return all, next, now.Time, nil
}

// RetailBefore gives what the shop asked for one of a unit right before the price that SetRetail added in the transaction
// that began at added. Nil: it had no price. Not isSet: that transaction added none.
func RetailBefore(ctx context.Context, r db.Reader, unit int64, added pgtype.Timestamptz) (before *int64, isSet bool, err error) {
	q, shop := catalogdb.New(r), r.Actor().Shop
	t, err := q.RetailAdded(ctx, catalogdb.RetailAddedParams{Shop: shop, Unit: unit, Added: added})
	if db.NoRow(err) {
		return nil, false, nil
	} else if err != nil {
		return nil, false, err
	}
	t.Time = t.Time.Add(-time.Microsecond) // the smallest step of the database
	rows, err := q.PricesFrom(ctx, catalogdb.PricesFromParams{Shop: shop, Units: []int64{unit}, At: t})
	for _, p := range prices(rows).at(t.Time) {
		if p.PriceType == string(catalogapi.PriceRetail) && p.MinQty == 1 {
			before = p.PriceSatang
		}
	}
	return before, true, err
}

// SetRetail sets what the shop asks for one of each of these units from at on. RetailOf gave at after the caller called
// KeepUnits, so savePrice waits, and took a lock that only one of those who call SetRetail for a product has at a time. So
// nobody sets a price between what the caller compared and this. It says with audit.Do what it does.
func SetRetail(ctx context.Context, tx *db.Tx, at time.Time, wanted []Retail) error {
	if err := org.LockRights(ctx, tx, org.PriceOnReceipt); err != nil {
		return err
	}
	for _, w := range wanted {
		if err := catalogdb.New(tx).AddPrice(ctx, catalogdb.AddPriceParams{Unit: w.Unit.ID, PriceType: string(catalogapi.PriceRetail), MinQty: 1, PriceSatang: &w.Satang, StartsAt: pgtype.Timestamptz{Time: at, Valid: true}, By: tx.Actor().Staff}); err != nil {
			return err
		}
	}
	return nil
}

// productPrices is what the page with the prices of a product shows, also a unit without any.
func (s *Service) productPrices(ctx context.Context, who db.Actor, product int64) (out catalogapi.ProductPrices, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q, name := catalogdb.New(r), namesOf(ctx, r)
		inUse, err := unitsOf(ctx, q, product)
		if err != nil {
			return err
		}
		ids := make([]int64, len(inUse))
		for i, u := range inUse {
			ids[i] = u.ID
		}
		now, err := q.Clock(ctx)
		if err != nil {
			return err
		}
		rows, err := q.PricesFrom(ctx, catalogdb.PricesFromParams{Shop: who.Shop, Units: ids, At: now})
		if err != nil {
			return err
		}
		last, err := q.LastPrices(ctx, catalogdb.LastPricesParams{Shop: who.Shop, Units: ids})
		if err != nil {
			return err
		}
		bulk, err := org.IsOpen(ctx, r, org.DrugBulkPrice)
		if err != nil {
			return err
		}
		priced, err := q.PricedUnits(ctx, catalogdb.PricedUnitsParams{Units: ids, At: now})
		if err != nil {
			return err
		}
		// Its units are all of one product, and never none.
		out.UsesMember, out.UsesQuantity = usedPrices(priced[0], bulk)
		later := slices.DeleteFunc(slices.Clone(rows), func(p catalogdb.PricesFromRow) bool { return p.IsCancelled || !p.StartsAt.Time.After(now.Time) })
		shown := func(unit int64, all prices) ([]catalogapi.ProductPrice, error) {
			list := []catalogapi.ProductPrice{}
			for _, p := range all {
				if p.ProductUnitID != unit {
					continue
				}
				by, err := name(p.CreatedBy)
				if err != nil {
					return nil, err
				}
				list = append(list, catalogapi.ProductPrice{Id: p.ID, PriceType: catalogapi.PriceType(p.PriceType), MinQty: p.MinQty, PriceSatang: p.PriceSatang, IsTotal: p.IsTotal, StartsAt: p.StartsAt.Time, SetAt: p.CreatedAt.Time, SetBy: by})
			}
			return list, nil
		}
		out.Units = make([]catalogapi.UnitPrices, len(inUse))
		for i, u := range inUse {
			one := catalogapi.UnitPrices{Id: u.ID, Name: u.Name, Factor: u.Factor, IsBase: u.IsBase, Version: versionOf(last, u.ID), ReadAt: now.Time}
			if one.Now, err = shown(u.ID, prices(rows).at(now.Time)); err != nil {
				return err
			}
			if one.Later, err = shown(u.ID, later); err != nil {
				return err
			}
			out.Units[i] = one
		}
		return nil
	})
	return out, err
}

func (s *Service) priceChanges(ctx context.Context, who db.Actor, product int64, before *int64) (out catalogapi.PriceChangePage, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q, name := catalogdb.New(r), namesOf(ctx, r)
		if _, err := unitsOf(ctx, q, product); err != nil {
			return err
		}
		all, err := q.ListPriceChanges(ctx, catalogdb.ListPriceChangesParams{Shop: who.Shop, Product: product, Before: before, Most: pricesOnAPage + 1})
		if err != nil {
			return err
		}
		if len(all) > pricesOnAPage {
			all = all[:pricesOnAPage]
			out.Next = &all[pricesOnAPage-1].ID
		}
		out.Changes = make([]catalogapi.PriceChange, len(all))
		for i, p := range all {
			by, err := name(p.CreatedBy)
			if err != nil {
				return err
			}
			out.Changes[i] = catalogapi.PriceChange{UnitId: p.ProductUnitID, Unit: p.Unit, Factor: p.Factor, IsRetired: p.IsRetired, IsCancelled: p.IsCancelled,
				Price: catalogapi.ProductPrice{Id: p.ID, PriceType: catalogapi.PriceType(p.PriceType), MinQty: p.MinQty, PriceSatang: p.PriceSatang, IsTotal: p.IsTotal, StartsAt: p.StartsAt.Time, SetAt: p.CreatedAt.Time, SetBy: by}}
		}
		return nil
	})
	return out, err
}

// namesOf gives the names of staff, and asks once for each.
func namesOf(ctx context.Context, r db.Reader) func(int64) (*string, error) {
	names := map[int64]*string{}
	return func(staff int64) (*string, error) {
		if name, known := names[staff]; known {
			return name, nil
		}
		name, err := org.NameOf(ctx, r, staff)
		names[staff] = name
		return name, err
	}
}
