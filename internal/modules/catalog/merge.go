package catalog

import (
	"context"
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
	errMergeClassify  = problem.New(problem.Forbidden, "pharmacist_only", "ให้เภสัชกรที่มีเลขใบประกอบทำ เพราะสินค้านี้เป็นยา อาจเป็นยา หรือเป็นสมุนไพร และอีกตัวไม่ใช่ยาประเภทเดียวกันที่เภสัชกรยืนยันแล้ว หรือไม่ใช่สมุนไพร")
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

// mergeProduct says that a product from a till is the same thing as another one. With a code refused says more about the error.
func (s *Service) mergeProduct(ctx context.Context, who db.Actor, id int64, in catalogapi.ProductMerge) (done catalogapi.ProductMerged, refused catalogapi.MergeRefused, err error) {
	if id == in.IntoId {
		return done, refused, errSameProduct
	}
	var shops []int64
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		shops, refused = nil, catalogapi.MergeRefused{} // Write may run again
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
		done.IsNowDrug = !its.MayBeDrug && main.MayBeDrug
		isMain, err := q.IsMain(ctx, catalogdb.IsMainParams{ID: id})
		if err != nil {
			return err
		}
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
		case isMain:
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
		needs := needsClassifier(its, main)
		if needs && !isPharmacist {
			return errMergeClassify
		}
		if at, err := barcodeOnUnit(ctx, q, who.Shop, id); err != nil {
			return err
		} else if at != "" {
			refused.At = &catalogapi.BarcodePlace{ProductId: id, TradeName: its.TradeName, Unit: at}
			return errBarcodeOnUnit
		}
		if shops, err = q.ListShopsNotReady(ctx, catalogdb.ListShopsNotReadyParams{Product: id, Unit: in.UnitId}); err != nil {
			return err
		} else if len(shops) > 0 {
			return errMainNotReady
		}
		if err := audit.Do(ctx, tx, productMerged, ""); err != nil {
			return err
		}
		if err := q.MergeProduct(ctx, catalogdb.MergeProductParams{Product: id, IntoProduct: in.IntoId, Unit: in.UnitId, Factor: all[unit].Factor, NeedsClassifier: needs, By: who.Staff}); err != nil {
			return err
		}
		// Not looked at: when it is split, it waits for that again.
		from, err := q.ReadTillProduct(ctx, catalogdb.ReadTillProductParams{Shop: who.Shop, Staff: who.Staff, Product: id})
		if err != nil || !from.MayConfirm {
			return err
		}
		return q.ConfirmBarcode(ctx, catalogdb.ConfirmBarcodeParams{ID: *from.BarcodeID, By: who.Staff})
	})
	for _, shop := range shops {
		if shop == 0 {
			refused.IsElsewhere = true
		} else if readErr := s.db.Read(ctx, db.Actor{Shop: shop, Staff: who.Staff}, func(ctx context.Context, r db.Reader) error {
			its, err := org.PrintedOf(ctx, r)
			refused.Shops = append(refused.Shops, its.Name)
			return err
		}); readErr != nil {
			return done, catalogapi.MergeRefused{}, readErr
		}
	}
	if refused.At != nil {
		refused.Code, refused.Message = errBarcodeOnUnit.Code, errBarcodeOnUnit.Message
	} else if len(shops) > 0 {
		refused.Code, refused.Message = errMainNotReady.Code, errMainNotReady.Message
	}
	return done, refused, err
}

// barcodeOnUnit is what a unit of a product is called that has a barcode and is not the base unit: nobody says how much of the main one that is. "": none.
func barcodeOnUnit(ctx context.Context, q *catalogdb.Queries, shop, product int64) (string, error) {
	units, err := q.ListUnits(ctx, product)
	if err != nil {
		return "", err
	}
	barcodes, err := q.ListBarcodes(ctx, catalogdb.ListBarcodesParams{Shop: shop, Product: product})
	for _, u := range units {
		if !u.IsBase && slices.ContainsFunc(barcodes, func(b catalogdb.ListBarcodesRow) bool { return b.ProductUnitID == u.ID && !b.IsRemoved }) {
			return u.Name, err
		}
	}
	return "", err
}

// splitProduct ends one merge of a product. Whoever does it needs what who merged them needed.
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
			return errMergeClassify
		} else if err := audit.Do(ctx, tx, productSplit, ""); err != nil {
			return err
		}
		return q.SplitProduct(ctx, catalogdb.SplitProductParams{ID: merge, By: who.Staff})
	})
}
