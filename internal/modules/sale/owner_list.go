package sale

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// reviewPages is of the last bill before it, as in billPages, and of nth and the topic of the last thing in that bill, as in ListReviews. No number of the thing itself is
// in it: those would tell how many are left out.
var reviewPages = regexp.MustCompile(`^([0-9.]+)\.([0-9]{1,9})\.([a-z_]{1,20})$`)

// overrideDoubts are the reasons with which nobody can say that who is named went past a gate: a PIN or a person that does not hold, or that nobody looked at. No
// answer tells which it is.
var overrideDoubts = []string{SoldAtWrong, CheckFailed, ApprovalUnreadable, ApprovalMissing, ApprovalPINWrong, ApprovalPINUnknown, ApprovalInPause, ApprovalOther, ApprovalTimeWrong, ApproverNoRight, ApproverChanged}

func (h handlers) ListForOwner(ctx context.Context, r saleapi.ListForOwnerRequestObject) (saleapi.ListForOwnerResponseObject, error) {
	out, err := h.s.ownerList(ctx, viewerOf(ctx), time.Now(), r.Params)
	if err != nil {
		return nil, err
	}
	return saleapi.ListForOwner200JSONResponse(out), nil
}

// ownerList reads one page of what the owner may look at in the shop of who (docs/design/02-flows-rules.md section 1). now is when they ask.
func (s *Service) ownerList(ctx context.Context, who viewer, now time.Time, p saleapi.ListForOwnerParams) (out saleapi.OwnerListPage, err error) {
	ask := saledb.ListReviewsParams{Shop: who.Shop, OnlyOf: who.asks().OnlyOf, Doubts: overrideDoubts, Staff: p.StaffId, Seller: p.SellerId, Most: onPage + 1}
	if p.Page != nil {
		at := reviewPages.FindStringSubmatch(*p.Page)
		if at == nil {
			return out, errBadPage
		}
		if ask.Before, ask.BeforeID, err = pageAfter(&at[1]); err != nil {
			return out, err
		}
		nth, _ := strconv.ParseInt(at[2], 10, 32) // the pattern lets through only what fits
		ask.BeforeNth, ask.BeforeTopic = int32(nth), at[3]
	}
	topics := []string{string(saleapi.Discount), string(saleapi.Override), string(saleapi.InDate), string(saleapi.NewProduct)}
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
			out.Next = new(fmt.Sprintf("%s.%d.%s", pageOf(last.CreatedAt.Time, last.SaleID), last.Nth, last.Topic))
		}
		sums, err := q.SumReviews(ctx, saledb.SumReviewsParams{Shop: who.Shop, OnlyOf: ask.OnlyOf, Doubts: overrideDoubts, Topics: topics, Since: ask.Since, Until: ask.Until})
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
				Line: one.Position, StaffId: one.StaffID, SellerId: one.SellerID, AmountSatang: one.Amount, ProductName: orNull(one.Name),
				ReceivedAt: one.CreatedAt.Time, IsUnproven: one.IsUnproven}
			names[one.StaffID], names[one.SellerID] = &out.Items[i].StaffName, &out.Items[i].SellerName
		}
		for i, one := range sums {
			out.People[i] = saleapi.OwnerListPerson{Topic: saleapi.OwnerListTopic(one.Topic), StaffId: one.StaffID, IsUnproven: one.IsUnproven, BillCount: one.Bills,
				IsAmountPartial: one.Unknown > 0 && one.Topic != string(saleapi.InDate) && one.Topic != string(saleapi.Override) && one.Topic != string(saleapi.NewProduct)} // which have none, or prices, which come to nothing together
			if one.Amount > 0 && one.Topic != string(saleapi.NewProduct) {
				out.People[i].AmountSatang = &one.Amount
			}
			names[one.StaffID] = &out.People[i].StaffName
		}
		if p.Page == nil { // once is enough, as it reads the bills of all these days
			if err := addAsked(ctx, r, ask, names, &out); err != nil {
				return err
			}
			if err := addShifts(ctx, r, ask, devices, names, &out); err != nil {
				return err
			}
			if err := addEnds(ctx, r, ask, &out); err != nil {
				return err
			}
			if err := addChosen(ctx, r, ask, &out); err != nil {
				return err
			}
		}
		return nameEach(ctx, r, names)
	})
	return out, err
}

// addAsked counts the bills with something for which who takes it is asked about their history, for each who sold them.
func addAsked(ctx context.Context, r db.Reader, ask saledb.ListReviewsParams, names map[*int64]**string, out *saleapi.OwnerListPage) error {
	q := saledb.New(r)
	products, err := q.ProductsSold(ctx, saledb.ProductsSoldParams{Shop: ask.Shop, OnlyOf: ask.OnlyOf, Since: ask.Since, Until: ask.Until})
	if err != nil {
		return err
	}
	if products, err = catalog.ToAskAbout(ctx, r, products); err != nil {
		return err
	}
	rows, err := q.SumAsked(ctx, saledb.SumAskedParams{Shop: ask.Shop, OnlyOf: ask.OnlyOf, Products: products, Since: ask.Since, Until: ask.Until})
	all := make([]saleapi.OwnerListAsked, len(rows))
	for i, one := range rows {
		all[i] = saleapi.OwnerListAsked{SellerId: one.SellerID, BillCount: one.Bills, NoneCount: one.NoneAsked, SomeCount: one.SomeAsked, UnknownCount: one.Unknown}
		names[one.SellerID] = &all[i].SellerName
	}
	out.Asked = &all
	return err
}

// addEnds tells who said that no receipt will bring in what was sold: that can hide that goods are gone.
func addEnds(ctx context.Context, r db.Reader, ask saledb.ListReviewsParams, out *saleapi.OwnerListPage) error {
	ends, count, err := stock.EndsBetween(ctx, r, ask.Since.Time, ask.Until.Time, ask.OnlyOf)
	out.BackorderEnds = &saleapi.OwnerListEnds{Count: count, Latest: make([]saleapi.BackorderEnd, len(ends))}
	for i, one := range ends {
		out.BackorderEnds.Latest[i] = saleapi.BackorderEnd(one)
	}
	return err
}

// addChosen tells who said that goods were of a lot although the program had something against it, as that it was over when they were sold.
func addChosen(ctx context.Context, r db.Reader, ask saledb.ListReviewsParams, out *saleapi.OwnerListPage) error {
	all, count, err := stock.ChosenBetween(ctx, r, ask.Since.Time, ask.Until.Time, ask.OnlyOf)
	out.LotChoices = &saleapi.OwnerListLotChoices{Count: count, Latest: make([]saleapi.LotChoice, len(all))}
	for i, one := range all {
		unfit := make([]saleapi.LotUnfit, len(one.Unfit))
		for n, why := range one.Unfit {
			unfit[n] = saleapi.LotUnfit(why)
		}
		out.LotChoices.Latest[i] = saleapi.LotChoice{Id: one.ID, At: one.At, StaffId: one.Staff, StaffName: one.StaffName, ProductId: one.Product, TradeName: one.TradeName, StrengthText: one.Strength, BaseUnit: one.BaseUnit,
			SoldAt: one.SoldAt, BoxExpiresOn: one.OnBox, LotNo: one.LotNo, ReceivedOn: one.ReceivedOn, RecordedOn: one.RecordedOn, Qty: one.Qty, UndoneQty: one.Undone, Unfit: unfit}
	}
	return err
}

func addShifts(ctx context.Context, r db.Reader, ask saledb.ListReviewsParams, devices map[int64]string, names map[*int64]**string, out *saleapi.OwnerListPage) error {
	rows, err := saledb.New(r).ShiftsByProgram(ctx, saledb.ShiftsByProgramParams{Shop: ask.Shop, OnlyOf: ask.OnlyOf, Since: ask.Since, Until: ask.Until, Most: onPage})
	all := make([]saleapi.OwnerListShift, len(rows))
	out.Shifts = &saleapi.OwnerListShifts{Latest: all}
	for i, one := range rows {
		all[i] = saleapi.OwnerListShift{Id: one.ID, DeviceId: one.DeviceID, DeviceName: devices[one.DeviceID], OpenedAt: when(one.HappenedAt), ReceivedAt: one.CreatedAt.Time, StaffId: one.StaffID, IsCounted: one.IsCounted}
		names[one.StaffID], out.Shifts.Count = &all[i].StaffName, one.Total
	}
	return err
}
