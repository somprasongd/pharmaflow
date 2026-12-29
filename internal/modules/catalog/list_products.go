package catalog

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	productsOnPage = 50
	mostWords      = 10 // each is looked up by itself
)

// products reads one page of the list of this shop. Everybody who unlocked the device may see it, so it gives nothing
// that only who edits products needs. page is the number of the last product before it,
// and among the unchecked its place there.
func (s *Service) products(ctx context.Context, who db.Actor, p catalogapi.ListProductsParams) (out catalogapi.ProductPage, err error) {
	ask := catalogdb.ListProductsParams{Shop: who.Shop, Words: []string{}, Same: []int64{}, Maybe: []int64{}, Priced: []int64{}, Kind: p.Kind, Unchecked: p.Unchecked != nil && *p.Unchecked, NoPicture: p.NoPicture != nil && *p.NoPicture, FromTill: p.FromTill != nil && *p.FromTill, Ids: []int64{}, Most: productsOnPage + 1}
	if p.Ids != nil {
		ask.Ids = *p.Ids
	}
	var wrong []problem.Field
	var strengths []strength
	var names []string
	if typed, ok := org.Detail(p.Q, 100); !ok || typed == nil && p.Q != nil && strings.TrimSpace(*p.Q) != "" { // only a dash
		wrong = append(wrong, problem.Field{Name: "q", Message: "พิมพ์คำค้นที่มีตัวอักษรหรือตัวเลข ไม่เกิน 100 ตัวอักษร"})
	} else if typed != nil {
		ask.Typed, ask.Words, ask.Names = *typed, words(*typed), strings.ToLower(*typed)
		plain := plainly(*typed)
		if strengths, names, _ = strengthsIn(plain); len(strengths) == 0 {
			names = words(plain)
		} else if ask.HasStrength = true; len(names) > 0 {
			if ask.Names = strings.TrimSpace(plain[:strengths[0].start]); ask.Names == "" {
				ask.Names = strings.Join(names, " ")
			}
		}
	}
	n := len(strings.Fields(ask.Typed))
	if ask.HasStrength {
		n = min(n, len(names)+len(strengths)) // 500 mg is one
	}
	if n > mostWords {
		wrong = append(wrong, problem.Field{Name: "q", Message: "ค้นได้ครั้งละไม่เกิน 10 คำ"})
	}
	if p.Kind != nil && !slices.Contains(kinds, *p.Kind) {
		wrong = append(wrong, problem.Field{Name: "kind", Message: "ไม่รู้จักชนิดนี้"})
	}
	if p.Status != nil {
		if ask.Status = string(*p.Status); !p.Status.Valid() {
			wrong = append(wrong, problem.Field{Name: "status", Message: "ไม่รู้จักสถานะนี้"})
		}
	}
	noPage := problem.Field{Name: "page", Message: "เปิดหน้านี้ไม่ได้ เริ่มดูใหม่ตั้งแต่หน้าแรก"}
	if p.Page != nil {
		id, place, hasPlace := strings.Cut(*p.Page, ".")
		after, err := strconv.ParseInt(id, 10, 64)
		if ask.After = &after; err != nil {
			wrong = append(wrong, noPage)
		} else if hasPlace {
			n, err := strconv.ParseInt(place, 10, 32)
			if ask.AfterPlace = new(int32(n)); err != nil {
				wrong = append(wrong, noPage)
			}
		}
	}
	if len(wrong) > 0 {
		return out, problem.Wrong(wrong...)
	}
	var rows []catalogdb.ListProductsRow
	var states map[int64]catalogapi.RetailState
	if err := s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := catalogdb.New(r)
		if ask.Strictest = []string{}; ask.Unchecked {
			lists, err := s.drugs.ListCodes(ctx, r)
			if err != nil {
				return err
			}
			for _, c := range slices.Backward(lists.LegalClasses) {
				ask.Strictest = append(ask.Strictest, c.Code)
			}
		}
		if ask.After != nil {
			if there, err := q.HasProduct(ctx, *ask.After); err != nil {
				return err
			} else if !there {
				return problem.Wrong(noPage)
			}
		}
		if ask.HasStrength || len(names) > 1 { // the last ones may be in the strength
			may, err := q.FindByStrength(ctx, catalogdb.FindByStrengthParams{Words: append([]string{}, names...), HasStrength: ask.HasStrength})
			if err != nil {
				return err
			}
			for _, p := range may {
				if isSame, isMaybe := compare(strengths, names, p); isSame {
					ask.Same = append(ask.Same, p.ID)
				} else if isMaybe {
					ask.Maybe = append(ask.Maybe, p.ID)
				}
			}
		}
		if p.NoPrice != nil && *p.NoPrice {
			ever, err := q.ProductsWithPrices(ctx, who.Shop)
			if err != nil {
				return err
			}
			all, err := s.retailStates(ctx, r, ever)
			if err != nil {
				return err
			}
			for id, state := range all {
				if state.HasPrice {
					ask.Priced = append(ask.Priced, id)
				}
			}
		}
		if rows, err = q.ListProducts(ctx, ask); err != nil {
			return err
		}
		ids := make([]int64, len(rows))
		for i, row := range rows {
			ids[i] = row.ID
		}
		states, err = s.retailStates(ctx, r, ids)
		return err
	}); err != nil {
		return out, err
	}
	if len(rows) > productsOnPage {
		rows = rows[:productsOnPage]
		last := rows[productsOnPage-1]
		if out.Next = new(strconv.FormatInt(last.ID, 10)); ask.Unchecked {
			out.Next = new(fmt.Sprintf("%d.%d", last.ID, last.Place))
		}
	}
	out.Products = []catalogapi.ProductToSell{}
	for _, row := range rows {
		out.Products = append(out.Products, catalogapi.ProductToSell{Id: row.ID, TradeName: row.TradeName, NameTh: row.NameTh, GenericName: row.GenericName,
			StrengthText: row.StrengthText, Kind: row.Kind, LegalClass: row.LegalClass, BaseUnit: row.BaseUnit, StoragePlace: row.StoragePlace,
			CanSell: len(row.CannotSell) == 0, CannotSellBecause: reasons(row.CannotSell), IsChecked: row.IsChecked, PictureId: row.PictureFileID, PictureToCheck: row.PictureToCheck, Version: row.Version, Price: new(states[row.ID])})
	}
	return out, nil
}

// retailStates says for each of these products whether anybody can buy it now in the shop of the transaction, whatever else
// may stop the sale: any retail price of a unit in use that a sale would take (ToPrice.uses). Members do not count: no sale
// knows one yet. One that was never priced has the zero value.
func (s *Service) retailStates(ctx context.Context, r db.Reader, products []int64) (map[int64]catalogapi.RetailState, error) {
	q, shop, all := catalogdb.New(r), r.Actor().Shop, map[int64]catalogapi.RetailState{}
	bulk, err := org.IsOpen(ctx, r, org.DrugBulkPrice)
	if err != nil {
		return nil, err
	}
	units, err := UnitsOf(ctx, r, products)
	if err != nil {
		return nil, err
	}
	ids, productOf, usesQuantity := []int64{}, map[int64]int64{}, map[int64]bool{}
	for _, u := range units {
		if !u.IsRetired {
			ids, productOf[u.ID] = append(ids, u.ID), u.Product
		}
	}
	now, err := q.Clock(ctx)
	if err != nil {
		return nil, err
	}
	priced, err := q.PricedUnits(ctx, catalogdb.PricedUnitsParams{Shop: shop, Units: ids, At: now})
	if err != nil {
		return nil, err
	}
	for _, u := range priced {
		_, usesQuantity[u.ID] = toPrice(u).uses(bulk)
	}
	rows, err := q.PricesFrom(ctx, catalogdb.PricesFromParams{Shop: shop, Units: ids, At: now})
	if err != nil {
		return nil, err
	}
	rows = slices.DeleteFunc(rows, func(p catalogdb.PricesFromRow) bool {
		return p.PriceType != string(catalogapi.PriceRetail) || p.MinQty > 1 && !usesQuantity[p.ProductUnitID]
	})
	for _, p := range prices(rows).at(now.Time) {
		all[productOf[p.ProductUnitID]] = catalogapi.RetailState{HasPrice: true}
	}
	for _, p := range rows {
		state := all[productOf[p.ProductUnitID]]
		if at := p.StartsAt.Time; !state.HasPrice && !p.IsCancelled && p.PriceSatang != nil && at.After(now.Time) && (state.StartsAt == nil || at.Before(*state.StartsAt)) {
			state.StartsAt = &at
			all[productOf[p.ProductUnitID]] = state
		}
	}
	return all, nil
}

// words are those that somebody typed, each once.
func words(typed string) []string {
	once := []string{}
	for _, w := range strings.Fields(strings.ToLower(typed)) {
		if !slices.Contains(once, w) {
			once = append(once, w)
		}
	}
	return once
}

// reasons are those of catalog.cannot_sell in the database.
func reasons(codes []string) []catalogapi.CannotSell {
	out := []catalogapi.CannotSell{}
	for _, code := range codes {
		out = append(out, catalogapi.CannotSell(code))
	}
	return out
}
