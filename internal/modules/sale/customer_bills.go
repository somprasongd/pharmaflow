package sale

import (
	"cmp"
	"context"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/customer"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Whom a bill is for (test/scenarios/CUS-02.md). A bill has only the key of a file, and nothing that shows what was sold shows that. Who looks for the bills of a
// customer learns their numbers, days and amounts, as a name next to a drug is health data (docs/design/04-legal.md section 5).

const customerBillsSeen = "customer.bills_seen"

// isKey: it is a UUID as everybody writes one. idOf alone takes other forms too.
func isKey(text string) bool { return strings.EqualFold(idOf(text).String(), text) && text != "" }

// readCustomer gives the key, or an empty text when what was said is none.
func readCustomer(said []json.RawMessage) (key string) {
	if len(said) != 1 || json.Unmarshal(said[0], &key) != nil || !isKey(key) {
		return ""
	}
	return key
}

// keepCustomers writes whom a new bill is for. It looks for no file: that may still come.
func keepCustomers(ctx context.Context, tx *db.Tx, bill int64, b Bill) error {
	for role, key := range map[string]*string{"patient": b.Customer, "buyer": b.BuyerCustomer} {
		if key == nil || !isKey(*key) {
			continue
		}
		if err := saledb.New(tx).AddBillCustomer(ctx, saledb.AddBillCustomerParams{Sale: bill, Role: role, Key: idOf(*key)}); err != nil {
			return err
		}
	}
	return nil
}

func (h handlers) ListCustomerBills(ctx context.Context, r saleapi.ListCustomerBillsRequestObject) (saleapi.ListCustomerBillsResponseObject, error) {
	out, err := h.s.customerBills(ctx, org.CallerOf(ctx).Actor, pgtype.UUID{Bytes: r.Key, Valid: true}, r.Params.Page)
	if err != nil {
		return nil, err
	}
	return saleapi.ListCustomerBills200JSONResponse(out), nil
}

// inShops reads in each shop of the legal entity where who may see both bills and customers, each on its own, with what who may do there. ask has the shop, all
// keys of this customer, and only the bills of who when they see no others. files are those of the customer, as the first read finds them.
func (s *Service) inShops(ctx context.Context, who db.Actor, key pgtype.UUID, read func(ctx context.Context, q *saledb.Queries, shop string, ask saledb.CountCustomerBillsParams) error) (files customer.Files, maySee bool, err error) {
	shops, err := s.db.ShopsOf(ctx, who.Staff)
	if err != nil {
		return files, false, err
	}
	shops = append([]int64{who.Shop}, slices.DeleteFunc(shops, func(shop int64) bool { return shop == who.Shop })...)
	entity := int64(0)
	for i, shop := range shops {
		if err := s.db.Read(ctx, db.Actor{Shop: shop, Staff: who.Staff}, func(ctx context.Context, r db.Reader) error {
			me, its, err := org.CallerNow(ctx, r)
			if err == nil && i == 0 {
				entity = its.LegalEntity
				files, err = customer.FilesOf(ctx, r, key)
			}
			if err != nil || its.LegalEntity != entity || !me.SeesBills() || !me.May(org.ViewCustomers) {
				return err
			}
			maySee = true
			ask := saledb.CountCustomerBillsParams{Shop: shop, Keys: files.Keys}
			if me.OwnBillsOnly {
				ask.OnlyOf = &who.Staff
			}
			return read(ctx, saledb.New(r), its.Name, ask)
		}); err != nil {
			return files, false, err
		}
	}
	return files, maySee, nil
}

// CountCustomerBills is for the module of the customers (customer.Bills).
func (s *Service) CountCustomerBills(ctx context.Context, who db.Actor, key pgtype.UUID, since time.Time) (*int64, error) {
	all := int64(0)
	_, maySee, err := s.inShops(ctx, who, key, func(ctx context.Context, q *saledb.Queries, _ string, ask saledb.CountCustomerBillsParams) error {
		if !since.IsZero() {
			ask.Keys, ask.Since = []pgtype.UUID{key}, pgtype.Timestamptz{Time: since, Valid: true}
		}
		n, err := q.CountCustomerBills(ctx, ask)
		all += n
		return err
	})
	if err != nil || !maySee {
		return nil, err
	}
	return &all, nil
}

// customerBills reads one page of the bills of one customer, of all files that were merged into one. That somebody looked is saved before anybody gets an answer.
func (s *Service) customerBills(ctx context.Context, who db.Actor, key pgtype.UUID, page *string) (out saleapi.CustomerBillPage, err error) {
	before, beforeID, err := pageAfter(page)
	if err != nil {
		return out, err
	}
	all := []saleapi.CustomerBill{}
	files, maySee, err := s.inShops(ctx, who, key, func(ctx context.Context, q *saledb.Queries, shop string, ask saledb.CountCustomerBillsParams) error {
		rows, err := q.ListCustomerBills(ctx, saledb.ListCustomerBillsParams{Shop: ask.Shop, Keys: ask.Keys, OnlyOf: ask.OnlyOf, Before: before, BeforeID: beforeID, Most: onPage + 1})
		for _, b := range rows {
			all = append(all, saleapi.CustomerBill{BillId: b.ID, No: orNull(b.BillNo), ListedAt: b.ListedAt.Time, SoldAt: when(b.SoldAt), TotalSatang: b.Total, ShopId: ask.Shop, ShopName: shop})
		}
		return err
	})
	if err != nil {
		return out, err
	} else if !maySee {
		return out, org.ErrForbidden
	}
	slices.SortFunc(all, func(a, b saleapi.CustomerBill) int {
		return cmp.Or(b.ListedAt.Compare(a.ListedAt), cmp.Compare(b.BillId, a.BillId))
	})
	if len(all) > onPage {
		all = all[:onPage]
		out.Next = new(pageOf(all[onPage-1].ListedAt, all[onPage-1].BillId))
	}
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ViewCustomers); err != nil {
			return err
		}
		if len(files.IDs) == 0 {
			return audit.Event(ctx, tx, customerBillsSeen, "", audit.Row{})
		}
		for _, id := range files.IDs {
			if err := audit.Event(ctx, tx, customerBillsSeen, "", audit.Row{Table: "customer.customer", ID: id}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return saleapi.CustomerBillPage{}, err
	}
	out.HasFile, out.Bills = len(files.IDs) > 0, all
	if files.Keys[0] != key {
		out.MainKey = new(uuid.UUID(files.Keys[0].Bytes))
	}
	return out, nil
}
