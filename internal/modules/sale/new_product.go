package sale

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// productsAdded is what a bill with NewProducts does to the catalog. Whoever opens its transaction says it, before Record.
const productsAdded = "product.added_with_bill"

// newWhys are the reasons of a line for what catalog says of its product. Without a barcode the product is there all the same, and waits for people who fill
// it in. That it is named like a drug is in catalog.ToPrice.CannotSell.
var newWhys = map[catalog.TillWhy]string{catalog.TillNameWrong: NewNameWrong, catalog.TillUnitWrong: NewUnitWrong, catalog.TillPriceWrong: NewPriceWrong, catalog.TillDiffers: NewProductDiffers, catalog.TillBarcodeTaken: NewBarcodeTaken,
	catalog.TillClassWrong: NewClassWrong, catalog.TillClassDiffers: NewClassDiffers, catalog.TillBarcodeOfDrug: NewBarcodeOfDrug}

var errTaken = errors.New("another product has the barcode")

// added is a bill with the products that somebody added while they sold it.
type added struct {
	Bill                      // its lines name the products that were made
	main  Bill                // the same, see asMain
	sent  Bill                // as the device sent it, which is what somebody approved
	units []catalog.Unit      // of all products
	since map[int64]time.Time // for each unit of a new product from when on the server knows it
	asks  []ask
	list  []given // those that this bill made, for the owner
	paper paper   // of the prescription
	other []int   // the lines, from 0, of a product that is not the drug that the bill says it is
}

// addProducts makes the products of b, or finds those that came with another bill of the device. units: of the products that the server had. What cannot be
// made is in asks, and is no error. Locks: the products in the order of their barcodes, so that two devices never wait for each other.
func (s *Service) addProducts(ctx context.Context, tx *db.Tx, b Bill, units []catalog.Unit, now time.Time, others []int64, by proof) (added, error) {
	out := added{Bill: b, main: b, sent: b, units: units, since: map[int64]time.Time{}}
	ids, isNamed := make([]pgtype.UUID, len(b.Lines)), make([]bool, len(b.Lines))
	hasNew := len(b.NewProducts) > 0
	for i, l := range b.Lines {
		hasNew = hasNew || l.NewProduct != ""
		if l.Product == 0 && l.Unit == 0 { // else it says two products, and is of neither
			ids[i] = idOf(l.NewProduct)
		}
	}
	if !hasNew {
		return out, nil
	}
	out.Lines = slices.Clone(b.Lines)
	for i, l := range b.Lines {
		if l.NewProduct != "" || !slices.ContainsFunc(units, func(u catalog.Unit) bool { return u.Product == l.Product }) {
			out.Lines[i].Product, out.Lines[i].Unit = 0, 0 // a product that is made now may get the number, as after a restore
		}
	}
	all, products := slices.Clone(b.NewProducts), []int64{}
	slices.SortStableFunc(all, byBarcode)
	for _, p := range all {
		id, isFirst := idOf(p.ID), true
		var made catalog.AddedFromTill
		var doubt string
		for i := range ids {
			if !id.Valid || ids[i] != id || isNamed[i] {
				continue
			}
			if isFirst {
				var err error
				if made, doubt, err = s.addProduct(ctx, tx, id, b, p, now, others, by); err != nil {
					return out, err
				}
			}
			if made.IsNew && isFirst {
				out.list = append(out.list, given{i + 1, p.By, p.Satang})
			}
			isNamed[i], isFirst = true, false
			out.Lines[i].Product, out.Lines[i].Unit = made.Product, made.Unit
			for _, why := range made.Whys {
				out.asks = addTo(out.asks, newWhys[why] != "", i+1, newWhys[why])
			}
			out.asks = addTo(out.asks, doubt != "", i+1, doubt)
			if p.Drug != nil && slices.Contains(made.Whys, catalog.TillClassDiffers) {
				out.other = append(out.other, i)
			}
		}
		if out.asks = addTo(out.asks, isFirst, 0, NewProductWrong); made.Product != 0 {
			products, out.since[made.Unit] = append(products, made.Product), made.Since
		}
	}
	for i, l := range b.Lines {
		out.asks = addTo(out.asks, l.NewProduct != "" && !isNamed[i], i+1, NewProductWrong)
	}
	more, err := catalog.KeepUnits(ctx, tx, products)
	out.units = append(out.units, more...)
	return out, err
}

// addProduct makes one, or nothing when another product has its barcode: nobody but people can say that it is the same. why: what is wrong with who said
// its class. That is told until a pharmacist has confirmed the product, once.
func (s *Service) addProduct(ctx context.Context, tx *db.Tx, id pgtype.UUID, b Bill, p NewProduct, now time.Time, others []int64, by proof) (made catalog.AddedFromTill, why string, err error) {
	in := p.asSaid(id, now, func(who int64) bool { return !slices.Contains(others, who) })
	failed, err := tx.Try(ctx, func() (err error) {
		if p.Drug != nil {
			if why, err = whoClassed(ctx, tx, b, p, in, by); err != nil {
				return err
			}
			in.Drug.IsRight = why == ""
		}
		if made, err = s.products.AddFromTill(ctx, tx, in); err == nil && slices.Contains(made.Whys, catalog.TillBarcodeTaken) {
			made, err = catalog.AddedFromTill{Whys: made.Whys}, errTaken
		}
		return err
	})
	if err == nil && !errors.Is(failed, errTaken) {
		err = failed
	}
	if made.WasChecked {
		why = ""
	}
	return made, why, err
}

// asSaid is p for the catalog, as of now. isHere: whether a number is still of the person that the bill means.
func (p NewProduct) asSaid(id pgtype.UUID, now time.Time, isHere func(int64) bool) catalog.FromTill {
	by := func(who *int64) *int64 {
		if who == nil || !isHere(*who) {
			return nil
		}
		return who
	}
	in := catalog.FromTill{ID: id.Bytes, Name: *text(&p.Name), Unit: *text(&p.Unit), Satang: amount(p.Satang), Barcode: text(p.Barcode), By: by(p.By), At: pastOf(p.At, now)}
	if p.Drug != nil {
		in.Drug = &catalog.TillDrug{Class: *text(&p.Drug.Class), By: by(p.Drug.By), At: pastOf(p.Drug.At, now)}
	}
	return in
}

// pastOf reads a time of a device. Nil: it cannot be read, or is still to come.
func pastOf(said *string, now time.Time) *time.Time {
	at, isMoment := moment(time.RFC3339, *cmp.Or(said, new("")))
	if !isMoment || at.After(now.Add(fastClock)) {
		return nil
	}
	return &at
}

// whoClassed says why the class of a new product does not count as confirmed by who said it. Empty: that person might say so then, as ofApprovals looks at who
// approved, and their PIN proves that they did. A time after the sale, or from before somebody added the product, cannot be right. That they might not comes
// first: it hangs on no PIN.
func whoClassed(ctx context.Context, r db.Reader, b Bill, said NewProduct, p catalog.FromTill, by proof) (string, error) {
	at := p.Drug.At
	sold, isSold := moment(time.RFC3339, b.SoldAt)
	if p.Drug.By == nil || at == nil || p.At == nil || by.isClockOther || by.isRestored || !isSold || at.After(sold.Add(fastClock)) || at.Before(p.At.Add(-fastClock)) {
		return NewClassUnproven, nil
	}
	people, err := org.PeopleAt(ctx, r, *at, []int64{*p.Drug.By})
	if err != nil {
		return "", err
	}
	switch who := people[*p.Drug.By]; {
	case who.Standing == org.NobodyKnows:
		return NewClassUnproven, nil
	case !who.May(org.Classify):
		return NewClassNoRight, nil
	}
	if isProven, err := said.isProven(ctx, r, *at); err != nil || !isProven {
		return NewClassUnproven, err
	}
	return "", nil
}

// byBarcode is the order in which addProducts makes them. Of two with the same ID the first one counts.
func byBarcode(a, b NewProduct) int {
	return cmp.Or(strings.Compare(*cmp.Or(a.Barcode, new("")), *cmp.Or(b.Barcode, new(""))), strings.Compare(a.ID, b.ID))
}

// newOf is what the bill says of the product of a line, when that is a new one: of two with its ID the one that addProducts takes.
func (b Bill) newOf(line int) (its *NewProduct) {
	if id := idOf(b.Lines[line].NewProduct); id.Valid {
		for i, p := range b.NewProducts {
			if idOf(p.ID) == id && (its == nil || byBarcode(p, *its) < 0) {
				its = &b.NewProducts[i]
			}
		}
	}
	return its
}
