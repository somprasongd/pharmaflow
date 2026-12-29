package sale

import (
	"context"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func (h handlers) ListForOwner(ctx context.Context, r saleapi.ListForOwnerRequestObject) (saleapi.ListForOwnerResponseObject, error) {
	out, err := h.s.ownerList(ctx, viewerOf(ctx), time.Now(), r.Params)
	if err != nil {
		return nil, err
	}
	return saleapi.ListForOwner200JSONResponse(out), nil
}

// ownerList reads one page of what the owner may look at in the shop of who (docs/design/02-flows-rules.md section 1). now is when they ask.
func (s *Service) ownerList(ctx context.Context, who viewer, now time.Time, p saleapi.ListForOwnerParams) (out saleapi.OwnerListPage, err error) {
	ask := saledb.ListReviewsParams{Shop: who.Shop, OnlyOf: who.asks().OnlyOf, Staff: p.StaffId, Seller: p.SellerId, Most: onPage + 1}
	if ask.Before, ask.BeforeID, err = pageAfter(p.Page); err != nil {
		return out, err
	}
	first, last, err := daysOf(now, typed(p.From), typed(p.To))
	if err != nil {
		return out, err
	}
	ask.Since.Time, ask.Since.Valid, ask.Until.Time, ask.Until.Valid = first, true, last.AddDate(0, 0, 1), true
	out.From, out.To = first.Format(time.DateOnly), last.Format(time.DateOnly)
	err = s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) error {
		if err := db.PlanEachTime(ctx, r); err != nil {
			return err
		}
		q := saledb.New(r)
		rows, err := q.ListReviews(ctx, ask)
		if err != nil {
			return err
		}
		if len(rows) > onPage {
			rows = rows[:onPage]
			out.Next = new(pageOf(rows[onPage-1].ListedAt.Time, rows[onPage-1].ID))
		}
		sums, err := q.SumReviews(ctx, saledb.SumReviewsParams{Shop: who.Shop, OnlyOf: ask.OnlyOf, Topic: string(saleapi.Discount), Since: ask.Since, Until: ask.Until})
		if err != nil {
			return err
		}
		devices, err := org.DeviceNames(ctx, r)
		if err != nil {
			return err
		}
		out.Items, out.People = make([]saleapi.OwnerListItem, len(rows)), make([]saleapi.OwnerListPerson, len(sums))
		names := map[*int64]**string{}
		for i, one := range rows {
			out.Items[i] = saleapi.OwnerListItem{Topic: saleapi.OwnerListItemTopic(one.Topic), BillId: one.SaleID, No: orNull(one.BillNo), SoldAt: when(one.SoldAt), DeviceId: one.DeviceID, DeviceName: devices[one.DeviceID],
				Line: one.Position, StaffId: one.StaffID, SellerId: one.SellerID, AmountSatang: one.Amount,
				ReceivedAt: one.CreatedAt.Time, IsUnproven: one.StaffID != nil && (one.SellerID == nil || *one.StaffID != *one.SellerID)}
			names[one.StaffID], names[one.SellerID] = &out.Items[i].StaffName, &out.Items[i].SellerName
		}
		for i, one := range sums {
			out.People[i] = saleapi.OwnerListPerson{StaffId: one.StaffID, IsUnproven: one.Unproven, BillCount: one.Bills, IsAmountPartial: one.Unknown > 0}
			if one.Amount > 0 {
				out.People[i].AmountSatang = &one.Amount
			}
			names[one.StaffID] = &out.People[i].StaffName
		}
		return nameEach(ctx, r, names)
	})
	return out, err
}
