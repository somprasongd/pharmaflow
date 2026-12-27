// Package sale looks after the bills that the devices of each shop made: their lines, the lots that they took, what those
// cost, and how they were paid. The goods are gone when a bill comes, so none is refused. What cannot be right is kept as it
// was sent, with every reason why somebody has to look (docs/adr/0007-sale-rules-on-terminal.md). What nobody knows is null.
package sale

import (
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

type Service struct {
	db    *db.DB
	stock *stock.Service
}

func New(at *db.DB, s *stock.Service) *Service { return &Service{at, s} }

// Bill is all that a device says about one. The database keeps it as it is, right or wrong, under these names for ever: a
// field may be added, and none may be renamed or get another meaning. Money is in satang.
type Bill struct {
	No           string    `json:"no"`
	SoldAt       string    `json:"soldAt"` // by the clock of the device, such as 2026-12-31T09:30:00+07:00
	Seller       *int64    `json:"seller"`
	RulesVersion int32     `json:"rulesVersion"` // of packages/rules
	Shop         Shop      `json:"shop"`
	Discount     *Discount `json:"discount"` // at the end of the bill. Nil: none
	Total        *int64    `json:"total"`
	Cash         *Cash     `json:"cash"`
	Lines        []Line    `json:"lines"`
}

// Shop is what the device knew about the shop when it sold, for the receipt and the documents of tax. Nil: not known.
type Shop struct {
	Name          *string `json:"name"`
	LegalName     *string `json:"legalName"`
	AddressShort  *string `json:"addressShort"`
	TaxAddress    *string `json:"taxAddress"`
	Phone         *string `json:"phone"`
	LicenseNo     *string `json:"licenseNo"`
	TaxID         *string `json:"taxId"`
	TaxBranch     *string `json:"taxBranch"`
	VATRegistered *bool   `json:"vatRegistered"`
	VATRate       *int32  `json:"vatRate"` // hundredths of a percent
}

// Discount is an amount, or a share in hundredths of a percent.
type Discount struct {
	Satang *int64 `json:"satang"`
	Share  *int32 `json:"share"`
	By     *int64 `json:"by"` // who gave it
}

type Cash struct {
	Amount   *int64 `json:"amount"` // what of the bill it pays
	Tendered *int64 `json:"tendered"`
	Change   *int64 `json:"change"`
}

type Line struct {
	Product    int64    `json:"product"`
	Name       string   `json:"name"` // as it is printed
	Unit       int64    `json:"unit"`
	UnitName   string   `json:"unitName"`
	Factor     int32    `json:"factor"`   // how many of the base unit are in one
	Qty        int32    `json:"qty"`      // in the unit
	From       string   `json:"from"`     // where Total comes from, as packages/rules calls it, such as retail or override
	Normal     *int64   `json:"normal"`   // Total without Override
	Override   *int64   `json:"override"` // the price that somebody set for one of the unit
	OverrideBy *int64   `json:"overrideBy"`
	Total      *int64   `json:"total"`    // before Discount
	Discount   *int64   `json:"discount"` // its part of the discount of the bill
	Picked     []Picked `json:"picked"`   // the lots in hand, for all of the line. None: nobody said
	OnBox      *string  `json:"onBox"`    // the last day on the box, such as 2026-12-31
}

type Picked struct {
	Lot int64 `json:"lot"`
	Qty int32 `json:"qty"` // in the base unit
}

// Recorded is the same each time that the same bill comes.
type Recorded struct {
	ID      int64
	IsOther bool      // the event came before with another content. That bill stays, this one is kept apart, and nothing moved
	Costs   []*string // satang for all of each line. Nil: not known, also when only a part is. Only for who may see costs
	Checks  []Check
}

// Check is why somebody has to look at a bill.
type Check struct {
	Line int32 // from 1. 0: the whole bill
	Why  string
}

// Besides these a line has each stock.Why and stock.Look that it got.
const (
	NumberWrong    = "bill_no_wrong"   // none, or too long to be one
	NumberUsed     = "bill_no_used"    // by another bill of the same device
	SoldAtWrong    = "sold_at_wrong"   // no moment, or one that is still to come. The lots were taken as of when the bill came
	SellerUnknown  = "seller_unknown"  // it does not say who sold
	TotalUnknown   = "total_unknown"   // the bill or the line does not say its total
	NotPaid        = "not_paid"        // it says nothing about a payment, or not how much
	NoLines        = "no_lines"        // it says that nothing was sold
	ProductUnknown = "product_unknown" // the group has none with this number, so nothing left the stock
	UnitOther      = "unit_other"      // the product has no such unit, or it holds another number. The device was believed
	QtyWrong       = "qty_wrong"       // it cannot be one, so nothing left the stock
	PickedWrong    = "picked_wrong"    // the lots in hand do not make up the line. All of it was taken from those lots
	OnBoxWrong     = "on_box_wrong"    // no day
	SeqWrong       = "seq_wrong"       // the device gave no number in order, or one that cannot be
	SeqUsed        = "seq_used"        // the device gave this number in order to something else before
	UnknownFields  = "unknown_fields"  // it says more than this program knows. sale.sale_sent has all of it
)

// Why sale.sale_sent has all of what came. UnknownFields is there too, only for what came first with its event.
const (
	OtherFields = "other_fields" // the event came before, and what a Bill has no field for was not the same
	Unreadable  = "unreadable"   // no JSON of a bill, or it leaves out what would become 0 or an empty text
	TooMuch     = "too_much"     // more lines, lots or letters than a bill can have
	EventWrong  = "event_wrong"  // the device gave no event_id
	Failed      = "failed"       // it could be read, and this program failed. The log has the cause
)
