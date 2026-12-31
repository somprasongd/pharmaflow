package catalog

import (
	"context"
	"errors"
	"reflect"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var (
	errNotFromTill    = problem.New(problem.Conflict, "not_from_till", "รวมได้เฉพาะสินค้าที่เพิ่มจากหน้าขาย")
	errHadLots        = problem.New(problem.Conflict, "had_lots", "สินค้านี้เคยรับเข้าสต็อกแล้ว จึงรวมไม่ได้")
	errIsMain         = problem.New(problem.Conflict, "is_main", "มีสินค้าอื่นรวมอยู่กับสินค้านี้ แยกตัวนั้นออกก่อน")
	errMainMerged     = problem.New(problem.Conflict, "main_merged", "ตัวที่เลือกรวมเข้ากับสินค้าอื่นอยู่ เลือกตัวที่มันรวมอยู่ด้วยแทน")
	errSameProduct    = problem.New(problem.Conflict, "same_product", "เลือกสินค้าอีกตัว รวมเข้ากับตัวเองไม่ได้")
	errMainNotSold    = problem.New(problem.Conflict, "main_cannot_be_sold", "ตัวที่เลือกยังขายไม่ได้ แก้ให้ขายได้ก่อน แล้วรวมอีกครั้ง")
	errMainNotReady   = problem.New(problem.Conflict, "main_not_ready", "มีสาขาที่ขายสินค้านี้อยู่ แต่ยังขายหน่วยที่เลือกของตัวหลักไม่ได้ เปิดขายและตั้งราคาหน่วยนั้นในสาขานั้นก่อน")
	errBarcodeOnUnit  = problem.New(problem.Conflict, "barcode_on_unit", "สินค้านี้มีบาร์โค้ดอยู่บนหน่วยอื่นที่ไม่ใช่หน่วยฐาน ถอดออกก่อน แล้วรวมอีกครั้ง")
	errMergeClassify  = problem.New(problem.Forbidden, "pharmacist_only", "ให้เภสัชกรที่มีเลขใบประกอบทำ เพราะสินค้านี้เป็นยา อาจเป็นยา หรือเป็นสมุนไพร และอีกตัวไม่ใช่ยาประเภทเดียวกันที่เภสัชกรยืนยันแล้ว มีตัวยาไม่ตรงกัน หรือไม่ใช่สมุนไพร")
	errBarcodeOfDrug  = problem.New(problem.Forbidden, "pharmacist_only", "ให้เภสัชกรที่มีเลขใบประกอบทำ เพราะบาร์โค้ดที่เครื่องส่งมาเป็นของสินค้าอื่นที่เป็นยา หรืออาจเป็นยา")
	errSplitClassify  = problem.New(problem.Forbidden, "pharmacist_only", "ให้เภสัชกรที่มีเลขใบประกอบแยก เพราะการรวมนี้บอกว่าสินค้าเป็นยาอะไร")
	errCannotMake     = problem.New(problem.Conflict, "cannot_be_made", "ชื่อ หน่วย ราคา หรือประเภทยาที่บิลบอกใช้ไม่ได้ จึงสร้างสินค้าจากบิลนี้ไม่ได้")
	errIsThere        = problem.New(problem.Conflict, "product_exists", "สินค้านี้มีในทะเบียนแล้ว เปิดหน้าสินค้านั้นแล้วรวมที่นั่น")
	errNoMerge        = problem.New(problem.NotFound, "merge_not_found", "ไม่พบการรวมนี้")
	errUnitMerged     = problem.New(problem.Conflict, "unit_in_use", "มีสินค้าอื่นรวมอยู่กับหน่วยนี้ จึงเลิกใช้หรือแก้จำนวนไม่ได้ แยกตัวนั้นออกก่อน")
	errBaseUnitMerged = problem.New(problem.Conflict, "unit_in_use", "แก้ชื่อหน่วยไม่ได้ เพราะมีสินค้าอื่นรวมอยู่กับสินค้านี้ แยกตัวนั้นออกก่อน")
)

func (h handlers) MergeProduct(ctx context.Context, r catalogapi.MergeProductRequestObject) (catalogapi.MergeProductResponseObject, error) {
	done, refused, err := h.s.mergeProduct(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
	if refused.Code != "" { // a problem never says what somebody typed, such as the name of a product
		return catalogapi.MergeProduct409JSONResponse(refused), nil
	}
	return catalogapi.MergeProduct200JSONResponse(done), err
}

func (h handlers) SplitProduct(ctx context.Context, r catalogapi.SplitProductRequestObject) (catalogapi.SplitProductResponseObject, error) {
	return catalogapi.SplitProduct204Response{}, h.s.splitProduct(ctx, org.CallerOf(ctx).Actor, r.Id, r.Body.MergeId)
}

// Merging is the service that can merge products. hadLots reports whether any shop of the group ever had a lot of one, which the module of the stock knows.
func (s *Service) Merging(hadLots Moved) *Service {
	other := *s
	other.hadLots = hadLots
	return &other
}

// lockBoth locks a product as who changes it, and the main one as who counts in it, in the order of their numbers: so two merges never wait for each other.
func lockBoth(ctx context.Context, q *catalogdb.Queries, product, main int64) error {
	first, then := func() error { return q.LockProduct(ctx, product) }, func() error { return q.KeepProducts(ctx, []int64{main}) }
	if main < product {
		first, then = then, first
	}
	if err := first(); err != nil {
		return err
	}
	return then()
}

// needsClassifier: the merge would say what a drug, or what may be one, is, and no pharmacist said that of the main one. Or it would make something else of a
// herbal, which is looked at with the drugs that somebody takes.
func needsClassifier(its, main catalogdb.ReadToMergeRow) bool {
	isSame := func(class *string) bool {
		return class != nil && main.LegalClass != nil && *class == *main.LegalClass
	}
	is := func(kind string, one catalogdb.ReadToMergeRow) bool { return one.Kind != nil && *one.Kind == kind }
	isSameDrug := main.IsChecked && is(drugKind, main) && is(drugKind, its) && isSame(its.LegalClass) && (its.ClassSaid == nil || isSame(its.ClassSaid))
	return its.MayBeDrug && !isSameDrug || is("herbal", its) && !is("herbal", main)
}

// saysOther: the merge would say something else of a drug than what is known of it, by the rules of the form (changeProduct, ADR 0038). Or somebody changed what a
// pharmacist confirmed, and only a pharmacist ends that.
func (s *Service) saysOther(ctx context.Context, r db.Reader, its catalogdb.ReadToMergeRow, one, main product) (bool, error) {
	was, is := one.details, main.details
	if !isDrug(was) && !isDrug(is) {
		return false, nil
	} else if its.WasChecked && !its.IsChecked && (one.waits || !isDrug(was)) {
		return true, nil
	}
	in := func(d catalogapi.ProductDetails) catalogapi.ProductDetails {
		d.Kind, d.LegalClass, d.BaseUnit = nil, nil, "" // needsClassifier looks at the first two, and who merges says the unit
		return gated(d)
	}
	isKnown := was.IngredientsKnown != catalogapi.IngredientsUnknown
	if isKnown && !reflect.DeepEqual(in(was), in(is)) {
		return true, nil
	} else if reflect.DeepEqual(counted(was), counted(is)) || !isKnown && (!its.WasChecked || was.DosageForm == nil && was.BottleMl == nil) {
		return false, nil
	}
	return s.mayBeLimited(ctx, r, is)
}

// mergeDone is what a merge did, or what stops it: shops, as catalog.shops_not_ready gives them, or where a barcode is.
type mergeDone struct {
	isNowDrug bool
	shops     []int64
	at        *catalogapi.BarcodePlace
}

// merging is mergeProduct in a transaction. from: the bill from which it is made, and then the caller has said with audit.Do what it does. Nil: from none.
func (s *Service) merging(id int64, in catalogapi.ProductMerge, from *FromTill, did *mergeDone) func(context.Context, *db.Tx) error {
	return func(ctx context.Context, tx *db.Tx) error {
		*did = mergeDone{} // Write may run again
		who := tx.Actor()
		if err := org.LockRights(ctx, tx, org.EditGoods); err != nil {
			return err
		}
		isPharmacist, err := mayClassify(ctx, tx)
		if err != nil {
			return err
		}
		q := catalogdb.New(tx)
		if err := lockBoth(ctx, q, id, in.IntoId); err != nil {
			return err
		}
		its, err := q.ReadToMerge(ctx, id)
		if db.NoRow(err) {
			return errNoProduct
		} else if err != nil {
			return err
		}
		main, err := q.ReadToMerge(ctx, in.IntoId)
		if db.NoRow(err) {
			return errNoProduct
		} else if err != nil {
			return err
		}
		did.isNowDrug = !its.MayBeDrug && main.Kind != nil && *main.Kind == drugKind
		all, err := q.ListUnits(ctx, in.IntoId)
		if err != nil {
			return err
		}
		unit := slices.IndexFunc(all, func(u catalogdb.ListUnitsRow) bool { return u.ID == in.UnitId })
		switch {
		case its.IntoID != nil && *its.IntoID == in.IntoId && *its.IntoUnitID == in.UnitId:
			return nil // sent again, or somebody else said the same
		case its.IntoID != nil:
			return errMerged
		case its.Version != in.Version, main.Version != in.IntoVersion:
			return errChanged
		case !its.FromTill:
			return errNotFromTill
		case its.IsMain:
			return errIsMain
		case main.IntoID != nil:
			return errMainMerged
		case unit < 0:
			return errNoUnit
		case !main.CanBeSold:
			return errMainNotSold
		}
		if had, err := s.hadLots(ctx, tx, id); err != nil {
			return err
		} else if had {
			return errHadLots
		}
		if !its.MayBeDrug && !its.IsChecked { // since then somebody may have given it another name
			if its.MayBeDrug, err = s.namedLikeDrug(ctx, tx, catalogapi.ProductDetails{Kind: its.Kind, TradeName: *its.TillName}); err != nil {
				return err
			}
		}
		a, err := s.read(ctx, tx, who.Shop, id)
		if err != nil {
			return err
		}
		b, err := s.read(ctx, tx, who.Shop, in.IntoId)
		if err != nil {
			return err
		}
		needs, err := s.saysOther(ctx, tx, its, a, b)
		if err != nil {
			return err
		}
		if needs = needs || needsClassifier(its, main); needs && !isPharmacist {
			return errMergeClassify
		}
		if from != nil {
			isOther, err := from.isOfOtherDrug(ctx, tx, in.IntoId)
			if err != nil {
				return err
			} else if isOther && !isPharmacist {
				return errBarcodeOfDrug
			}
			needs = needs || isOther
		}
		needs = needs || isPharmacist && isDrug(b.details) && (did.isNowDrug || a.details.IngredientsKnown == catalogapi.IngredientsUnknown) // who may say so said what it is
		if names, err := q.ListUnitsWithBarcode(ctx, id); err != nil {
			return err
		} else if len(names) > 0 {
			did.at = &catalogapi.BarcodePlace{ProductId: id, TradeName: its.TradeName, Unit: names[0]}
			return errBarcodeOnUnit
		}
		if did.shops, err = q.ListShopsNotReady(ctx, catalogdb.ListShopsNotReadyParams{Product: id, Unit: in.UnitId}); err != nil {
			return err
		} else if len(did.shops) > 0 {
			return errMainNotReady
		}
		if from == nil {
			if err := audit.Do(ctx, tx, productMerged, ""); err != nil {
				return err
			}
		}
		if err := q.MergeProduct(ctx, catalogdb.MergeProductParams{Product: id, IntoProduct: in.IntoId, Unit: in.UnitId, Factor: all[unit].Factor, NeedsClassifier: needs, By: who.Staff}); err != nil {
			return err
		}
		// Not looked at: when it is split, it waits for that again.
		added, err := q.ReadTillProduct(ctx, catalogdb.ReadTillProductParams{Shop: who.Shop, Staff: who.Staff, Product: id})
		if err != nil || !added.MayConfirm {
			return err
		}
		return q.ConfirmBarcode(ctx, catalogdb.ConfirmBarcodeParams{ID: *added.BarcodeID, By: who.Staff})
	}
}

// mergeProduct says that a product from a till is the same thing as another one. With a code refused says more about the error.
func (s *Service) mergeProduct(ctx context.Context, who db.Actor, id int64, in catalogapi.ProductMerge) (done catalogapi.ProductMerged, refused catalogapi.MergeRefused, err error) {
	if id == in.IntoId {
		return done, refused, errSameProduct
	}
	var did mergeDone
	err = s.db.Write(ctx, who, s.merging(id, in, nil, &did))
	if did.at != nil {
		refused = catalogapi.MergeRefused{Code: errBarcodeOnUnit.Code, Message: errBarcodeOnUnit.Message, At: did.at}
	} else if len(did.shops) > 0 {
		refused.Code, refused.Message = errMainNotReady.Code, errMainNotReady.Message
		var readErr error // err stays what refuses it
		if refused.Shops, refused.IsElsewhere, readErr = s.NameShops(ctx, who, did.shops); readErr != nil {
			return done, catalogapi.MergeRefused{}, readErr
		}
	}
	return catalogapi.ProductMerged{IsNowDrug: did.isNowDrug}, refused, err
}

// NameShops names those that stop a merge. isElsewhere: also one that who may not enter.
func (s *Service) NameShops(ctx context.Context, who db.Actor, shops []int64) (names []string, isElsewhere bool, err error) {
	for _, shop := range shops {
		if shop == 0 {
			isElsewhere = true
		} else if err := s.db.Read(ctx, db.Actor{Shop: shop, Staff: who.Staff}, func(ctx context.Context, r db.Reader) error {
			its, err := org.PrintedOf(ctx, r)
			names = append(names, its.Name)
			return err
		}); err != nil {
			return nil, false, err
		}
	}
	return names, isElsewhere, nil
}

// Same is what somebody says that a product from a till is: so much of the main one as is in Unit.
type Same struct {
	Main, Unit int64
	Version    int32 // of the main one, as this person saw it
}

// MergeFromTill makes a product as AddFromTill does, without its barcode, and merges it with the rights and refusals of mergeProduct. When the barcode is that of another drug, only who may classify drugs may. shops: with the error, those that stop
// it, for NameShops. With any error the caller lets go of the transaction, and nothing is left. The caller has said with audit.Do what it does.
func (s *Service) MergeFromTill(ctx context.Context, tx *db.Tx, in FromTill, is Same) (isNowDrug bool, shops []int64, err error) {
	bare := in
	bare.Barcode = nil
	made, err := s.AddFromTill(ctx, tx, bare)
	if err != nil {
		return false, nil, err
	} else if made.Product == 0 {
		return false, nil, errCannotMake
	}
	seen := int32(0) // none has that, so one that was there is only found merged already
	if made.IsNew {
		seen = 1
	}
	var did mergeDone
	err = s.merging(made.Product, catalogapi.ProductMerge{Version: seen, IntoId: is.Main, IntoVersion: is.Version, UnitId: is.Unit}, &in, &did)(ctx, tx)
	if !made.IsNew && errors.Is(err, errChanged) {
		err = errIsThere
	}
	return did.isNowDrug, did.shops, err
}

// splitProduct ends one merge of a product. Whoever does it needs what who merged them needed, or used to say that it is a drug.
func (s *Service) splitProduct(ctx context.Context, who db.Actor, id, merge int64) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.EditGoods); err != nil {
			return err
		}
		isPharmacist, err := mayClassify(ctx, tx)
		if err != nil {
			return err
		}
		q := catalogdb.New(tx)
		its := catalogdb.ReadMergeParams{ID: merge, Product: id}
		was, err := q.ReadMerge(ctx, its)
		if db.NoRow(err) {
			return errNoMerge
		} else if err != nil {
			return err
		} else if err := lockBoth(ctx, q, id, was.IntoID); err != nil {
			return err
		}
		now, err := q.ReadMerge(ctx, its) // as it is with the locks
		if err != nil || now.IsUndone {
			return err
		} else if now.NeedsClassifier && !isPharmacist {
			return errSplitClassify
		} else if err := audit.Do(ctx, tx, productSplit, ""); err != nil {
			return err
		}
		return q.SplitProduct(ctx, catalogdb.SplitProductParams{ID: merge, By: who.Staff})
	})
}
