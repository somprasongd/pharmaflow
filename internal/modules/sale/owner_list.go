package sale

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// reviewPages is of the last bill before it, as in billPages, and of the line and the topic of the last thing in that bill. No number of the thing itself is
// in it: those would tell how many are left out.
var reviewPages = regexp.MustCompile(`^([0-9.]+)\.([0-9]{1,9})\.([a-z_]{1,20})$`)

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
	if p.Page != nil {
		at := reviewPages.FindStringSubmatch(*p.Page)
		if at == nil {
			return out, errBadPage
		}
		if ask.Before, ask.BeforeID, err = pageAfter(&at[1]); err != nil {
			return out, err
		}
		line, _ := strconv.ParseInt(at[2], 10, 32) // the pattern lets through only what fits
		ask.BeforeLine, ask.BeforeTopic = int32(line), at[3]
	}
	topics := []string{string(saleapi.Discount), string(saleapi.InDate)}
	if who.seesCosts {
		topics = append(topics, string(saleapi.BelowCost))
	}
	if ask.Topics = topics; p.Topic != nil {
		if !p.Topic.Valid() {
			return out, problem.Wrong(problem.Field{Name: "topic", Message: "ไม่มีเรื่องนี้"})
		}
		ask.Topics = slices.DeleteFunc(slices.Clone(topics), func(one string) bool { return one != string(*p.Topic) }) // none for who may not know of it, as when there is nothing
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
			last := rows[onPage-1]
			var line int32 // 0: the whole bill
			if last.Position != nil {
				line = *last.Position
			}
			out.Next = new(fmt.Sprintf("%s.%d.%s", pageOf(last.CreatedAt.Time, last.SaleID), line, last.Topic))
		}
		sums, err := q.SumReviews(ctx, saledb.SumReviewsParams{Shop: who.Shop, OnlyOf: ask.OnlyOf, Topics: topics, Since: ask.Since, Until: ask.Until})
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
			out.Items[i] = saleapi.OwnerListItem{Topic: saleapi.OwnerListTopic(one.Topic), BillId: one.SaleID, No: orNull(one.BillNo), SoldAt: when(one.SoldAt), DeviceId: one.DeviceID, DeviceName: devices[one.DeviceID],
				Line: one.Position, StaffId: one.StaffID, SellerId: one.SellerID, AmountSatang: one.Amount,
				ReceivedAt: one.CreatedAt.Time, IsUnproven: one.StaffID != nil && (one.SellerID == nil || *one.StaffID != *one.SellerID)}
			names[one.StaffID], names[one.SellerID] = &out.Items[i].StaffName, &out.Items[i].SellerName
		}
		for i, one := range sums {
			out.People[i] = saleapi.OwnerListPerson{Topic: saleapi.OwnerListTopic(one.Topic), StaffId: one.StaffID, IsUnproven: one.Unproven, BillCount: one.Bills, IsAmountPartial: one.Unknown > 0 && one.Topic != string(saleapi.InDate)} // which has none
			if one.Amount > 0 {
				out.People[i].AmountSatang = &one.Amount
			}
			names[one.StaffID] = &out.People[i].StaffName
		}
		return nameEach(ctx, r, names)
	})
	return out, err
}
