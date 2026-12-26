package purchase

import (
	"context"
	"fmt"
	"reflect"
	"strconv"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchasedb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	onPage    = 50
	mostWords = 10
	mostDays  = 365
)

var errChanged = problem.New(problem.Conflict, "changed", "มีคนแก้ข้อมูลนี้ไปก่อน โหลดใหม่แล้วแก้อีกครั้ง")

func detailsOf(row purchasedb.ReadSupplierRow) purchaseapi.SupplierDetails {
	return purchaseapi.SupplierDetails{Name: row.Name, TaxId: row.TaxID, Phone: row.Phone, Contact: row.Contact, Address: row.Address,
		FdaPartnerType: row.FdaPartnerType, FdaPartnerCode: row.FdaPartnerCode}
}

func read(ctx context.Context, q *purchasedb.Queries, id int64) (purchasedb.ReadSupplierRow, error) {
	row, err := q.ReadSupplier(ctx, id)
	if db.NoRow(err) {
		err = ErrNoSupplier
	}
	return row, err
}

func (s *Service) supplier(ctx context.Context, who db.Actor, id int64) (out purchaseapi.Supplier, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := purchasedb.New(r)
		row, err := read(ctx, q, id)
		if err != nil {
			return err
		}
		licenses, err := q.ListLicenses(ctx, id)
		if err != nil {
			return err
		}
		out = purchaseapi.Supplier{Id: id, Version: row.Version, Details: detailsOf(row), CreditDays: row.CreditDays, IsRetired: row.IsRetired,
			LicenseStatus: purchaseapi.LicenseStatus(row.LicenseStatus), Licenses: []purchaseapi.SupplierLicense{}}
		for _, l := range licenses {
			one := purchaseapi.SupplierLicense{Id: l.ID, LicenseNo: l.LicenseNo, IsExpired: l.IsExpired, IsRetired: l.IsRetired}
			if l.ExpiresOn != "" {
				one.ExpiresOn = &l.ExpiresOn
			}
			out.Licenses = append(out.Licenses, one)
		}
		return nil
	})
	return out, err
}

func (s *Service) suppliers(ctx context.Context, who db.Actor, p purchaseapi.ListSuppliersParams) (out purchaseapi.SupplierPage, err error) {
	ask := purchasedb.ListSuppliersParams{Words: []string{}, Statuses: []string{}, Retired: p.Retired != nil && *p.Retired, Most: onPage + 1}
	var wrong []problem.Field
	if typed, ok := org.Detail(p.Q, 100); !ok || typed == nil && p.Q != nil && strings.TrimSpace(*p.Q) != "" { // only a dash
		wrong = append(wrong, problem.Field{Name: "q", Message: "พิมพ์คำค้นที่มีตัวอักษรหรือตัวเลข ไม่เกิน 100 ตัวอักษร"})
	} else if typed != nil {
		if ask.Words = strings.Fields(*typed); len(ask.Words) > mostWords {
			wrong = append(wrong, problem.Field{Name: "q", Message: fmt.Sprintf("ค้นได้ครั้งละไม่เกิน %d คำ", mostWords)})
		}
	}
	if p.License != nil {
		known, ok := statuses[*p.License]
		if ask.Statuses = known; !ok {
			wrong = append(wrong, problem.Field{Name: "license", Message: "ไม่รู้จักตัวกรองนี้"})
		}
	}
	noPage := problem.Field{Name: "page", Message: "เปิดหน้านี้ไม่ได้ เริ่มดูใหม่ตั้งแต่หน้าแรก"}
	if p.Page != nil {
		after, err := strconv.ParseInt(*p.Page, 10, 64)
		if ask.After = &after; err != nil {
			wrong = append(wrong, noPage)
		}
	}
	if len(wrong) > 0 {
		return out, problem.Wrong(wrong...)
	}
	var rows []purchasedb.ListSuppliersRow
	if err := s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) (err error) {
		q := purchasedb.New(r)
		if ask.After != nil {
			if _, err := q.ReadSupplier(ctx, *ask.After); db.NoRow(err) {
				return problem.Wrong(noPage)
			} else if err != nil {
				return err
			}
		}
		rows, err = q.ListSuppliers(ctx, ask)
		return err
	}); err != nil {
		return out, err
	}
	if len(rows) > onPage {
		rows = rows[:onPage]
		out.Next = new(strconv.FormatInt(rows[onPage-1].ID, 10))
	}
	out.Suppliers = []purchaseapi.SupplierInList{}
	for _, row := range rows {
		out.Suppliers = append(out.Suppliers, purchaseapi.SupplierInList{Id: row.ID, Name: row.Name, TaxId: row.TaxID, Phone: row.Phone, CreditDays: row.CreditDays,
			IsRetired: row.IsRetired, LicenseStatus: purchaseapi.LicenseStatus(row.LicenseStatus)})
	}
	return out, nil
}

// addSupplier gives the one that has the name when there is one. The database decides that, so two devices that add it at
// the same moment get the same one.
func (s *Service) addSupplier(ctx context.Context, who db.Actor, d purchaseapi.SupplierDetails) (out purchaseapi.SupplierAdded, err error) {
	if err := clean(&d, ""); err != nil {
		return out, err
	}
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ReceiveGoods); err != nil {
			return err
		}
		if err := audit.Do(ctx, tx, supplierAdded, ""); err != nil {
			return err
		}
		q := purchasedb.New(tx)
		id, err := q.AddSupplier(ctx, purchasedb.AddSupplierParams{Name: d.Name, TaxID: d.TaxId, Phone: d.Phone, Contact: d.Contact, Address: d.Address,
			FdaPartnerType: d.FdaPartnerType, FdaPartnerCode: d.FdaPartnerCode, By: who.Staff})
		if out = (purchaseapi.SupplierAdded{Id: id, IsNew: true}); !db.NoRow(err) {
			return err
		}
		there, err := q.FindSupplier(ctx, d.Name)
		out = purchaseapi.SupplierAdded{Id: there.ID, IsRetired: there.IsRetired}
		return err
	})
	return out, err
}

func (s *Service) changeSupplier(ctx context.Context, who db.Actor, id int64, version int32, d purchaseapi.SupplierDetails) error {
	if err := clean(&d, "details."); err != nil {
		return err
	}
	err := s.change(ctx, who, org.ReceiveGoods, id, supplierChanged, func(ctx context.Context, q *purchasedb.Queries, now purchasedb.ReadSupplierRow) (func() error, error) {
		if reflect.DeepEqual(detailsOf(now), d) { // also sent again, because the first answer was lost
			return nil, nil
		} else if version != now.Version {
			return nil, errChanged
		}
		return func() error {
			return q.SaveSupplier(ctx, purchasedb.SaveSupplierParams{ID: id, Name: d.Name, TaxID: d.TaxId, Phone: d.Phone, Contact: d.Contact, Address: d.Address,
				FdaPartnerType: d.FdaPartnerType, FdaPartnerCode: d.FdaPartnerCode, By: who.Staff})
		}, nil
	})
	if db.Violated(err) == "supplier_name_once" {
		return problem.Wrong(problem.Field{Name: "details.name", Message: "มีผู้ขายชื่อนี้แล้ว รวมที่เลิกใช้"})
	}
	return err
}

// changeCreditDays is for who pays: they answer for when the money goes out. Who receives goods writes the due date of
// each bill, and need not change what the shop agreed on.
func (s *Service) changeCreditDays(ctx context.Context, who db.Actor, id int64, version int32, days *int32) error {
	if days != nil && (*days < 0 || *days > mostDays) {
		return problem.Wrong(problem.Field{Name: "creditDays", Message: fmt.Sprintf("ใส่จำนวนวัน 0 ถึง %d หรือเว้นว่างถ้าไม่ทราบ", mostDays)})
	}
	return s.change(ctx, who, org.PaySuppliers, id, creditChanged, func(ctx context.Context, q *purchasedb.Queries, now purchasedb.ReadSupplierRow) (func() error, error) {
		if reflect.DeepEqual(now.CreditDays, days) {
			return nil, nil
		} else if version != now.Version {
			return nil, errChanged
		}
		return func() error {
			return q.SaveCreditDays(ctx, purchasedb.SaveCreditDaysParams{ID: id, CreditDays: days, By: who.Staff})
		}, nil
	})
}

func (s *Service) retire(ctx context.Context, who db.Actor, id int64, retire bool) error {
	action := supplierResumed
	if retire {
		action = supplierRetired
	}
	return s.change(ctx, who, org.ReceiveGoods, id, action, func(ctx context.Context, q *purchasedb.Queries, now purchasedb.ReadSupplierRow) (func() error, error) {
		if now.IsRetired == retire {
			return nil, nil
		}
		return func() error {
			return q.RetireSupplier(ctx, purchasedb.RetireSupplierParams{ID: id, Retire: retire, By: who.Staff})
		}, nil
	})
}

// change locks a supplier and lets plan look at it. Plan gives what saves the change, or nil when there is nothing to do.
func (s *Service) change(ctx context.Context, who db.Actor, needs org.Right, id int64, action string,
	plan func(context.Context, *purchasedb.Queries, purchasedb.ReadSupplierRow) (func() error, error)) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, needs); err != nil {
			return err
		}
		q := purchasedb.New(tx)
		if err := q.LockSupplier(ctx, id); err != nil {
			return err
		}
		now, err := read(ctx, q, id)
		if err != nil {
			return err
		}
		save, err := plan(ctx, q, now)
		if err != nil || save == nil {
			return err
		}
		if err := audit.Do(ctx, tx, action, ""); err != nil {
			return err
		}
		return save()
	})
}

// clean makes what was typed what is saved, and says everything that is wrong at once. in is where the form has it.
func clean(d *purchaseapi.SupplierDetails, in string) error {
	var wrong []problem.Field
	if name, ok := org.Detail(&d.Name, 200); !ok || name == nil {
		wrong = append(wrong, problem.Field{Name: in + "name", Message: "ใส่ชื่อผู้ขาย ไม่เกิน 200 ตัวอักษร"})
	} else {
		d.Name = *name
	}
	var ok bool
	if d.TaxId, ok = org.TaxID(d.TaxId); !ok {
		wrong = append(wrong, problem.Field{Name: in + "taxId", Message: org.WrongTaxID})
	}
	for _, one := range []struct {
		field string
		text  **string
		most  int
	}{{"phone", &d.Phone, 100}, {"contact", &d.Contact, 200}, {"address", &d.Address, 500}, {"fdaPartnerType", &d.FdaPartnerType, 100}, {"fdaPartnerCode", &d.FdaPartnerCode, 100}} {
		if *one.text, ok = org.Detail(*one.text, one.most); !ok {
			wrong = append(wrong, problem.Field{Name: in + one.field, Message: fmt.Sprintf("ใส่ข้อความที่มีตัวอักษรหรือตัวเลข ไม่เกิน %d ตัวอักษร หรือเว้นว่างถ้าไม่ทราบ", one.most)})
		}
	}
	if len(wrong) > 0 {
		return problem.Wrong(wrong...)
	}
	return nil
}
