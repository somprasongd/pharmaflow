package catalog

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	itemsOnPage = 50
	itemsAtOnce = 50
)

func (h handlers) FindCentralItems(ctx context.Context, r catalogapi.FindCentralItemsRequestObject) (catalogapi.FindCentralItemsResponseObject, error) {
	who := org.CallerOf(ctx)
	mayEdit := who.May(org.EditGoods)
	if !mayEdit && !who.May(org.Sell) { // the contract names one right for a request
		return nil, org.ErrForbidden
	}
	page, err := h.s.centralItems(ctx, who.Actor, r.Params)
	if !mayEdit {
		for n, i := range page.Items { // only what tells which drug it is. A field that is added later is not here until it is named
			page.Items[n] = catalogapi.CentralItem{Id: i.Id, Kind: i.Kind, TradeName: i.TradeName, NameTh: i.NameTh, GenericName: i.GenericName, StrengthText: i.StrengthText, DosageForm: i.DosageForm,
				ProductId: i.ProductId, ClassSources: catalogapi.ClassUnknown, IngredientsKnown: catalogapi.IngredientsUnknown}
		}
	}
	return catalogapi.FindCentralItems200JSONResponse(page), err
}

func (h handlers) CopyCentralItems(ctx context.Context, r catalogapi.CopyCentralItemsRequestObject) (catalogapi.CopyCentralItemsResponseObject, error) {
	who := org.CallerOf(ctx)
	if r.Body.Confirm && !who.May(org.Classify) {
		return nil, errPharmacistOnly
	}
	done, err := h.s.copyItems(ctx, who.Actor, *r.Body)
	return catalogapi.CopyCentralItems200JSONResponse{Items: done}, err
}

// centralItems reads one page of what can be copied. page is how many came before it: the central data only changes with
// the program.
func (s *Service) centralItems(ctx context.Context, who db.Actor, p catalogapi.FindCentralItemsParams) (out catalogapi.CentralItemPage, err error) {
	var wrong []problem.Field
	typed, ok := org.Detail(&p.Q, 100)
	if !ok || typed == nil {
		wrong = append(wrong, problem.Field{Name: "q", Message: "พิมพ์คำค้นที่มีตัวอักษรหรือตัวเลข ไม่เกิน 100 ตัวอักษร"})
	} else if len(strings.Fields(*typed)) > mostWords {
		wrong = append(wrong, problem.Field{Name: "q", Message: "ค้นได้ครั้งละไม่เกิน 10 คำ"})
	}
	var skip int64
	if p.Page != nil {
		if skip, err = strconv.ParseInt(*p.Page, 10, 32); err != nil || skip < 0 {
			wrong = append(wrong, problem.Field{Name: "page", Message: "เปิดหน้านี้ไม่ได้ เริ่มดูใหม่ตั้งแต่หน้าแรก"})
		}
	}
	if len(wrong) > 0 {
		return out, problem.Wrong(wrong...)
	}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		ids, err := s.drugs.FindItems(ctx, r, *typed, words(*typed), skip, itemsOnPage+1)
		if err != nil {
			return err
		}
		if out.Next = nil; len(ids) > itemsOnPage {
			ids, out.Next = ids[:itemsOnPage], new(strconv.FormatInt(skip+itemsOnPage, 10))
		}
		items, err := s.drugs.ListItems(ctx, r, ids)
		if err != nil {
			return err
		}
		copies, err := findCopies(ctx, catalogdb.New(r), ids)
		if err != nil {
			return err
		}
		out.Items = []catalogapi.CentralItem{}
		for _, i := range items {
			d := detailsOf(i, nil)
			one := catalogapi.CentralItem{Id: i.ID, Kind: i.Kind, TradeName: i.TradeName, NameTh: i.NameTh, GenericName: i.GenericName, StrengthText: i.StrengthText, DosageForm: i.DosageForm,
				Route: i.Route, Manufacturer: i.Manufacturer, RegistrationNo: i.RegistrationNo, LegalClass: i.LegalClass, RegisteredClass: i.RegisteredClass, LabelClass: i.LabelClass, ClassSources: classSources(i), ConditionText: i.Condition, IngredientsKnown: d.IngredientsKnown, BaseUnit: orNil(d.BaseUnit)}
			if id, there := copies[i.ID]; there {
				one.ProductId = &id
			}
			out.Items = append(out.Items, one)
		}
		if skip == 0 {
			namesDrug, err := s.drugs.IsDrug(ctx, r, nil, *typed)
			if err != nil {
				return err
			}
			out.NamesDrug = &namesDrug
		}
		return nil
	})
	return out, err
}

// copyItems adds a product for each item that the group has none of, and says what happened to each. One that cannot be
// copied does not stop the others.
func (s *Service) copyItems(ctx context.Context, who db.Actor, in catalogapi.CentralItemsCopy) (done []catalogapi.CentralItemCopied, err error) {
	asked, sellHere := in.Items, in.SellHere
	var wrong []problem.Field
	if len(asked) == 0 || len(asked) > itemsAtOnce {
		wrong = append(wrong, problem.Field{Name: "items", Message: fmt.Sprintf("เลือก 1 ถึง %d รายการ", itemsAtOnce)})
	}
	units, ids := map[int64]*string{}, []int64{}
	for n, one := range asked {
		unit, ok := org.Detail(one.BaseUnit, 50)
		if !ok {
			wrong = append(wrong, problem.Field{Name: fmt.Sprintf("items.%d.baseUnit", n), Message: "ใส่หน่วยที่เล็กที่สุดที่ขาย เช่น เม็ด ไม่เกิน 50 ตัวอักษร"})
		}
		if units[one.Id] == nil {
			units[one.Id] = unit
		}
		ids = append(ids, one.Id)
	}
	if len(wrong) > 0 {
		return nil, problem.Wrong(wrong...)
	}
	slices.Sort(ids) // two who copy the same ones wait for each other in the same order
	ids = slices.Compact(ids)
	results, there := map[int64]catalogapi.CentralItemCopied{}, []int64{} // there: what the group had already
	if err := s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		clear(results) // Write may run again
		there = there[:0]
		if err := org.LockRights(ctx, tx, needed(in.Confirm)...); err != nil {
			return err
		}
		isPharmacist, err := mayClassify(ctx, tx)
		if err != nil {
			return err
		}
		items, err := s.drugs.ListItems(ctx, tx, ids)
		if err != nil {
			return err
		}
		if err := audit.Do(ctx, tx, productCopied, ""); err != nil {
			return err
		}
		q := catalogdb.New(tx)
		for _, id := range ids {
			var item drugref.Item
			if at := slices.IndexFunc(items, func(i drugref.Item) bool { return i.ID == id }); at >= 0 {
				item = items[at]
			}
			one := catalogapi.CentralItemCopied{Id: id}
			var product int64
			if one.Result, product, err = s.copyItem(ctx, tx, who, item, units[id], isPharmacist, in.Confirm); err != nil {
				return err
			}
			if product != 0 {
				one.ProductId = &product
			}
			if one.Result == catalogapi.CopyAlreadyThere {
				there = append(there, product)
			} else if product != 0 && sellHere {
				if err := q.SellInShop(ctx, catalogdb.SellInShopParams{Product: product, By: who.Staff}); err != nil {
					return err
				}
			}
			results[id] = one
		}
		return nil
	}); err != nil {
		return nil, err
	}
	if sellHere && len(there) > 0 { // another transaction, because this is something else in the audit log. Sent again, the rest follows
		if err := s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
			if err := org.LockRights(ctx, tx, org.EditGoods); err != nil {
				return err
			}
			if err := audit.Do(ctx, tx, productPutInShop, ""); err != nil {
				return err
			}
			for _, product := range there {
				if err := catalogdb.New(tx).SellInShop(ctx, catalogdb.SellInShopParams{Product: product, By: who.Staff}); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			return nil, err
		}
	}
	for _, one := range asked {
		done = append(done, results[one.Id])
	}
	return done, nil
}

// copyItem adds one, or gives the product that is there. item is empty when there is none. unit is what a person says that
// the base unit is, for when the central data does not. confirm: a pharmacist confirms it, but nobody can confirm a drug
// without a legal class.
func (s *Service) copyItem(ctx context.Context, tx *db.Tx, who db.Actor, item drugref.Item, unit *string, isPharmacist, confirm bool) (catalogapi.CopyResult, int64, error) {
	if item.ID == 0 {
		return catalogapi.CopyNotFound, 0, nil
	}
	q := catalogdb.New(tx)
	there := func() (int64, error) {
		copies, err := findCopies(ctx, q, []int64{item.ID})
		return copies[item.ID], err
	}
	if id, err := there(); err != nil || id != 0 {
		return catalogapi.CopyAlreadyThere, id, err
	}
	if item.Discontinued {
		return catalogapi.CopyDiscontinued, 0, nil
	}
	typed := detailsOf(item, unit)
	if typed.BaseUnit == "" {
		return catalogapi.CopyBaseUnitUnknown, 0, nil
	}
	name, _ := org.Detail(&typed.TradeName, 200)
	if name == nil {
		return catalogapi.CopyRefused, 0, nil
	}
	noClass := isDrug(typed) && typed.LegalClass == nil
	notRegistered := isDrug(typed) && item.RegisteredClass == nil // a draft of a label alone is not enough to sell it
	confirm = confirm && !noClass
	d, ids, wrong, err := s.clean(ctx, tx, typed, confirm, *name) // the name may be in Thai
	if err != nil {
		return "", 0, err
	} else if len(wrong) > 0 {
		return catalogapi.CopyRefused, 0, nil
	}
	var units []drugref.ItemUnit
	for _, u := range item.Units {
		if u.IsBase || baseUnitOf(item) == "" { // without a base unit nobody knows what the others are counted in
			continue
		}
		u.Name = unitName(item, u)
		if name, ok := org.Detail(&u.Name, 50); !ok || name == nil || *name != u.Name {
			return catalogapi.CopyRefused, 0, nil
		}
		units = append(units, u)
	}
	likeDrug, err := s.namedLikeDrug(ctx, tx, d)
	if err != nil {
		return "", 0, err
	}
	confirm = confirm && !likeDrug // nobody has seen that yet
	waits := notRegistered || item.Condition != nil
	if !waits && !isPharmacist && baseUnitOf(item) == "" {
		if waits, err = s.mayBeLimited(ctx, tx, d); err != nil {
			return "", 0, err
		}
	}
	id, err := insertProduct(ctx, q, who, item, d, ids, standing{checked: confirm, likeDrug: likeDrug, waits: !confirm && waits})
	if db.NoRow(err) { // somebody else was first, and has saved it now
		id, err = there()
		return catalogapi.CopyAlreadyThere, id, err
	} else if err != nil {
		return "", 0, err
	}
	for _, u := range units {
		if _, err := q.AddUnit(ctx, catalogdb.AddUnitParams{Product: id, Name: u.Name, Factor: u.Factor, By: who.Staff}); err != nil {
			return "", 0, err
		}
	}
	return catalogapi.CopyAdded, id, nil
}

func findCopies(ctx context.Context, q *catalogdb.Queries, items []int64) (map[int64]int64, error) {
	rows, err := q.FindCopies(ctx, items)
	copies := map[int64]int64{}
	for _, row := range rows {
		copies[row.ItemID] = row.ID
	}
	return copies, err
}

// classSources says what the two sources of the legal class of an item know.
func classSources(i drugref.Item) catalogapi.ClassSources {
	switch {
	case i.RegisteredClass == nil && i.LabelClass == nil:
		return catalogapi.ClassUnknown
	case i.LabelClass == nil:
		return catalogapi.ClassOnlyRegistration
	case i.RegisteredClass == nil:
		return catalogapi.ClassOnlyLabel
	case *i.RegisteredClass == *i.LabelClass:
		return catalogapi.ClassAgrees
	}
	return catalogapi.ClassDiffers
}

func baseUnitOf(i drugref.Item) string {
	for _, u := range i.Units {
		if u.IsBase {
			return u.Name
		}
	}
	return ""
}

// detailsOf is an item as somebody would type it. What the central data does not know stays unknown.
func detailsOf(i drugref.Item, unit *string) catalogapi.ProductDetails {
	d := catalogapi.ProductDetails{Kind: &i.Kind, LegalClass: i.LegalClass, TradeName: i.TradeName, NameTh: i.NameTh, GenericName: i.GenericName, StrengthText: i.StrengthText,
		DosageForm: i.DosageForm, Route: i.Route, IsKit: i.IsKit, IngredientsKnown: catalogapi.IngredientsUnknown, Manufacturer: i.Manufacturer, RegistrationNo: i.RegistrationNo, BaseUnit: baseUnitOf(i)}
	if d.BaseUnit == "" && unit != nil {
		d.BaseUnit = *unit
	}
	switch {
	case i.HasIngredient == nil:
	case !*i.HasIngredient:
		d.IngredientsKnown = catalogapi.IngredientsNone
	case len(i.Ingredients) == 0: // it has some, and nobody knows which: that is not none
	case i.IngredientsComplete:
		d.IngredientsKnown = catalogapi.IngredientsComplete
	default:
		d.IngredientsKnown = catalogapi.IngredientsPartial
	}
	for _, x := range i.Ingredients {
		d.Ingredients = append(d.Ingredients, catalogapi.ProductIngredient{Code: &x.Code, Strength: orNil(x.Strength), StrengthUnit: x.StrengthUnit, PerAmount: orNil(x.PerAmount), PerUnit: x.PerUnit})
	}
	return d
}
