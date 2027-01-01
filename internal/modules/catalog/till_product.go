package catalog

import (
	"cmp"
	"context"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// FromTill is a product that somebody added while they sold, as the till says (POS-03). Nobody checked any of it.
type FromTill struct {
	ID         [16]byte // the till made it, one for each product
	Name, Unit string
	Satang     int64 // for one of the unit
	Barcode    *string
	By         *int64     // who added it. Nil: not known
	At         *time.Time // by the clock of the till. Nil: not known
	Drug       *TillDrug  // nil: the till says that it is no drug
	Device     int64      // of the shop, that added it. 0: the one of the transaction
	Line       *string    // of the bill from which a person makes it, such as sale.sale_line:17. With one it does not get the barcode. Nil: it comes with the bill
}

// TillDrug is that somebody said at the till that it is a drug.
type TillDrug struct {
	Class   string
	By      *int64     // as in FromTill
	At      *time.Time // as in FromTill
	IsRight bool       // By had org.Classify in this shop at that time and gave their PIN for it, so it counts as confirmed by them. Only with both. The caller has looked
}

// TillWhy is why somebody has to look at what a till sent. It never has what was typed.
type TillWhy string

const (
	TillNameWrong        TillWhy = "name_wrong" // with this one and the next two there is no product
	TillUnitWrong        TillWhy = "unit_wrong"
	TillPriceWrong       TillWhy = "price_wrong"
	TillClassWrong       TillWhy = "class_wrong"       // there is no such legal class. No product either
	TillClassDiffers     TillWhy = "class_differs"     // the product, or the one that has the barcode, is something else than what the till says now, and stays so
	TillDiffers          TillWhy = "differs"           // it came before with another name, unit or price, and that one counts
	TillLikeDrug         TillWhy = "named_like_drug"   // so it cannot be sold again until a pharmacist has looked. Sent again: whether that is so now
	TillBarcodeWrong     TillWhy = "barcode_wrong"     // with this one and the next two it has no barcode
	TillBarcodeForbidden TillWhy = "barcode_forbidden" // it may be the number of an ID card
	TillBarcodeTaken     TillWhy = "barcode_taken"
	TillBarcodeOfDrug    TillWhy = "barcode_of_drug" // what has it is a drug, or may be one. With TillBarcodeTaken, or alone for a product that a person made from a bill, until it is merged or a pharmacist confirms it
)

// AddedFromTill is the product and its base unit, or 0 when it cannot be made. Whys about the barcode come only the first time.
type AddedFromTill struct {
	Product, Unit int64
	IsNew         bool      // this call made it
	WasChecked    bool      // who may classify drugs has said what it is, or that it is the same as something that is no drug. It stays when somebody changed the product since
	Since         time.Time // when its first price began. What it was before that nobody but the till knows
	Whys          []TillWhy
}

// AddFromTill adds a product for the device of the transaction and opens it in that shop, or finds it when the device sent it
// before. What is wrong with it is in Whys and is no error, so that the bill is kept. Nobody knows what is in it or how many there
// are. It is no drug, or of the class that somebody said, and then it waits for a pharmacist unless that was one. The caller has said with audit.Do what it does.
func (s *Service) AddFromTill(ctx context.Context, tx *db.Tx, in FromTill) (out AddedFromTill, err error) {
	q, shop, device, id := catalogdb.New(tx), tx.Actor().Shop, cmp.Or(in.Device, tx.Actor().Device), pgtype.UUID{Bytes: in.ID, Valid: true}
	if err := q.LockTillProduct(ctx, catalogdb.LockTillProductParams{Shop: shop, Device: device, TillID: id}); err != nil {
		return out, err
	}
	name, _ := org.Detail(&in.Name, 200)
	unit, _ := org.Detail(&in.Unit, 50)
	first, err := q.FindTillProduct(ctx, catalogdb.FindTillProductParams{Shop: shop, Device: device, TillID: id})
	if err == nil {
		out.Product, out.Unit, out.Since, out.WasChecked = first.ProductID, first.UnitID, first.Since.Time, first.WasChecked
		out.Whys = in.whysAgain(first)
		return out, nil
	} else if !db.NoRow(err) {
		return out, err
	}
	if out.Whys, err = s.cannotMake(ctx, tx, in); err != nil || len(out.Whys) > 0 {
		return out, err
	}

	d := catalogapi.ProductDetails{Kind: new("other"), TradeName: *name, BaseUnit: *unit, IngredientsKnown: catalogapi.IngredientsUnknown}
	is, add := standing{}, catalogdb.AddTillProductParams{Device: device, MadeFor: in.Line, TillID: id, Name: *name, UnitName: *unit, PriceSatang: in.Satang}
	if in.Drug != nil {
		d.Kind, d.LegalClass, add.ClassSaid = new(drugKind), &in.Drug.Class, &in.Drug.Class
		if add.ClassBy, add.ClassAt, err = saidHere(ctx, tx, in.Drug.By, in.Drug.At); err != nil {
			return out, err
		}
		if is.checked = in.Drug.IsRight && add.ClassBy != nil && add.ClassAt.Valid; is.checked {
			is.by, is.at = add.ClassBy, add.ClassAt
		}
		is.waits, out.WasChecked, add.Checked = !is.checked, is.checked, is.checked
	}
	if in.Line != nil {
		if add.BarcodeDrug, err = in.drugOfBarcode(ctx, q, shop); err != nil {
			return out, err
		}
		is.waits = !is.checked && (is.waits || add.BarcodeDrug != nil) // else every till sells it as no drug once somebody splits it
	}
	if is.likeDrug, err = s.namedLikeDrug(ctx, tx, d); err != nil {
		return out, err
	} else if is.likeDrug {
		out.Whys = append(out.Whys, TillLikeDrug)
	}
	nobody := db.Actor{} // whom the till names is kept apart
	if out.Product, err = insertProduct(ctx, q, nobody, drugref.Item{}, d, nil, is); err != nil {
		return out, err
	}
	made, err := unitsOf(ctx, q, out.Product)
	if err != nil {
		return out, err
	}
	out.Unit = made[0].ID
	add.Product = out.Product
	if in.Line == nil {
		barcode, whys, err := addTillBarcode(ctx, q, shop, out.Unit, in)
		if err != nil {
			return out, err
		}
		out.Whys, add.BarcodeID = append(out.Whys, whys...), barcode
	}
	if add.SaidBy, add.SaidAt, err = saidHere(ctx, tx, in.By, in.At); err != nil {
		return out, err
	}
	if err := q.AddTillProduct(ctx, add); err != nil {
		return out, err
	}
	if err := q.SellInShop(ctx, catalogdb.SellInShopParams{Product: out.Product}); err != nil {
		return out, err
	}
	now, err := q.Clock(ctx)
	if err != nil {
		return out, err
	}
	out.IsNew, out.Since = true, now.Time
	return out, q.AddPrice(ctx, catalogdb.AddPriceParams{Unit: out.Unit, PriceType: string(catalogapi.PriceRetail), MinQty: 1, PriceSatang: &in.Satang, StartsAt: now})
}

// whysAgain is why people look at a bill that says this of a product that is there.
func (in FromTill) whysAgain(first catalogdb.FindTillProductRow) (whys []TillWhy) {
	name, _ := org.Detail(&in.Name, 200)
	unit, _ := org.Detail(&in.Unit, 50)
	if name == nil || *name != first.Name || unit == nil || *unit != first.UnitName || in.Satang != first.PriceSatang {
		whys = append(whys, TillDiffers)
	}
	isOther := in.Drug != nil && !in.Drug.is(first.Kind, first.LegalClass)
	if first.MainID != nil { // it counts as the main one
		isOther = isOtherDrug(first.MainKind, first.MainClass, in.Drug)
	}
	if isOther || in.Drug == nil && first.ClassSaid != nil {
		whys = append(whys, TillClassDiffers)
	}
	if first.NamedLikeDrug {
		whys = append(whys, TillLikeDrug)
	}
	if first.WaitsForBarcode && first.MainID == nil { // into another thing than that drug only who may classify drugs merges it
		whys = append(whys, TillBarcodeOfDrug)
	}
	return whys
}

// cannotMake is why there can be no product of what a till says.
func (s *Service) cannotMake(ctx context.Context, r db.Reader, in FromTill) (whys []TillWhy, err error) {
	if name, ok := org.Detail(&in.Name, 200); !ok || name == nil {
		whys = append(whys, TillNameWrong)
	}
	if unit, ok := org.Detail(&in.Unit, 50); !ok || unit == nil {
		whys = append(whys, TillUnitWrong)
	}
	if in.Satang < 1 || in.Satang > MostSatang {
		whys = append(whys, TillPriceWrong)
	}
	if in.Drug != nil {
		lists, err := s.drugs.ListCodes(ctx, r)
		if err != nil {
			return whys, err
		} else if in.Drug.Class == unknownClass || !drugref.Has(lists.LegalClasses, in.Drug.Class) {
			whys = append(whys, TillClassWrong)
		}
	}
	return whys, nil
}

// is: the product is what the till says.
func (d TillDrug) is(kind, class *string) bool {
	return kind != nil && *kind == drugKind && class != nil && *class == d.Class
}

// saidHere is what can be kept of who said something at a till and when: nobody, when the person never had a role in this shop.
func saidHere(ctx context.Context, r db.Reader, by *int64, at *time.Time) (*int64, pgtype.Timestamptz, error) {
	when := pgtype.Timestamptz{Valid: at != nil}
	if at != nil {
		when.Time = *at
	}
	if by == nil {
		return nil, when, nil
	}
	here, err := org.NamesHere(ctx, r, []int64{*by})
	if _, known := here[*by]; !known {
		by = nil
	}
	return by, when, err
}

// addTillBarcode puts the barcode on the unit, or says why not. Nobody has confirmed it yet, but the tills of this shop find it.
func addTillBarcode(ctx context.Context, q *catalogdb.Queries, shop, unit int64, in FromTill) (*int64, []TillWhy, error) {
	if in.Barcode == nil {
		return nil, nil, nil
	}
	code, ok, err := barcodeIn(ctx, q, *in.Barcode)
	if err != nil || code == "" {
		return nil, nil, err
	} else if !ok {
		return nil, []TillWhy{TillBarcodeWrong}, nil
	} else if likeCitizenID(code) {
		return nil, []TillWhy{TillBarcodeForbidden}, nil
	}
	id, err := q.AddBarcode(ctx, catalogdb.AddBarcodeParams{Unit: unit, Barcode: code})
	if !db.NoRow(err) {
		return &id, nil, err
	}
	whys := []TillWhy{TillBarcodeTaken}
	its, err := q.FindBarcode(ctx, catalogdb.FindBarcodeParams{Shop: shop, Code: code})
	if db.NoRow(err) { // somebody took it off this moment
		return nil, whys, nil
	}
	if mayBeDrug(its) {
		whys = append(whys, TillBarcodeOfDrug)
	}
	if in.Drug != nil && !in.Drug.is(its.Kind, its.LegalClass) {
		whys = append(whys, TillClassDiffers)
	}
	return nil, whys, err
}

// mayBeDrug: what has a barcode is a drug, or may be one.
func mayBeDrug(its catalogdb.FindBarcodeRow) bool {
	return its.Kind == nil || *its.Kind == drugKind || slices.Contains(its.CannotSell, string(catalogapi.NotConfirmed)) || slices.Contains(its.CannotSell, string(catalogapi.NamedLikeDrug))
}

// drugOfBarcode is the product that has the barcode that came with it, when that is a drug or may be one. Else nil.
func (in FromTill) drugOfBarcode(ctx context.Context, q *catalogdb.Queries, shop int64) (*int64, error) {
	if in.Barcode == nil {
		return nil, nil
	}
	code, ok, err := barcodeIn(ctx, q, *in.Barcode)
	if err != nil || !ok {
		return nil, err
	}
	its, err := q.FindBarcode(ctx, catalogdb.FindBarcodeParams{Shop: shop, Code: code})
	if db.NoRow(err) {
		return nil, nil
	} else if err != nil || !mayBeDrug(its) {
		return nil, err
	}
	return &its.ProductID, nil
}

// likeCitizenID says whether a barcode may be the number of a Thai ID card: 13 digits, the first from 1 to 8, with its check
// digit. About one in eleven real barcodes is like that too, and somebody can put it on by hand. Those of GS1 Thailand (885)
// are taken as barcodes, as a shop has most of them.
func likeCitizenID(code string) bool {
	if len(code) != 13 || code[0] < '1' || code[0] > '8' || code[:3] == "885" {
		return false
	}
	sum := 0
	for i := range 12 {
		sum += int(code[i]-'0') * (13 - i)
	}
	return (11-sum%11)%10 == int(code[12]-'0')
}

// CountFromTill is how many products that a till added the shop of the transaction has that wait: nobody who may edit products has
// saved it, or nobody has confirmed its barcode.
func CountFromTill(ctx context.Context, r db.Reader) (int64, error) {
	return catalogdb.New(r).CountFromTill(ctx, r.Actor().Shop)
}
