// Package purchase looks after who the shops buy from and what each shop received. The whole group shares the suppliers and
// their licences. A receipt belongs to one shop: a draft until somebody confirms it, and then its goods are in stock and it
// never changes. Voiding it takes them out again. Orders and what the shop owes come later.
//
// What nobody knows is null here and "ไม่ทราบ" on the screen. A licence without its last day is such a thing: it never counts
// as one that holds. What is wrong with a licence is a warning and stops nothing (docs/design/02 section 4).
package purchase

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchasedb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

type Service struct {
	db    *db.DB
	stock *stock.Service
}

func New(d *db.DB, s *stock.Service) *Service { return &Service{d, s} }

const (
	supplierAdded   = "supplier.added"
	supplierChanged = "supplier.changed"
	daysChanged     = "supplier.days_changed"
	supplierRetired = "supplier.retired"
	supplierResumed = "supplier.resumed"
	licenseAdded    = "supplier.license_added"
	licenseRetired  = "supplier.license_retired"

	receiptStarted   = "goods_receipt.started"
	receiptChanged   = "goods_receipt.changed"
	receiptDiscarded = "goods_receipt.discarded"
	receiptConfirmed = "goods_receipt.confirmed"
	receiptVoided    = "goods_receipt.voided"
	receiptCorrected = "goods_receipt.corrected"
	receiptAccepted  = "goods_receipt.accepted"
	receiptTold      = "goods_receipt.told_cost"

	priceTaken    = "price_proposal.taken"
	priceDeclined = "price_proposal.declined"
)

// Sentences say in Thai what each action in the audit log means, for the page that shows it.
var Sentences = map[string]string{
	supplierAdded:   "เพิ่มผู้ขาย",
	supplierChanged: "แก้ข้อมูลผู้ขาย",
	daysChanged:     "แก้วันเครดิตของผู้ขาย",
	supplierRetired: "เลิกใช้ผู้ขาย",
	supplierResumed: "กลับมาใช้ผู้ขาย",
	licenseAdded:    "เพิ่มใบอนุญาตของผู้ขาย",
	licenseRetired:  "เลิกใช้ใบอนุญาตของผู้ขาย",

	receiptStarted:   "เริ่มร่างใบรับ",
	receiptChanged:   "แก้ร่างใบรับ",
	receiptDiscarded: "ทิ้งร่างใบรับ",
	receiptConfirmed: "ยืนยันใบรับ",
	receiptVoided:    "ยกเลิกใบรับ",
	receiptCorrected: "แก้ใบรับ: ยกเลิกใบเดิมและเริ่มร่างใหม่",
	receiptAccepted:  "ยืนยันบรรทัดที่ผิดปกติในร่างใบรับ",
	receiptTold:      "ยืนยันใบรับไม่ได้ และได้รู้ผลตรวจทุน",

	priceTaken:    "รับราคาขายที่เสนอจากใบรับ",
	priceDeclined: "ไม่รับราคาขายที่เสนอจากใบรับ",
}

// LicenseStatus is what is known about the licences of a supplier on the Thai day of today.
type LicenseStatus string

const (
	LicenseValid         LicenseStatus = "valid"          // one of them holds, also on its last day
	LicenseExpired       LicenseStatus = "expired"        // the last day of every one is over
	LicenseMissing       LicenseStatus = "missing"        // there is none
	LicenseExpiryUnknown LicenseStatus = "expiry_unknown" // none is known to hold, and one has no last day
)

// ErrNoSupplier is also for a supplier of another group.
var ErrNoSupplier = problem.New(problem.NotFound, "supplier_not_found", "ไม่พบผู้ขายนี้")

// Standing is what to warn about before goods of a supplier are received. It is never a reason to refuse them.
type Standing struct {
	License   LicenseStatus // anything but LicenseValid is a warning
	IsRetired bool          // the shops do not use this supplier any more
}

// LicenseOf is for who receives goods, in its own transaction.
func LicenseOf(ctx context.Context, r db.Reader, supplier int64) (Standing, error) {
	row, err := purchasedb.New(r).ReadSupplier(ctx, supplier)
	if db.NoRow(err) {
		return Standing{}, ErrNoSupplier
	}
	return Standing{LicenseStatus(row.LicenseStatus), row.IsRetired}, err
}

// statuses are those that each filter of the list shows. The pending work counts the same ones.
var statuses = map[purchaseapi.LicenseFilter][]string{
	purchaseapi.FilterIncomplete: {string(LicenseMissing), string(LicenseExpiryUnknown)},
	purchaseapi.FilterExpired:    {string(LicenseExpired)},
}

// CountLicenseIncomplete is how many suppliers in use have no licence, or none that is known to hold and one without its
// last day.
func CountLicenseIncomplete(ctx context.Context, r db.Reader) (int64, error) {
	return purchasedb.New(r).CountSuppliers(ctx, statuses[purchaseapi.FilterIncomplete])
}

// CountLicenseExpired is how many suppliers in use have only licences that have expired.
func CountLicenseExpired(ctx context.Context, r db.Reader) (int64, error) {
	return purchasedb.New(r).CountSuppliers(ctx, statuses[purchaseapi.FilterExpired])
}

// CountLotIncomplete is how many confirmed receipts, not voided, of this shop have a line whose lot has no number or no last day now.
func CountLotIncomplete(ctx context.Context, r db.Reader) (int64, error) {
	lines, err := stock.Incomplete(ctx, r, receiptLine)
	if err != nil {
		return 0, err
	}
	return purchasedb.New(r).CountReceiptsOf(ctx, purchasedb.CountReceiptsOfParams{Shop: r.Actor().Shop, Lines: lines})
}
