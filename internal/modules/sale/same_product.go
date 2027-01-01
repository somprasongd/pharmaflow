package sale

import (
	"context"
	"encoding/json"
	"errors"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const lineMerged = "product.merged_from_bill"

var (
	errNoLine         = problem.New(problem.NotFound, "line_not_found", "ไม่พบรายการนี้ในบิล")
	errBillUnreadable = problem.New(problem.Conflict, "bill_unreadable", "อ่านบิลนี้ไม่ได้ จึงไม่ทราบว่าเครื่องเพิ่มสินค้าอะไร")
	errLineHasProduct = problem.New(problem.Conflict, "line_has_product", "รายการนี้มีสินค้าในทะเบียนอยู่แล้ว ถ้าเป็นของเดียวกับสินค้าอื่น ให้รวมที่หน้าสินค้า")
	errNotAdded       = problem.New(problem.Conflict, "not_added", "รายการนี้ไม่ใช่สินค้าที่เครื่องเพิ่มเองตอนขาย")
)

// unmade is what b says of the product of a line that its device added, when the line was recorded without one. Nil: it is no such line. l: the line as it was recorded.
func (b Bill) unmade(line int, l saledb.BillLinesRow) *catalog.FromTill {
	if l.ProductID != nil || line >= len(b.Lines) || b.Lines[line].Product != 0 || b.Lines[line].Unit != 0 { // of two products it is neither, as in addProducts
		return nil
	}
	p := b.newOf(line)
	if p == nil {
		return nil
	}
	in := p.asSaid(idOf(p.ID), l.CreatedAt.Time, func(who int64) bool { return slices.Contains(l.Parties, who) }) // else that number is of somebody else since a restore
	return &in
}

// tellUnmade says of these lines what became of their products. b: the bill, as its device sent it.
func (s *Service) tellUnmade(ctx context.Context, r db.Reader, device int64, b Bill, unmade map[int]catalog.FromTill, lines []saleapi.BillLine) error {
	for i, in := range unmade {
		out := &saleapi.BillAddedProduct{NextWhys: []string{}}
		in.Device = device
		its, err := catalog.FindFromTill(ctx, r, in)
		if err != nil {
			return err
		} else if its == nil {
			if out.CanMerge, out.IsBarcodeOfDrug, err = s.products.CanMake(ctx, r, in); err != nil {
				return err
			}
			if l := b.Lines[i]; out.CanMerge && (l.Name != in.Name || l.UnitName != in.Unit || l.Normal != nil && *l.Normal != int64(l.Qty)*in.Satang) {
				out.MakesOther = &saleapi.BillMadeProduct{TradeName: in.Name, UnitName: in.Unit, PriceSatang: in.Satang}
			}
		} else {
			if out.ProductId = &its.Product; its.Main != nil {
				out.MergedInto = &saleapi.BillMainProduct{ProductId: its.Main.Product, TradeName: its.MainName, UnitName: its.InUnit, Factor: its.Main.Factor}
			}
			for _, why := range its.Whys {
				if newWhys[why] != "" {
					out.NextWhys = append(out.NextWhys, newWhys[why])
				}
			}
			if in.Drug != nil && !its.WasChecked {
				out.NextWhys = append(out.NextWhys, NewClassNoRight, NewClassUnproven)
			}
		}
		lines[i].Check.AddedProduct = out
	}
	return nil
}

func (h handlers) MergeBillLine(ctx context.Context, r saleapi.MergeBillLineRequestObject) (saleapi.MergeBillLineResponseObject, error) {
	who := org.CallerOf(ctx).Actor
	isNowDrug, shops, err := h.s.mergeLine(ctx, who, r.Id, r.Line, *r.Body)
	why, isWhy := errors.AsType[*problem.Problem](err)
	if len(shops) == 0 || !isWhy {
		return saleapi.MergeBillLine200JSONResponse{IsNowDrug: isNowDrug}, err
	}
	refused := saleapi.MergeRefused{Code: why.Code, Message: why.Message}
	refused.Shops, refused.IsElsewhere, err = h.s.products.NameShops(ctx, who, shops)
	return saleapi.MergeBillLine409JSONResponse(refused), err
}

// mergeLine makes the product that a device added and a line of a bill sells, and merges it. All that is about that product comes from the bill. shops: as catalog.MergeFromTill
// gives them. Locks: the caller, and then what the bills of that device lock for the product.
func (s *Service) mergeLine(ctx context.Context, who db.Actor, bill int64, line int32, in saleapi.BillLineMerge) (isNowDrug bool, shops []int64, err error) {
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		shops = nil // Write may run again
		if err := org.LockRights(ctx, tx, org.EditGoods); err != nil {
			return err
		}
		everyone, err := org.Everyone(ctx, tx) // now that nobody can change what the caller may see
		if err != nil {
			return err
		}
		me := everyone[who.Staff]
		if !me.SeesBills() {
			return org.ErrForbidden
		}
		its, _, err := viewing(me).find(ctx, tx, bill)
		if err != nil {
			return err
		}
		rows, err := saledb.New(tx).BillLines(ctx, saledb.BillLinesParams{Shop: who.Shop, Sale: bill})
		if err != nil {
			return err
		}
		if line < 1 || int(line) > len(rows) {
			return errNoLine
		}
		l := rows[line-1]
		var said Bill
		if json.Unmarshal(rows[0].Content, &said) != nil || len(said.Lines) != len(rows) {
			return errBillUnreadable
		} else if l.ProductID != nil {
			return errLineHasProduct
		}
		sold := said.unmade(int(line)-1, l)
		if sold == nil {
			return errNotAdded
		}
		if err := audit.Do(ctx, tx, lineMerged, ""); err != nil {
			return err
		}
		sold.Device, sold.Line = its.DeviceId, new(refOf(l.ID))
		isNowDrug, shops, err = s.products.MergeFromTill(ctx, tx, *sold, catalog.Same{Main: in.IntoId, Unit: in.UnitId, Version: in.IntoVersion})
		return err
	})
	return isNowDrug, shops, err
}
