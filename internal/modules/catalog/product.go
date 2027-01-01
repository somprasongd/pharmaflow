package catalog

import (
	"context"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	drugKind     = "drug"
	unknownClass = "unknown" // in the central list, but "look at the registration" is no class
)

// The database has the same two lists. There is no kind for tobacco or alcohol (docs/design/04).
var (
	kinds  = []string{drugKind, "herbal", "medical_supply", "supplement", "food", "cosmetic", "household", "other"}
	routes = []string{"oral", "oromucosal", "topical", "eye", "ear", "nasal", "inhaled", "vaginal", "rectal", "injection", "other"}

	amount = regexp.MustCompile(`^[0-9]{1,9}(\.[0-9]{1,6})?$`)

	errChanged    = problem.New(problem.Conflict, "changed", "มีคนแก้ข้อมูลนี้ไปก่อน โหลดใหม่แล้วแก้อีกครั้ง")
	errUnitInUse  = problem.New(problem.Conflict, "unit_in_use", "แก้ชื่อหน่วยไม่ได้ เพราะมีสาขาตั้งจุดสั่งซื้อเป็นหน่วยนี้ไว้ ให้ทุกสาขาล้างจุดสั่งซื้อของสินค้านี้ก่อน")
	errUnitPriced = problem.New(problem.Conflict, "unit_in_use", "แก้ชื่อหน่วยไม่ได้ เพราะมีสาขาตั้งราคาขายของสินค้านี้ไว้ ให้ทุกสาขาเลิกใช้ราคาทุกหน่วยของสินค้านี้ก่อน รวมราคาที่ตั้งไว้ล่วงหน้า")
	errUnitMoved  = problem.New(problem.Conflict, "unit_in_use", "แก้ชื่อหน่วยไม่ได้ เพราะสินค้านี้เคยรับเข้าสต็อกหรือมีค้างรับเข้าแล้ว จำนวนเดิมนับเป็นหน่วยนี้")
	errNoProduct  = problem.New(problem.NotFound, "not_found", "ไม่พบสินค้านี้")
)

// product is one as the form shows it, with what the form cannot change.
type product struct {
	version   int32
	wasDrug   bool // somebody made something else of a drug, and no pharmacist has looked
	waits     bool // it cannot be sold until a pharmacist confirms it
	checkedAt *time.Time
	condition *string // where the registration of what it is a copy of says that it may be sold
	checkedBy *string // the name of the pharmacist
	conflict  *catalogapi.ClassConflict
	details   catalogapi.ProductDetails
	shop      *catalogapi.ProductInShop // nil: this shop does not sell it
	picture   *int64                    // nil: none
	// pictureToCheck: its name or strength changed since somebody looked at the picture.
	pictureToCheck bool
	cannotSell     []catalogapi.CannotSell     // empty when it can be sold in this shop
	fromTill       *catalogapi.ProductFromTill // nil: no till added it
	mergedInto     *catalogapi.ProductMain     // nil: it is itself
	waitsFromTill  bool                        // and nobody who may edit products has saved it since
}

func isDrug(d catalogapi.ProductDetails) bool { return d.Kind != nil && *d.Kind == drugKind }

// needsPharmacist says whether only a pharmacist can open it for sale. That nobody has checked it is not enough (ADR 0038).
func (p product) needsPharmacist() bool {
	return p.waits || slices.Contains(p.cannotSell, catalogapi.NamedLikeDrug)
}

func (s *Service) product(ctx context.Context, who db.Actor, id int64) (p product, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		p, err = s.read(ctx, r, who.Shop, id)
		return err
	})
	return p, err
}

func (s *Service) read(ctx context.Context, r db.Reader, shop, id int64) (p product, err error) {
	q := catalogdb.New(r)
	row, err := q.ReadProduct(ctx, catalogdb.ReadProductParams{Shop: shop, ID: id})
	if db.NoRow(err) {
		return p, errNoProduct
	} else if err != nil {
		return p, err
	}
	items, err := q.ListIngredients(ctx, []int64{id})
	if err != nil {
		return p, err
	}
	var ids []int64
	for _, i := range items {
		if i.IngredientID != nil {
			ids = append(ids, *i.IngredientID)
		}
	}
	found, err := s.drugs.FindIngredients(ctx, r, ids, nil)
	if err != nil {
		return p, err
	}
	known := catalogapi.IngredientsUnknown
	switch {
	case row.HasIngredient == nil:
	case !*row.HasIngredient:
		known = catalogapi.IngredientsNone
	case row.IngredientsComplete:
		known = catalogapi.IngredientsComplete
	default:
		known = catalogapi.IngredientsPartial
	}
	p = product{version: row.Version, wasDrug: row.WasDrug, waits: row.NeedsPharmacist, details: catalogapi.ProductDetails{Kind: row.Kind, LegalClass: row.LegalClass, TradeName: row.TradeName,
		NameTh: row.NameTh, GenericName: row.GenericName, StrengthText: row.StrengthText, DosageForm: row.DosageForm, BottleMl: row.BottleMl, Route: row.Route, IsKit: row.IsKit,
		IngredientsKnown: known, Ingredients: []catalogapi.ProductIngredient{}, Manufacturer: row.Manufacturer, RegistrationNo: row.RegistrationNo, BaseUnit: row.BaseUnit}, picture: row.PictureFileID, pictureToCheck: row.PictureToCheck, cannotSell: reasons(row.CannotSell), waitsFromTill: row.WaitsFromTill}
	if row.ShopVersion != nil {
		p.shop = &catalogapi.ProductInShop{Version: *row.ShopVersion, StoragePlace: row.StoragePlace, ReorderPoint: row.ReorderPoint, IsQuick: row.IsQuick, SuspendedBecause: row.SuspendedReason}
	}
	if row.FromTill {
		p.fromTill = &catalogapi.ProductFromTill{IsElsewhere: row.TillElsewhere, IsBarcodeOfDrug: row.IsBarcodeOfDrug}
		if row.SaidAt.Valid {
			p.fromTill.SaidAt = &row.SaidAt.Time
		}
		if row.SaidBy != nil {
			if p.fromTill.SaidBy, err = org.NameOf(ctx, r, *row.SaidBy); err != nil {
				return p, err
			}
		}
		if p.fromTill.ClassSaid = classSaid(row.ClassSaid, row.ClassAt); row.ClassBy != nil {
			if p.fromTill.ClassSaid.SaidBy, err = org.NameOf(ctx, r, *row.ClassBy); err != nil {
				return p, err
			}
		}
	}
	if row.MainID != nil {
		p.mergedInto = &catalogapi.ProductMain{Id: *row.MainID, TradeName: *row.MainName, StrengthText: row.MainStrength}
	}
	if row.CheckedAt.Valid {
		p.checkedAt = &row.CheckedAt.Time
	}
	if row.CheckedAt.Valid && !row.CheckedElsewhere {
		if p.checkedBy, err = org.NameOf(ctx, r, *row.CheckedBy); err != nil {
			return p, err
		}
	}
	if row.ClassByRegistration != nil && row.ClassByLabel != nil {
		p.conflict = &catalogapi.ClassConflict{Registration: *row.ClassByRegistration, Label: *row.ClassByLabel}
	}
	if row.ItemID != nil {
		if p.condition, err = s.drugs.Condition(ctx, r, *row.ItemID); err != nil {
			return p, err
		}
	}
	for _, i := range items {
		one := catalogapi.ProductIngredient{Name: &i.SubstanceName, Strength: orNil(i.Strength), StrengthUnit: i.StrengthUnit, PerAmount: orNil(i.PerAmount), PerUnit: i.PerUnit}
		if i.IngredientID != nil {
			at := slices.IndexFunc(found, func(f drugref.Ingredient) bool { return f.ID == *i.IngredientID }) // a foreign key: it is there
			one.Code, one.Name = &found[at].Code, &found[at].Name
		}
		p.details.Ingredients = append(p.details.Ingredients, one)
	}
	return p, nil
}

// orNil is nil for a number that is not known.
func orNil(number string) *string {
	if number == "" {
		return nil
	}
	return &number
}

func (s *Service) addProduct(ctx context.Context, who db.Actor, confirm bool, typed catalogapi.ProductDetails) (id int64, err error) {
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, needed(confirm)...); err != nil {
			return err
		}
		d, ids, wrong, err := s.clean(ctx, tx, typed, confirm, "")
		if err != nil {
			return err
		} else if len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		likeDrug, err := s.namedLikeDrug(ctx, tx, d)
		if err != nil {
			return err
		}
		if err := audit.Do(ctx, tx, productAdded, ""); err != nil {
			return err
		}
		id, err = insertProduct(ctx, catalogdb.New(tx), who, drugref.Item{}, d, ids, standing{checked: confirm && !likeDrug, likeDrug: likeDrug, waits: isDrug(d) && !confirm})
		return err
	})
	return id, err
}

// standing is what is known about a new product apart from the form. waits: a pharmacist has to confirm it before it is sold.
// by and at: who confirmed it at a till, and when.
type standing struct {
	checked, likeDrug, waits bool
	by                       *int64
	at                       pgtype.Timestamptz
}

// insertProduct adds a product with its base unit. from is what it is a copy of, or empty. When the group has a copy of that
// already, nothing is added and db.NoRow knows the error.
func insertProduct(ctx context.Context, q *catalogdb.Queries, who db.Actor, from drugref.Item, d catalogapi.ProductDetails, ids []*int64, is standing) (int64, error) {
	has, complete := hasIngredient(d)
	add := catalogdb.AddProductParams{Kind: d.Kind, By: who.Staff, NamedLikeDrug: is.likeDrug, NeedsPharmacist: is.waits, LegalClass: d.LegalClass, Checked: is.checked, SaidBy: is.by, SaidAt: is.at, TradeName: d.TradeName,
		NameTh: d.NameTh, GenericName: d.GenericName, StrengthText: d.StrengthText, DosageForm: d.DosageForm, BottleMl: d.BottleMl, Route: d.Route, IsKit: d.IsKit,
		HasIngredient: has, IngredientsComplete: complete, Manufacturer: d.Manufacturer, RegistrationNo: d.RegistrationNo}
	if from.ID != 0 {
		add.Item, add.ItemRevision, add.SeenRelease = &from.ID, &from.Revision, &from.Release
		if !is.checked && classSources(from) == catalogapi.ClassDiffers {
			add.ClassByRegistration, add.ClassByLabel = from.RegisteredClass, from.LabelClass
		}
	}
	id, err := q.AddProduct(ctx, add)
	if err != nil {
		return 0, err
	}
	if err := addIngredients(ctx, q, who, id, d, ids); err != nil {
		return 0, err
	}
	return id, q.AddBaseUnit(ctx, catalogdb.AddBaseUnitParams{Product: id, Name: d.BaseUnit, By: who.Staff})
}

// changeProduct saves the form. confirm: a pharmacist says that the kind, legal class and ingredients are right as they
// are in it. Without that, a change of what the pharmacist looked at takes the last yes back, and a drug whose gated
// fields change waits for the next yes (ADR 0038). Only a yes ends that, not the old values.
func (s *Service) changeProduct(ctx context.Context, who db.Actor, id int64, version int32, confirm bool, typed catalogapi.ProductDetails) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, needed(confirm)...); err != nil {
			return err
		}
		q := catalogdb.New(tx)
		if err := lockProduct(ctx, tx, id); err != nil {
			return err
		}
		now, err := s.read(ctx, tx, who.Shop, id)
		if err != nil {
			return err
		}
		d, ids, wrong, err := s.clean(ctx, tx, typed, confirm, now.details.TradeName)
		if err != nil {
			return err
		}
		if reflect.DeepEqual(now.details, d) && (!confirm || now.checkedAt != nil) { // also sent again, because the first answer was lost
			if !now.waitsFromTill {
				return nil
			} else if err := audit.Do(ctx, tx, productLooked, ""); err != nil {
				return err
			}
			return q.LookAtTillProduct(ctx, catalogdb.LookAtTillProductParams{Product: id, By: who.Staff})
		} else if version != now.version {
			return errChanged
		} else if len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		if d.BaseUnit != now.details.BaseUnit {
			if used, err := q.HasReorderPoint(ctx, id); err != nil {
				return err
			} else if used {
				return errUnitInUse
			} else if priced, err := q.HasPrice(ctx, id); err != nil {
				return err
			} else if priced {
				return errUnitPriced
			} else if moved, err := s.moved(ctx, tx, id); err != nil {
				return err
			} else if moved {
				return errUnitMoved
			} else if merged, err := q.IsMain(ctx, catalogdb.IsMainParams{ID: id}); err != nil {
				return err
			} else if merged {
				return errBaseUnitMerged
			} else if err := mayRenameBase(ctx, q, id, d.BaseUnit); err != nil {
				return err
			}
		}
		likeDrug, err := s.namedLikeDrug(ctx, tx, d)
		if err != nil {
			return err
		}
		if likeDrug && (!reflect.DeepEqual(called(now.details), called(d)) || now.checkedAt == nil && !slices.Contains(now.cannotSell, catalogapi.NamedLikeDrug)) {
			confirm = false // it only comes to have the name of a drug now, so nobody has seen the warning. The next yes counts
		}
		checkAgain := !reflect.DeepEqual(looked(now.details), looked(d))
		checked := confirm || now.checkedAt != nil && !checkAgain
		action := productChanged
		if confirm {
			action = productChecked
		}
		if err := audit.Do(ctx, tx, action, ""); err != nil {
			return err
		}
		has, complete := hasIngredient(d)
		wasDrug := !confirm && (isDrug(now.details) || now.wasDrug) && !isDrug(d)
		stops := (isDrug(now.details) || isDrug(d)) && !reflect.DeepEqual(gated(now.details), gated(d))
		if !stops && !reflect.DeepEqual(counted(now.details), counted(d)) { // in what decides whether it is limited, both are the same
			if stops, err = s.mayBeLimited(ctx, tx, d); err != nil {
				return err
			}
		}
		waits := !confirm && (now.waits || stops)
		renamed := !reflect.DeepEqual(onTheBox(now.details), onTheBox(d))
		if err := q.SaveProduct(ctx, catalogdb.SaveProductParams{ID: id, By: who.Staff, Kind: d.Kind, WasDrug: wasDrug, NeedsPharmacist: waits, NamedLikeDrug: likeDrug && !checked, LegalClass: d.LegalClass, Checked: confirm,
			CheckAgain: checkAgain, Renamed: renamed, TradeName: d.TradeName, NameTh: d.NameTh, GenericName: d.GenericName,
			StrengthText: d.StrengthText, DosageForm: d.DosageForm, BottleMl: d.BottleMl, Route: d.Route, IsKit: d.IsKit, HasIngredient: has, IngredientsComplete: complete,
			Manufacturer: d.Manufacturer, RegistrationNo: d.RegistrationNo}); err != nil {
			return err
		}
		if now.waitsFromTill {
			if err := q.LookAtTillProduct(ctx, catalogdb.LookAtTillProductParams{Product: id, By: who.Staff}); err != nil {
				return err
			}
		}
		if renamed {
			if err := q.RenameWaiting(ctx, id); err != nil {
				return err
			}
		}
		if !reflect.DeepEqual(now.details.Ingredients, d.Ingredients) {
			if err := q.RemoveIngredients(ctx, id); err != nil {
				return err
			}
			if err := addIngredients(ctx, q, who, id, d, ids); err != nil {
				return err
			}
		}
		if s.other != nil && !reflect.DeepEqual(labelled(now.details), labelled(d)) {
			if err := s.other(ctx, tx, id); err != nil {
				return err
			}
		}
		if d.BaseUnit != now.details.BaseUnit {
			if err := q.AskAgainForBarcodes(ctx, catalogdb.AskAgainForBarcodesParams{Product: id, By: who.Staff}); err != nil {
				return err
			}
		}
		return q.RenameBaseUnit(ctx, catalogdb.RenameBaseUnitParams{Product: id, Name: d.BaseUnit, By: who.Staff})
	})
}

// needed are the rights of the one who saves. The guard has looked at them, but one may be gone since.
func needed(confirm bool) []org.Right {
	if confirm {
		return []org.Right{org.EditGoods, org.Classify}
	}
	return []org.Right{org.EditGoods}
}

// namedLikeDrug: only a pharmacist may say that something with the name or registration number of a drug is not one
// (docs/design/02, gate 2).
func (s *Service) namedLikeDrug(ctx context.Context, r db.Reader, d catalogapi.ProductDetails) (bool, error) {
	if d.Kind == nil || *d.Kind == drugKind {
		return false, nil
	}
	names := []string{d.TradeName}
	for _, other := range []*string{d.NameTh, d.GenericName} {
		if other != nil {
			names = append(names, *other)
		}
	}
	return s.drugs.IsDrug(ctx, r, d.RegistrationNo, names...)
}

// looked is what a pharmacist confirms: everything but the manufacturer, so a field that is added later counts.
func looked(d catalogapi.ProductDetails) catalogapi.ProductDetails {
	d.Manufacturer = nil
	return d
}

// gated is what decides how a drug may be sold and what it is checked for: the kind, legal class, ingredients, strength and
// base unit. The others do not stop the sale, so a field that is added later does until it is named here. See also counted.
func gated(d catalogapi.ProductDetails) catalogapi.ProductDetails {
	d.TradeName, d.NameTh, d.GenericName, d.DosageForm, d.BottleMl, d.Route, d.IsKit, d.Manufacturer, d.RegistrationNo = "", nil, nil, nil, nil, nil, false, nil, nil
	return d
}

// onTheBox is what a picture shows of a product: its names and its strength, also that of each ingredient.
func onTheBox(d catalogapi.ProductDetails) catalogapi.ProductDetails {
	box := catalogapi.ProductDetails{TradeName: d.TradeName, NameTh: d.NameTh, GenericName: d.GenericName, StrengthText: d.StrengthText}
	for _, i := range d.Ingredients {
		if i.Strength != nil {
			box.Ingredients = append(box.Ingredients, catalogapi.ProductIngredient{Name: i.Name, Strength: i.Strength, StrengthUnit: i.StrengthUnit, PerAmount: i.PerAmount, PerUnit: i.PerUnit})
		}
	}
	return box
}

// labelled is what decides which label is for a product.
func labelled(d catalogapi.ProductDetails) catalogapi.ProductDetails {
	its := catalogapi.ProductDetails{StrengthText: d.StrengthText, DosageForm: d.DosageForm, Route: d.Route, IsKit: d.IsKit, IngredientsKnown: d.IngredientsKnown, Ingredients: d.Ingredients}
	if d.IngredientsKnown != catalogapi.IngredientsComplete || slices.ContainsFunc(d.Ingredients, func(i catalogapi.ProductIngredient) bool { return i.Strength == nil }) { // often only a name says it, as in ToLabel.Said
		its.TradeName, its.NameTh, its.GenericName, its.RegistrationNo = d.TradeName, d.NameTh, d.GenericName, d.RegistrationNo
	}
	return its
}

// called is what is compared with the drugs of the central data.
func called(d catalogapi.ProductDetails) [5]*string {
	return [5]*string{d.Kind, &d.TradeName, d.NameTh, d.GenericName, d.RegistrationNo}
}

func hasIngredient(d catalogapi.ProductDetails) (has *bool, complete bool) {
	if d.IngredientsKnown != catalogapi.IngredientsUnknown {
		has = new(d.IngredientsKnown != catalogapi.IngredientsNone)
	}
	return has, d.IngredientsKnown == catalogapi.IngredientsComplete
}

func addIngredients(ctx context.Context, q *catalogdb.Queries, who db.Actor, id int64, d catalogapi.ProductDetails, ids []*int64) error {
	for n, i := range d.Ingredients {
		if err := q.AddIngredient(ctx, catalogdb.AddIngredientParams{Product: id, Position: int32(n + 1), IngredientID: ids[n], SubstanceName: *i.Name,
			Strength: i.Strength, StrengthUnit: i.StrengthUnit, PerAmount: i.PerAmount, PerUnit: i.PerUnit, By: who.Staff}); err != nil {
			return err
		}
	}
	return nil
}

// wrongDetails cleans what was typed and says everything that is wrong at once.
type wrongDetails []problem.Field

func (w *wrongDetails) add(field, message string) {
	*w = append(*w, problem.Field{Name: "details." + field, Message: message})
}

func (w *wrongDetails) text(field string, s **string, most int) {
	clean, ok := org.Detail(*s, most)
	if *s = clean; !ok {
		w.add(field, fmt.Sprintf("ใส่ข้อความที่มีตัวอักษรหรือตัวเลข ไม่เกิน %d ตัวอักษร หรือเว้นว่างถ้าไม่ทราบ", most))
	}
}

func (w *wrongDetails) needed(field string, s *string, most int) {
	if clean, ok := org.Detail(s, most); !ok || clean == nil {
		w.add(field, fmt.Sprintf("ใส่ข้อความ ไม่เกิน %d ตัวอักษร", most))
	} else {
		*s = *clean
	}
}

func (w *wrongDetails) code(field string, s **string, known func(string) bool) {
	if *s != nil && **s == "" {
		*s = nil
	}
	if *s != nil && !known(**s) {
		w.add(field, "ไม่รู้จักตัวเลือกนี้ เลือกใหม่ หรือเว้นว่างถ้าไม่ทราบ")
	}
}

// number is a number with its unit: both or none.
func (w *wrongDetails) number(field, unitField string, n, unit **string, units []drugref.Choice) {
	w.code(unitField, unit, func(c string) bool { return drugref.Has(units, c) })
	if *n != nil && strings.TrimSpace(**n) == "" {
		*n = nil
	}
	if *n != nil {
		clean := strings.TrimLeft(strings.TrimSpace(**n), "0")
		if strings.Contains(clean, ".") {
			clean = strings.TrimRight(strings.TrimRight(clean, "0"), ".")
		}
		if strings.HasPrefix(clean, ".") {
			clean = "0" + clean
		}
		if !amount.MatchString(strings.TrimSpace(**n)) || clean == "" {
			w.add(field, "ใส่ตัวเลขมากกว่า 0 ทศนิยมไม่เกิน 6 ตำแหน่ง หรือเว้นว่างถ้าไม่ทราบ")
			return
		}
		*n = &clean
	}
	if *n == nil && *unit != nil {
		w.add(field, "ใส่ตัวเลขให้คู่กับหน่วย หรือเว้นว่างทั้งคู่ถ้าไม่ทราบ")
	} else if *n != nil && *unit == nil {
		w.add(unitField, "เลือกหน่วยให้คู่กับตัวเลข")
	}
}

// clean gives the form as it would be saved. before is the trade name that it has now: a name in Thai that came with a copy
// may stay. And it gives the number of each ingredient in the register: nil when it is not there.
func (s *Service) clean(ctx context.Context, r db.Reader, d catalogapi.ProductDetails, confirm bool, before string) (_ catalogapi.ProductDetails, ids []*int64, wrong wrongDetails, err error) {
	lists, err := s.drugs.ListCodes(ctx, r)
	if err != nil {
		return d, nil, nil, err
	}
	if wrong.needed("tradeName", &d.TradeName, 200); d.TradeName != before && strings.ContainsFunc(d.TradeName, func(c rune) bool { return unicode.Is(unicode.Thai, c) }) {
		wrong.add("tradeName", "ใส่ชื่อหลักเป็นภาษาอังกฤษ ส่วนชื่อไทยใส่ที่ช่องชื่อไทย")
	}
	wrong.text("nameTh", &d.NameTh, 200)
	wrong.text("genericName", &d.GenericName, 500)
	wrong.text("strengthText", &d.StrengthText, 500)
	wrong.text("manufacturer", &d.Manufacturer, 200)
	wrong.text("registrationNo", &d.RegistrationNo, 100)
	wrong.needed("baseUnit", &d.BaseUnit, 50)
	wrong.code("dosageForm", &d.DosageForm, func(c string) bool { return drugref.Has(lists.DosageForms, c) })
	if d.BottleMl != nil && (*d.BottleMl < 1 || *d.BottleMl > mostBottleMl) {
		wrong.add("bottleMl", fmt.Sprintf("ใส่จำนวนเต็ม 1 ถึง %d หรือเว้นว่างถ้าไม่ทราบ", mostBottleMl))
	}
	wrong.code("route", &d.Route, func(c string) bool { return slices.Contains(routes, c) })
	wrong.code("kind", &d.Kind, func(c string) bool { return slices.Contains(kinds, c) })
	wrong.code("legalClass", &d.LegalClass, func(c string) bool { return c != unknownClass && drugref.Has(lists.LegalClasses, c) })
	isDrug := isDrug(d)
	switch {
	case !isDrug && d.LegalClass != nil:
		wrong.add("legalClass", "ใส่ประเภทยาได้เฉพาะสินค้าที่เป็นยา")
	case confirm && d.Kind == nil:
		wrong.add("kind", "ระบุชนิดก่อนยืนยัน")
	case confirm && isDrug && d.LegalClass == nil:
		wrong.add("legalClass", "ระบุประเภทยาก่อนยืนยัน")
	}
	ids, err = s.cleanIngredients(ctx, r, &d, lists, isDrug, &wrong)
	return d, ids, wrong, err
}

func (s *Service) cleanIngredients(ctx context.Context, r db.Reader, d *catalogapi.ProductDetails, lists drugref.Codes, isDrug bool, wrong *wrongDetails) ([]*int64, error) {
	some := d.IngredientsKnown == catalogapi.IngredientsPartial || d.IngredientsKnown == catalogapi.IngredientsComplete
	switch {
	case !d.IngredientsKnown.Valid():
		wrong.add("ingredientsKnown", "เลือกว่าไม่ทราบ ไม่มีตัวยา รู้ไม่ครบ หรือครบ")
	case isDrug && d.IngredientsKnown == catalogapi.IngredientsNone:
		wrong.add("ingredientsKnown", "ยาต้องมีตัวยา ถ้าไม่รู้ให้เลือกไม่ทราบ")
	case some && len(d.Ingredients) == 0:
		wrong.add("ingredients", "ใส่ตัวยาอย่างน้อย 1 รายการ หรือเลือกว่าไม่ทราบ")
	case !some && len(d.Ingredients) > 0:
		wrong.add("ingredients", "มีรายการตัวยาอยู่ ให้เลือกว่าครบหรือรู้ไม่ครบ หรือเอารายการออก")
	}
	var codes []string
	for _, i := range d.Ingredients {
		if i.Code != nil && !strings.Contains(*i.Code, "\x00") { // PostgreSQL takes none, and no code has one
			codes = append(codes, *i.Code)
		}
	}
	found, err := s.drugs.FindIngredients(ctx, r, nil, codes)
	if err != nil {
		return nil, err
	}
	d.Ingredients = append([]catalogapi.ProductIngredient{}, d.Ingredients...) // Write may run again with what was typed
	ids, seen := make([]*int64, len(d.Ingredients)), map[int64]bool{}
	for n := range d.Ingredients {
		i, field := &d.Ingredients[n], fmt.Sprintf("ingredients.%d.", n)
		if i.Code == nil {
			if wrong.text(field+"name", &i.Name, 200); i.Name == nil {
				wrong.add(field+"name", "เลือกตัวยาจากทะเบียน หรือพิมพ์ชื่อถ้าไม่มีในทะเบียน")
			}
		} else if at := slices.IndexFunc(found, func(f drugref.Ingredient) bool { return f.Code == *i.Code }); at < 0 {
			wrong.add(field+"code", "ไม่มีตัวยานี้ในทะเบียน")
		} else if f := &found[at]; seen[f.Main] {
			wrong.add(field+"code", "ตัวยานี้มีในรายการแล้ว")
		} else {
			seen[f.Main], ids[n], i.Name = true, &f.ID, &f.Name
		}
		wrong.number(field+"strength", field+"strengthUnit", &i.Strength, &i.StrengthUnit, lists.StrengthUnits)
		wrong.number(field+"perAmount", field+"perUnit", &i.PerAmount, &i.PerUnit, lists.StrengthUnits)
		if i.Strength == nil && i.PerAmount != nil {
			wrong.add(field+"strength", "ใส่ความแรงก่อนใส่ว่าต่อเท่าใด")
		}
	}
	return ids, nil
}
