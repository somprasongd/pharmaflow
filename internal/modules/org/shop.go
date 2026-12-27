package org

import (
	"context"
	"fmt"
	"reflect"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// The details as the forms show them. nil: not known.
type (
	shopForm   = orgdb.ReadShopRow
	entityForm = orgdb.ReadLegalEntityRow
)

type shopDetails struct {
	shop       shopForm
	entity     entityForm
	otherShops int64 // of the same legal entity
	mayEntity  bool  // the caller owns all of those
}

var (
	errDetailsChanged = problem.New(problem.Conflict, "changed", "มีคนแก้ข้อมูลนี้ไปก่อน โหลดใหม่แล้วแก้อีกครั้ง")
	errSharedDetails  = problem.New(problem.Forbidden, "other_shops", "ข้อมูลนิติบุคคลใช้ร่วมกันทุกสาขา แก้ได้เฉพาะคนที่เป็นเจ้าของทุกสาขาของนิติบุคคลนี้")
	errTaxIDTaken     = problem.Field{Name: "taxId", Message: "เลขนี้มีในระบบแล้ว ใช้ซ้ำไม่ได้"}

	taxIDForm = regexp.MustCompile(`^[0-9]{13}$`)
	taxIDOnly = strings.NewReplacer(" ", "", "-", "", "๐", "0", "๑", "1", "๒", "2", "๓", "3", "๔", "4", "๕", "5", "๖", "6", "๗", "7", "๘", "8", "๙", "9")
)

// shopDetails is everything. The handler leaves out what the caller may not see.
func (s *Service) shopDetails(ctx context.Context, who db.Actor) (d shopDetails, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := orgdb.New(r)
		if d.shop, err = q.ReadShop(ctx); err != nil {
			return err
		}
		if d.entity, err = q.ReadLegalEntity(ctx); err != nil {
			return err
		}
		others, err := q.OtherShops(ctx)
		d.otherShops, d.mayEntity = others.Shops, others.Mine
		return err
	})
	return d, err
}

func (s *Service) changeShop(ctx context.Context, who db.Actor, f shopForm) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		q, f := orgdb.New(tx), f
		if _, err := lockAuthority(ctx, tx); err != nil {
			return err
		}
		if err := q.LockShop(ctx); err != nil {
			return err
		}
		now, err := q.ReadShop(ctx)
		if err != nil {
			return err
		}
		var wrong wrongDetails
		wrong.name(&f.Name)
		wrong.text("addressShort", &f.AddressShort, 200)
		wrong.text("taxAddress", &f.TaxAddress, 300)
		wrong.text("province", &f.Province, 50)
		wrong.text("phone", &f.Phone, 50)
		wrong.text("licenseNo", &f.LicenseNo, 50)
		wrong.text("licenseHours", &f.LicenseHours, 200)
		wrong.text("taxBranch", &f.TaxBranch, 50)
		version := f.Version
		if f.Version = now.Version; reflect.DeepEqual(now, f) { // also sent again, because the first answer was lost
			return nil
		} else if version != now.Version {
			return errDetailsChanged
		} else if len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		action := shopChanged
		if !same(now.LicenseNo, f.LicenseNo) || !same(now.LicenseHours, f.LicenseHours) {
			action = licenceChanged
		}
		if err := audit.Do(ctx, tx, action, ""); err != nil {
			return err
		}
		return q.SaveShop(ctx, orgdb.SaveShopParams{Name: f.Name, AddressShort: f.AddressShort, TaxAddress: f.TaxAddress, Province: f.Province,
			Phone: f.Phone, LicenseNo: f.LicenseNo, LicenseHours: f.LicenseHours, TaxBranch: f.TaxBranch, By: who.Staff})
	})
}

// changeEntity needs an owner of the other shops too: what it saves counts there at once.
func (s *Service) changeEntity(ctx context.Context, who db.Actor, f entityForm) error {
	err := s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		q, f := orgdb.New(tx), f
		if _, err := lockAuthority(ctx, tx); err != nil {
			return err
		}
		if others, err := q.OtherShops(ctx); err != nil {
			return err
		} else if !others.Mine {
			return errSharedDetails
		}
		if err := q.LockLegalEntity(ctx); err != nil {
			return err
		}
		now, err := q.ReadLegalEntity(ctx)
		if err != nil {
			return err
		}
		version, wrong := f.Version, cleanEntity(&f)
		if f.Version = now.Version; reflect.DeepEqual(now, f) {
			return nil
		} else if version != now.Version {
			return errDetailsChanged
		} else if len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		action := entityChanged
		if !reflect.DeepEqual([]any{now.VatRegistered, now.VatRate}, []any{f.VatRegistered, f.VatRate}) {
			action = vatChanged
		}
		if err := audit.Do(ctx, tx, action, ""); err != nil {
			return err
		}
		return q.SaveLegalEntity(ctx, orgdb.SaveLegalEntityParams{Kind: f.Kind, Name: f.Name, TaxID: f.TaxID, VatRegistered: f.VatRegistered, VatRate: f.VatRate, By: who.Staff})
	})
	if db.Violated(err) == "legal_entity_tax_id_once" {
		return problem.Wrong(errTaxIDTaken)
	}
	return err
}

func cleanEntity(f *entityForm) (wrong wrongDetails) {
	if f.Kind != nil && *f.Kind == "" {
		f.Kind = nil
	}
	if f.Kind != nil && *f.Kind != "person" && *f.Kind != "company" {
		wrong.add("kind", "เลือกบุคคลธรรมดาหรือนิติบุคคล หรือเว้นว่างถ้าไม่ทราบ")
	}
	wrong.name(&f.Name)
	var ok bool
	if f.TaxID, ok = TaxID(f.TaxID); !ok {
		wrong.add("taxId", WrongTaxID)
	}
	switch {
	case f.VatRate == nil:
	case f.VatRegistered == nil || !*f.VatRegistered:
		wrong.add("vatRate", "ใส่อัตราได้เฉพาะเมื่อจด VAT")
	case *f.VatRate < 1 || *f.VatRate > 10000:
		wrong.add("vatRate", "ใส่อัตรามากกว่า 0 ไม่เกิน 100% หรือเว้นว่างถ้าไม่ทราบ")
	}
	return wrong
}

// wrongDetails cleans what was typed and says everything that is wrong at once.
type wrongDetails []problem.Field

func (w *wrongDetails) add(field, message string) {
	*w = append(*w, problem.Field{Name: field, Message: message})
}

func (w *wrongDetails) name(s *string) {
	if *s = plain(*s); !readable(*s, 100) {
		w.add("name", msgName)
	}
}

func (w *wrongDetails) text(field string, s **string, most int) {
	clean, ok := Detail(*s, most)
	if *s = clean; !ok {
		w.add(field, fmt.Sprintf("ใส่ข้อความที่มีตัวอักษรหรือตัวเลข ไม่เกิน %d ตัวอักษร หรือเว้นว่างถ้าไม่ทราบ", most))
	}
}

// WrongTaxID says what a tax number looks like.
const WrongTaxID = "ใส่เลขประจำตัวผู้เสียภาษี 13 หลัก หรือเว้นว่างถ้าไม่ทราบ"

// TaxID takes the spaces and dashes out of a tax number that a person typed. It makes nil of nothing. Not ok: not 13 digits.
func TaxID(typed *string) (clean *string, ok bool) {
	if typed == nil {
		return nil, true
	}
	no := taxIDOnly.Replace(plain(*typed))
	if no == "" {
		return nil, true
	}
	return &no, taxIDForm.MatchString(no)
}

// Detail cleans one line that a person typed. It makes nil of nothing, or only a dash: nobody knows, or somebody took it
// out. Not ok: longer than most, or there is nothing to read in it.
func Detail(typed *string, most int) (clean *string, ok bool) {
	if typed == nil {
		return nil, true
	}
	s := plain(*typed)
	if strings.Trim(s, "-–— ") == "" {
		return nil, true
	}
	return &s, readable(s, most)
}

// VAT is what the legal entity of the shop said about VAT. Nil: not known. A rate is there only when it is registered.
type VAT struct {
	Registered *bool
	Rate       *int32 // hundredths of a percent: 700 is 7%
}

// VATOf is for a module that works out what goods cost or what a customer pays.
func VATOf(ctx context.Context, r db.Reader) (VAT, error) {
	row, err := orgdb.New(r).ReadLegalEntity(ctx)
	return VAT{row.VatRegistered, row.VatRate}, err
}

// Then is what the shop knows of a time that is over, for a module that looks again at what was done then.
type Then = orgdb.AtTimeRow

// AtTime tells what the shop of the transaction was at a time, whether one of the topics was opened or closed since, and
// what this person was there. It asks the database once.
func AtTime(ctx context.Context, r db.Reader, at time.Time, staff *int64, topics ...Topic) (Then, error) {
	keys := make([]string, len(topics))
	for i, one := range topics {
		keys[i] = string(one)
	}
	then, err := orgdb.New(r).AtTime(ctx, orgdb.AtTimeParams{At: pgtype.Timestamptz{Time: at, Valid: true}, Staff: staff, Topics: keys})
	then.TaxID = shownTaxID(then.TaxID, then.VatRegistered) // a device was not told another one
	return then, err
}

// Printed is what the receipts and the documents of tax of the shop show. Nil: not known, or not shown.
type Printed struct {
	Name, LegalName                                              string
	AddressShort, TaxAddress, Phone, LicenseNo, TaxID, TaxBranch *string
	VATRegistered                                                *bool
	VATRate                                                      *int32
}

// PrintedOf is for a module that gives it to a device, also when nobody unlocked it.
func PrintedOf(ctx context.Context, r db.Reader) (Printed, error) {
	q := orgdb.New(r)
	a, err := q.ReadShop(ctx)
	if err != nil {
		return Printed{}, err
	}
	e, err := q.ReadLegalEntity(ctx)
	return printed(a, e), err
}

func printed(a shopForm, e entityForm) Printed {
	return Printed{a.Name, e.Name, a.AddressShort, a.TaxAddress, a.Phone, a.LicenseNo, shownTaxID(e.TaxID, e.VatRegistered), a.TaxBranch, e.VatRegistered, e.VatRate}
}

// shownTaxID leaves out the number of who is not registered for VAT: that of a person is the number of the ID card.
func shownTaxID(no *string, registered *bool) *string {
	if registered == nil || !*registered {
		return nil
	}
	return no
}
