package catalog

import (
	"context"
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
}

// TillWhy is why somebody has to look at what a till sent. It never has what was typed.
type TillWhy string

const (
	TillNameWrong        TillWhy = "name_wrong" // with this one and the next two there is no product
	TillUnitWrong        TillWhy = "unit_wrong"
	TillPriceWrong       TillWhy = "price_wrong"
	TillDiffers          TillWhy = "differs"           // it came before with another name, unit or price, and that one counts
	TillLikeDrug         TillWhy = "named_like_drug"   // so it cannot be sold again until a pharmacist has looked. Sent again: whether that is so now
	TillBarcodeWrong     TillWhy = "barcode_wrong"     // with this one and the next two it has no barcode
	TillBarcodeForbidden TillWhy = "barcode_forbidden" // it may be the number of an ID card
	TillBarcodeTaken     TillWhy = "barcode_taken"
)

// AddedFromTill is the product and its base unit, or 0 when it cannot be made. Whys about the barcode come only the first time.
type AddedFromTill struct {
	Product, Unit int64
	IsNew         bool      // this call made it
	Since         time.Time // when its first price began. What it was before that nobody but the till knows
	Whys          []TillWhy
}

// AddFromTill adds a product for the device of the transaction and opens it in that shop, or finds it when the device sent it
// before. What is wrong with it is in Whys and is no error, so that the bill is kept. It is not a drug, and nobody knows what
// is in it or how many there are. The caller has said with audit.Do what it does.
func (s *Service) AddFromTill(ctx context.Context, tx *db.Tx, in FromTill) (out AddedFromTill, err error) {
	q, shop, device, id := catalogdb.New(tx), tx.Actor().Shop, tx.Actor().Device, pgtype.UUID{Bytes: in.ID, Valid: true}
	if err := q.LockTillProduct(ctx, catalogdb.LockTillProductParams{Shop: shop, Device: device, TillID: id}); err != nil {
		return out, err
	}
	name, nameOK := org.Detail(&in.Name, 200)
	unit, unitOK := org.Detail(&in.Unit, 50)
	first, err := q.FindTillProduct(ctx, catalogdb.FindTillProductParams{Shop: shop, Device: device, TillID: id})
	if err == nil {
		out.Product, out.Unit, out.Since = first.ProductID, first.UnitID, first.Since.Time
		if name == nil || *name != first.Name || unit == nil || *unit != first.UnitName || in.Satang != first.PriceSatang {
			out.Whys = append(out.Whys, TillDiffers)
		}
		if first.NamedLikeDrug {
			out.Whys = append(out.Whys, TillLikeDrug)
		}
		return out, nil
	} else if !db.NoRow(err) {
		return out, err
	}
	if !nameOK || name == nil {
		out.Whys = append(out.Whys, TillNameWrong)
	}
	if !unitOK || unit == nil {
		out.Whys = append(out.Whys, TillUnitWrong)
	}
	if in.Satang < 1 || in.Satang > MostSatang {
		out.Whys = append(out.Whys, TillPriceWrong)
	}
	if len(out.Whys) > 0 {
		return out, nil
	}

	d := catalogapi.ProductDetails{Kind: new("other"), TradeName: *name, BaseUnit: *unit, IngredientsKnown: catalogapi.IngredientsUnknown}
	likeDrug, err := s.namedLikeDrug(ctx, tx, d)
	if err != nil {
		return out, err
	} else if likeDrug {
		out.Whys = append(out.Whys, TillLikeDrug)
	}
	nobody := db.Actor{} // whom the till names is kept apart
	if out.Product, err = insertProduct(ctx, q, nobody, drugref.Item{}, d, nil, standing{likeDrug: likeDrug}); err != nil {
		return out, err
	}
	made, err := unitsOf(ctx, q, out.Product)
	if err != nil {
		return out, err
	}
	out.Unit = made[0].ID
	barcode, why, err := addTillBarcode(ctx, q, out.Unit, in.Barcode)
	if err != nil {
		return out, err
	} else if why != "" {
		out.Whys = append(out.Whys, why)
	}
	add := catalogdb.AddTillProductParams{BarcodeID: barcode, Product: out.Product, TillID: id, Name: *name, UnitName: *unit, PriceSatang: in.Satang}
	if in.By != nil {
		here, err := org.NamesHere(ctx, tx, []int64{*in.By})
		if err != nil {
			return out, err
		} else if _, known := here[*in.By]; known {
			add.SaidBy = in.By
		}
	}
	if in.At != nil {
		add.SaidAt = pgtype.Timestamptz{Time: *in.At, Valid: true}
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

// addTillBarcode puts the barcode on the unit, or says why not. Nobody has confirmed it yet, but the tills of this shop find it.
func addTillBarcode(ctx context.Context, q *catalogdb.Queries, unit int64, typed *string) (*int64, TillWhy, error) {
	if typed == nil {
		return nil, "", nil
	}
	code, ok, err := barcodeIn(ctx, q, *typed)
	if err != nil || code == "" {
		return nil, "", err
	} else if !ok {
		return nil, TillBarcodeWrong, nil
	} else if likeCitizenID(code) {
		return nil, TillBarcodeForbidden, nil
	}
	id, err := q.AddBarcode(ctx, catalogdb.AddBarcodeParams{Unit: unit, Barcode: code})
	if db.NoRow(err) {
		return nil, TillBarcodeTaken, nil
	}
	return &id, "", err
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
