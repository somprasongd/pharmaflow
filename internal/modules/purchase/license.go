package purchase

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchasedb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var errNoLicense = problem.New(problem.NotFound, "license_not_found", "ไม่พบใบอนุญาตนี้ของผู้ขายนี้")

// A year that is typed wrong, such as 2206, would hide for ever that the licence has expired. No law says this number.
const mostYears = 10

// farthest is the last day that a licence may have: so many years from the Thai day of now.
func farthest(now time.Time) time.Time {
	y, m, d := now.In(time.FixedZone("", 7*60*60)).Date()
	return time.Date(y+mostYears, m, d, 0, 0, 0, 0, time.UTC)
}

// addLicense keeps the number as it was typed: nobody knows a rule for its form, so none is guessed.
func (s *Service) addLicense(ctx context.Context, who db.Actor, supplier int64, in purchaseapi.SupplierLicenseAdd) (id int64, err error) {
	var wrong []problem.Field
	no, ok := org.Detail(&in.LicenseNo, 100)
	if !ok || no == nil {
		wrong = append(wrong, problem.Field{Name: "licenseNo", Message: "ใส่เลขที่ใบอนุญาต ไม่เกิน 100 ตัวอักษร"})
	}
	day := in.ExpiresOn
	if day != nil && strings.TrimSpace(*day) == "" {
		day = nil
	}
	if day != nil {
		if d, err := time.Parse(time.DateOnly, *day); err != nil || d.Year() < 2000 {
			wrong = append(wrong, problem.Field{Name: "expiresOn", Message: "ใส่วันหมดอายุ เช่น 2026-12-31 หรือเว้นว่างถ้าไม่ทราบ"})
		} else if d.Year() >= 2400 {
			wrong = append(wrong, problem.Field{Name: "expiresOn", Message: "ดูเหมือนปี พ.ศ. ต้องเป็นปี ค.ศ."})
		} else if d.After(farthest(time.Now())) {
			wrong = append(wrong, problem.Field{Name: "expiresOn", Message: fmt.Sprintf("วันหมดอายุไกลเกิน %d ปี ตรวจปีอีกครั้ง", mostYears)})
		}
	}
	if len(wrong) > 0 {
		return 0, problem.Wrong(wrong...)
	}
	err = s.change(ctx, who, org.ReceiveGoods, supplier, licenseAdded, func(ctx context.Context, q *purchasedb.Queries, _ purchasedb.ReadSupplierRow) (func() error, error) {
		var err error
		if id, err = q.FindLicense(ctx, purchasedb.FindLicenseParams{Supplier: supplier, LicenseNo: *no, ExpiresOn: day}); !db.NoRow(err) {
			return nil, err
		}
		return func() error {
			if day != nil {
				if err := q.RetireUndated(ctx, purchasedb.RetireUndatedParams{Supplier: supplier, LicenseNo: *no, By: who.Staff}); err != nil {
					return err
				}
			}
			var err error
			id, err = q.AddLicense(ctx, purchasedb.AddLicenseParams{Supplier: supplier, LicenseNo: *no, ExpiresOn: day, By: who.Staff})
			return err
		}, nil
	})
	return id, err
}

func (s *Service) retireLicense(ctx context.Context, who db.Actor, supplier, id int64) error {
	return s.change(ctx, who, org.ReceiveGoods, supplier, licenseRetired, func(ctx context.Context, q *purchasedb.Queries, _ purchasedb.ReadSupplierRow) (func() error, error) {
		retired, err := q.IsLicenseRetired(ctx, purchasedb.IsLicenseRetiredParams{ID: id, Supplier: supplier})
		if db.NoRow(err) {
			return nil, errNoLicense
		} else if err != nil || retired {
			return nil, err
		}
		return func() error {
			return q.RetireLicense(ctx, purchasedb.RetireLicenseParams{ID: id, By: who.Staff})
		}, nil
	})
}
