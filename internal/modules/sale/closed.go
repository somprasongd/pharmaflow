package sale

import (
	"context"
	"regexp"
	"strconv"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// closedPages is of the last closing before it.
var closedPages = regexp.MustCompile(`^[0-9]{1,18}$`)

// ListClosedBillQueue asks for the second right here, as the contract names only one.
func (h handlers) ListClosedBillQueue(ctx context.Context, r saleapi.ListClosedBillQueueRequestObject) (saleapi.ListClosedBillQueueResponseObject, error) {
	out, err := h.s.closed(ctx, viewerOf(ctx), r.Params)
	if err != nil {
		return nil, err
	}
	return saleapi.ListClosedBillQueue200JSONResponse(out), nil
}

// closed reads one page of what people closed in the shop of who, with what they typed. That may say something about costs, or about a bill of somebody else.
func (s *Service) closed(ctx context.Context, who viewer, p saleapi.ListClosedBillQueueParams) (out saleapi.BillQueueClosedPage, err error) {
	if !who.seesCosts {
		return out, org.ErrForbidden
	} else if who.onlyOwn {
		return out, errOwnClosings
	}
	ask := saledb.ListClosingsParams{Shop: who.Shop, Most: onPage + 1, MostRead: mostRead}
	if p.Party != nil {
		if !p.Party.Valid() {
			return out, problem.Wrong(problem.Field{Name: "party", Message: "กรองแบบนี้ไม่ได้"})
		}
		ask.Party = string(*p.Party)
	}
	if p.Page != nil {
		if !closedPages.MatchString(*p.Page) {
			return out, errBadPage
		}
		before, _ := strconv.ParseInt(*p.Page, 10, 64) // the pattern lets through only what fits
		ask.Before = &before
	}
	err = s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) error {
		rows, err := saledb.New(r).ListClosings(ctx, ask)
		if err != nil {
			return err
		}
		if len(rows) > onPage {
			rows = rows[:onPage]
			out.Next = new(strconv.FormatInt(rows[onPage-1].ID, 10))
		}
		people := make([]int64, len(rows))
		for i, row := range rows {
			people[i] = row.CreatedBy
		}
		names, err := org.NamesHere(ctx, r, people)
		out.Closings = make([]saleapi.BillQueueClosed, len(rows))
		for i, row := range rows {
			one := saleapi.BillQueueClosed{Id: row.ID, At: row.CreatedAt.Time, IsByParty: row.IsByParty, Reason: row.Reason, No: orNull(row.BillNo), Whys: row.Whys}
			if name, isKnown := names[row.CreatedBy]; isKnown {
				one.By = &name
			}
			if row.Bill > 0 {
				one.BillId = &row.Bill
			} else {
				var sent saleapi.BillQueueKept
				glance(row.Body, &sent)
				one.No = sent.No
			}
			out.Closings[i] = one
		}
		return err
	})
	return out, err
}
