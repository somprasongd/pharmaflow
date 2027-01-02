// Package sale looks after the bills that the devices of each shop made: their lines, the lots that they took, what those
// cost, and how they were paid. The goods are gone when a bill comes, so none is refused. What cannot be right is kept as it
// was sent, with every reason why somebody has to look (docs/adr/0007-sale-rules-on-terminal.md). What nobody knows is null.
package sale

import (
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

type Service struct {
	db       *db.DB
	stock    *stock.Service
	products *catalog.Service
	sets     turns
	lists    turns // of customers
}

func New(at *db.DB, s *stock.Service, products *catalog.Service) *Service {
	return &Service{db: at, stock: s, products: products, sets: turns{wait: 10 * time.Second}, lists: turns{wait: 10 * time.Second}}
}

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
	Cash         *Cash     `json:"cash"` // only of a bill from before there were Payments
	Lines        []Line    `json:"lines"`
	// Not in the content of a bill that does not say them: one from before stays as it was, so what came with it is not kept twice.
	Payments []Payment `json:"payments,omitzero"`
	Rounding *int64    `json:"rounding,omitzero"` // what Payments make more than Total. Below 0: rounded down. It changes no line, no Total and no tax
	// Approvals are what people approved in it with their PIN, which is never here. Nil: the device cannot say. Empty: nobody did.
	Approvals []Approval `json:"approvals,omitzero"`
	// Checked is what the device says that its rules looked at. Nil: it does not say. Never what somebody answered, or what was found.
	Checked *Checked `json:"checked,omitzero"`
	InDate  *InDate  `json:"inDate,omitzero"` // nil: nobody had to say it, or the device does not say
	// NewProducts are those of its lines that somebody added while they sold. Each bill with one of them says all of it, so the first that comes makes it.
	NewProducts []NewProduct `json:"newProducts,omitzero"`
	// Customer is the key of the file of who takes the goods, and BuyerCustomer that of who bought them for somebody else. Nil: the bill does not say. Empty: it could not be read, and is not kept.
	Customer      *string `json:"customer,omitzero"`
	BuyerCustomer *string `json:"buyerCustomer,omitzero"`
	// Prescribed is that the bill was sold with a prescription, which came next to it. Nil: it was not, or the device cannot say.
	Prescribed *Prescribed `json:"prescribed,omitzero"`
}

// NewProduct is all that the device says about one (test/scenarios/POS-03.md).
type NewProduct struct {
	ID      string  `json:"id"` // a UUID that the device made once, and the same for the product in every bill
	Name    string  `json:"name"`
	Unit    string  `json:"unit"`
	Satang  *int64  `json:"satang"` // what the shop asks for one of the unit
	Barcode *string `json:"barcode"`
	By      *int64  `json:"by"` // who added it
	At      *string `json:"at"` // by the clock of the device, as SoldAt
	// Drug: somebody said that it is one. Not there: it is said to be none, as by every device with an older program.
	Drug *SaidDrug `json:"drug,omitzero"`
}

// SaidDrug is who said that a new product is a drug, and of which legal class: a code of the central data.
type SaidDrug struct {
	Class string  `json:"class"`
	By    *int64  `json:"by"`
	At    *string `json:"at"` // as At of NewProduct
	// Proof is not in the content of a bill that does not say it.
	Proof *ClassProof `json:"proof,omitzero"`
}

// ClassProof is the PIN of who said the class (class_proof.go).
type ClassProof struct {
	Event   string `json:"event"`   // that the device sent to org with the PIN, as in Approval
	Content string `json:"content"` // the text whose hash the event has: see classText. Empty: it did not say the same as the product, and is not kept
}

// InDate is that somebody said that what was in hand had not expired, though the device knew of a lot that had, or of one that it could not read, or that it was of no lot that is held or waits to be destroyed (gate 12).
// Only lines that could not have been sold without it. Empty: it could not be read, and is not kept.
type InDate struct {
	By    *int64 `json:"by"`
	Lines []int  `json:"lines"` // from 1
}

// Prescribed has nothing of whom the prescription is for or from (prescribed.go). Empty: it could not be read, and is not kept.
type Prescribed struct {
	Lines []int32 `json:"lines"` // those that it is for, from 1
	Seal  string  `json:"seal"`  // of all that it says, with a salt that only the prescription has
}

// Checked is of the gates that need the terminal (gates.go). What the server finds itself counts whatever this says (law.go). Without Lines and Asked it could not be read, and is not kept.
type Checked struct {
	Lines []*CheckedLine `json:"lines"` // as those of the bill. Nil: for the device nothing that may have an ingredient
	Asked string         `json:"asked"` // how much of the history of who takes it: one of allAsked, someAsked and noneAsked
}

type CheckedLine struct {
	Gates []int `json:"gates"`
	Known int   `json:"known"` // how many ingredients the device knew to be in the product
}

// Approval is that somebody approved gates of the bill (approvals.go).
type Approval struct {
	Event   string `json:"event"` // that the device sent to org with the PIN
	Staff   *int64 `json:"staff"`
	Gates   []int  `json:"gates"`   // for which it still holds: some or all of those in Content
	Content string `json:"content"` // the text that was approved, and whose hash the event has: see approved. Empty: it could not be read, and is not kept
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

// Payment is one of those that pay for a bill.
type Payment struct {
	Method      *string `json:"method"`      // one of methods
	Channel     *string `json:"channel"`     // what the shop calls it
	Amount      *int64  `json:"amount"`      // what of the bill it pays
	Reference   *string `json:"reference"`   // of the bank, or whatever somebody typed. It may tell of a customer
	ConfirmedBy *int64  `json:"confirmedBy"` // who saw that the money came in. Nil for cash, see confirmer
	Tendered    *int64  `json:"tendered"`    // only of cash, and so is Change
	Change      *int64  `json:"change"`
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
	Total      *int64   `json:"total"`               // before Discount
	Discount   *int64   `json:"discount"`            // its part of the discount of the bill
	Picked     []Picked `json:"picked"`              // the lots in hand, for all of the line. None: nobody said
	OnBox      *string  `json:"onBox"`               // the last day on the box, such as 2026-12-31
	NewProduct string   `json:"newProduct,omitzero"` // the ID of one of NewProducts. Then Product and Unit are 0, and Factor is 1
}

type Picked struct {
	Lot int64 `json:"lot"`
	Qty int32 `json:"qty"` // in the base unit
}

// Recorded is the same each time that the same bill comes, apart from isNew and from Costs, which may be known later.
type Recorded struct {
	ID          int64
	others      []int64   // people whom it does not mean, see strangers
	hasApproval bool      // see told
	byClassPIN  []int32   // the lines of what somebody gave a PIN for its class: see told
	isNew       bool      // this call made it. Two transactions may begin at the same moment, so no time tells
	IsOther     bool      // the event came before with another content. That bill stays, this one is kept apart, and nothing moved
	Costs       []*string // satang for all of each line. Nil: not known, also when only a part is. Only for who may see costs
	Checks      []Check   // without BelowCost, which says something about costs
	Below       []int32   // the lines with BelowCost, of a bill from before it went to the list for the owner. Only for who may see costs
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
	GoodsOther     = "goods_other"     // since the server was restored the number of the product, the unit or a lot in hand is of something else, so nothing left the stock
	UnitOther      = "unit_other"      // the product has no such unit, or it holds another number. The device was believed
	QtyWrong       = "qty_wrong"       // it cannot be one, so nothing left the stock
	PickedWrong    = "picked_wrong"    // the lots in hand do not make up the line. All of it was taken from those lots
	OnBoxWrong     = "on_box_wrong"    // no day
	SeqWrong       = "seq_wrong"       // the device gave no number in order, or one that cannot be
	SeqUsed        = "seq_used"        // the device gave this number in order to something else of the series before
	SeriesMissing  = "series_missing"  // the device does not say of which series the bill is
	SeriesUnknown  = "series_unknown"  // this device has no such series, or the server forgot it when it was restored
	SeriesOther    = "series_other"    // the number of the bill is not of the series that the device says
	SeriesReplaced = "series_replaced" // the device got another series after this one, before the bill came
	SoldBackwards  = "sold_backwards"  // the device says that it sold this before the bill with the number before it in the series, or after the next one
	// SoldBeforeSeries: the device says that it sold this before the server gave it the series. Also of what waited while the server was
	// restored and forgot the series.
	SoldBeforeSeries = "sold_before_series"
	SoldBeforeOther  = "sold_before_other_series" // the device says that it sold this before the last bill of another of its series
	SoldLongAgo      = "sold_long_ago"            // more than 30 days before it came
	ClockOther       = "clock_other"              // when it was sent the clock of the device was more than 5 minutes off, or cannot be read. Not of a device that does not say
	UnknownFields    = "unknown_fields"           // it says more than this program knows. sale.sale_sent has all of it
)

// What the server makes of a bill with the prices, topics and products as they were when it was sold (check.go). Besides
// these a line or the bill has each word of price.go that says why it has no total, or what somebody has to approve, and a
// line each reason of catalog.ToPrice.CannotSell. Of a bill with SoldAtWrong only the first nine and ConfirmerUnknown are looked for: it stands for the people, the products, the prices and the gates too.
const (
	RulesOther     = "rules_other"      // other rules than those of this server priced it, older or newer
	PaidOther      = "paid_other"       // all that pays for it is not the total that it says, with what was rounded
	PaymentWrong   = "payment_wrong"    // a payment cannot be one, there are too many, or it says them in the old way too
	RoundingWrong  = "rounding_wrong"   // not down to what the shop had set, out of what was left to pay in cash, or as no shop can. The second also of a bill with SoldAtWrong
	ChangeOther    = "change_other"     // what the buyer gave without the change is not the cash that pays for it, or one of the two is below 0
	ChangeUnknown  = "change_unknown"   // it does not say both, so nobody can tell
	PriceSet       = "price_set"        // somebody set a price for the line. Only of a bill from before sale.sale_review
	MemberPrice    = "member_price"     // it says that a member bought it, and no bill says who
	BelowCost      = "below_cost"       // after the discounts. Only for who may see costs, and only of a bill from before sale.sale_review had this topic
	TotalOther     = "total_other"      // the bill comes to another amount
	LineOther      = "line_total_other" // the line comes to another amount, before or after somebody set a price, or its price is another one
	DiscountOther  = "discount_other"   // its part of the discount of the bill is another one
	AmountByRules  = "amount_by_rules"  // in place of the three above for a bill with RulesOther: perhaps only the rules differ
	NoTotal        = "no_total"         // the server cannot say what the bill comes to, nor whether its discount in satang is over a ceiling. The lines say why
	ProductChanged = "product_changed"  // somebody saved the product since, or whether this shop sells it, so nobody can tell what the line comes to or whether it could be sold
	TopicChanged   = "topic_changed"    // the same, because the shop opened or closed a discount for drugs since
	StepChanged    = "rounding_changed" // the shop set anew to what it rounds cash down since, so nobody can tell. Not there when no shop can round so
	ShopOther      = "shop_other"       // the shop or its legal entity was not as the bill says
	VATOther       = "vat_other"        // the same for VAT
	ShopChanged    = "shop_changed"     // somebody saved one of the two since, so nobody can tell
	SellerNotHere  = "seller_not_here"  // who sold had no role in this shop then, or nobody has that number
	SellerClosed   = "seller_closed"    // was closed then
	SellerNoRight  = "seller_no_right"  // might not sell then
	SellerChanged  = "seller_changed"   // somebody saved the person, a role or a right since, so nobody can tell, nor what the ceiling was
	GiverUnknown   = "giver_unknown"    // it does not say who gave the discount or set the price of the line
	GiverNotHere   = "giver_not_here"   // who did that, when it is not who sold: the same as SellerNotHere
	GiverClosed    = "giver_closed"     // the same as SellerClosed
	GiverChanged   = "giver_changed"    // the same as SellerChanged
	GiverNoRight   = "giver_no_right"   // might not set a price. Not of a lower one that is in sale.sale_review
	GiverUnproven  = "giver_unproven"   // all of it together is over what the seller may give, and nothing proves that the others whom it names gave their part. Only of a bill from before sale.sale_review, which has it now
	CheckFailed    = "check_failed"     // this program failed, so nothing was looked at but what is of a bill with SoldAtWrong too. The log has the cause
)

// Who saw that the money of a payment came in, when it is not cash. All but the first are looked for as SellerNotHere is, and not told of who sold.
const (
	ConfirmerUnknown = "confirmer_unknown"  // it does not say who saw that the money came in, of a payment that is not cash
	ConfirmerNotHere = "confirmer_not_here" // who did that, when it is not who sold: the same as SellerNotHere
	ConfirmerClosed  = "confirmer_closed"   // the same as SellerClosed
	ConfirmerChanged = "confirmer_changed"  // the same as SellerChanged
)

// Whether who sold used the device then, as the unlocks of org tell (seller.go). One of them at most, and none when a reason above says that nobody knows
// who that is or when it was sold. It stays when more comes later. No device hears of them.
const (
	SellerNotUnlocked = "seller_not_unlocked" // the screen was locked, somebody else used it, or nobody ever unlocked it
	SellerPINWrong    = "seller_pin_wrong"    // who sold unlocked it without the server, with a PIN that was wrong or the one of before
	SellerInPause     = "seller_in_pause"     // whoever used it entered the PIN during a pause. Nothing else is told of it, whatever became of the PIN
	SellerUnproven    = "seller_unproven"     // nobody can tell: something of before did not come yet, or the PIN, the number, the clock or the database cannot be compared
)

// Whether a pharmacist was on duty in the shop then (gate 3, duty.go), as the devices told org. Of a bill that a device sent with what is, or may be, a dangerous or specially
// controlled drug, and one of the first two at most. It stays when more comes later. No device hears of them, and none says anything of a PIN. The others are of who
// confirmed gate 4, 6, 7 or 8, or who sold as a pharmacist and needed nobody to. They are there only when somebody was on duty for sure: else the first two say it.
const (
	NoPharmacist = "no_pharmacist_on_duty" // all of the shop told everything, and nobody was who might be, was in charge or stood in, and had entered a PIN that is right
	DutyUnproven = "duty_unproven"         // nobody can tell: something of a device did not come, a duty ended without anybody saying so, or the PIN, the number, the clock or the person cannot be compared

	PharmacistNotOnDuty   = "pharmacist_not_on_duty"   // one of them was not, or was not in charge and did not stand in, though somebody else was
	PharmacistDutyUnknown = "pharmacist_duty_unproven" // nobody can tell of one of them, as in DutyUnproven
)

// Why something that somebody approved with a PIN does not count (approvals.go), so what it was for is looked at as if nobody had. All but the first
// are looked for as the people are. No device hears which, and those in byPIN are not even counted for one.
const (
	ApprovalUnreadable = "approval_unreadable"  // it cannot be one, or says more than one may. What it said is not kept
	ApprovalMissing    = "approval_missing"     // the server has no such event of this device. It may still come, or came and could not be read
	ApprovalPINWrong   = "approval_pin_wrong"   // or the one of before
	ApprovalPINUnknown = "approval_pin_unknown" // nobody looked at the PIN yet, or nobody can tell
	ApprovalInPause    = "approval_in_pause"    // it came while the PIN was paused, so people look at it. Nothing else is told of it, whatever became of the PIN
	ApprovalOther      = "approval_other"       // what was approved is not what was sold, or is not of this bill, person or gate
	ApprovalTimeWrong  = "approval_time_wrong"  // after the sale, or more than a day before
	ApproverNoRight    = "approver_no_right"    // who approved might not then, or was not here
	ApproverChanged    = "approver_changed"     // somebody saved the person, a role or a right since, so nobody can tell
	NeedsPharmacist    = "needs_pharmacist"     // a dangerous or specially controlled drug, who sold may not hand it over, and the bill says that no pharmacist approved it
)

// Why a product that somebody added while they sold is not in the catalog, or not as the bill says, or waits (new_product.go). Of a line, and the last also of the whole bill.
const (
	NewNameWrong      = "new_name_wrong" // with this one and the next three there is no product, so the line has ProductUnknown too
	NewUnitWrong      = "new_unit_wrong"
	NewPriceWrong     = "new_price_wrong"
	NewBarcodeTaken   = "new_barcode_taken"   // another product has it. The page of the bill says which
	NewProductDiffers = "new_product_differs" // the device said another name, unit or price before, and that product was sold
	NewClassWrong     = "new_class_wrong"     // the legal class that somebody said is none, so there is no product
	NewClassNoRight   = "new_class_no_right"  // who said the class might not then, or was not here. With this one and the next nobody has confirmed the product
	NewClassUnproven  = "new_class_unproven"  // nobody can tell whether they said it and might: no PIN that is right proves it, the bill does not say who or when, that time cannot be right, somebody saved the person or a right since, or the server was restored since
	NewClassDiffers   = "new_class_differs"   // the product, or the one that has the barcode, is not what the bill says. It stays as it is
	NewBarcodeOfDrug  = "new_barcode_of_drug" // what has it is a drug, or may be one. Alone when somebody made the product from a bill and split it again
	NewProductWrong   = "new_product_wrong"   // a line is of none that the bill describes, or no line is of one that it describes
)

// Of the prescription that the bill says it was sold with (prescribed.go), and of the whole bill. Neither says that there was none. They stay when a prescription comes later.
const (
	PrescriptionMissing = "prescription_missing" // the bill says that there was one, and none came with it
	PrescriptionOther   = "prescription_other"   // one came that cannot be read, is not the one that the bill says, or of which the bill says nothing
)

// InDateUnreadable: what the bill says of goods that had not expired cannot be read, or names a line that it has not. Nothing of it counts.
const InDateUnreadable = "in_date_unreadable"

// CustomerUnreadable: what the bill says of whom it is for is no key of a file. That there is no such file is no reason to look: it may still come.
const CustomerUnreadable = "customer_unreadable"

// What the server found to be wrong when it looked itself (law.go), of a line and as it was when it was sold. The first and the last two are said in place of what
// nobody looked at below.
const (
	NoPrescription   = "no_prescription"   // gate 5: a specially controlled drug that no prescription is for, or only one that does not say who prescribed
	TramadolSold     = "tramadol_sold"     // gate 25: whatever has it in it, and no shop can say yet that it sells it
	OverLimit        = "over_limit"        // gate 26: all such lines together are more than one person may get at once. Of each of them
	LimitUncountable = "limit_uncountable" // gate 26: there is a limit, and nobody can count the line, as its form, base unit or millilitres are not known or cannot be counted
)

// What nobody looked at, as the gates before payment for it have no rules yet (gates.go), so that a drug never passes in silence. Of a
// line, and only when the bill does not say that the terminal looked, or no terminal can yet. Of gates 5 and 26 it stays when a bill does not say it, though the server found nothing wrong. ProductChanged, ProductUnknown, SoldAtWrong and CheckFailed stand for all of them, and for who was on duty.
const (
	PrescriptionUnchecked = "prescription_unchecked" // gate 5: whether there was a prescription for a specially controlled drug
	HistoryUnchecked      = "history_unchecked"      // gates 6 to 8: allergies, interactions and warnings. The answers of the patient are not in a bill either (docs/adr/0039-ask-history-while-selling.md)
	LimitUnchecked        = "limit_unchecked"        // gate 26: whether it was more than one person may get at once
	DrugRulesUnchecked    = "drug_rules_unchecked"   // gates 10, 16 to 25 and 27: whether a pharmacist saw the prescription, tramadol and warfarin
	GatesUnreadable       = "gates_unreadable"       // what the bill says of the gates that the terminal looked at cannot be read, or names one that it cannot have. Nothing of it counts
)

// Why sale.sale_sent has all of what came. UnknownFields is there too, only for what came first with its event.
const (
	OtherFields = "other_fields"   // the event came before, and only what a Bill has no field for was not the same
	Unreadable  = "unreadable"     // no JSON of a bill, or it leaves out what would become 0 or an empty text
	Cut         = "unreadable_cut" // no JSON, and it had a prescription: nothing from that on is kept, so nobody can tell what else there was
	TooMuch     = "too_much"       // more lines, lots or letters than a bill can have
	EventWrong  = "event_wrong"    // the device gave no event_id
	Failed      = "failed"         // it could be read, and this program failed. The log has the cause
)

// Why people have to look at a return that a device made without the server (offline_return.go), or at its place in the bill. It is recorded with the money that was given.
const (
	ReturnTooMany       = "return_too_many"       // more than was left of the line, or of the lot and what still waited for it or for any, as when another device was first. What is over did not go to the stock
	ReturnNoLot         = "return_no_lot"         // the line has no lot, as it was sold before the goods came in, or never took anything from the stock. So nothing went back to it
	ReturnLineWrong     = "return_line_wrong"     // the bill has no such line
	ReturnLotUnsure     = "return_lot_unsure"     // nobody can tell from which lot of the line it is, so it is kept apart
	ReturnHeld          = "return_held"           // it says that this can be sold again, and who said so might not, nothing proves it, or some of the lot is apart, or was since, or its day is over. So it is kept apart, but for what has no lot: that moves nothing
	ReturnNotWhole      = "return_not_whole"      // it says that all of the bill was cancelled, and something is left
	ReturnAmountOther   = "return_amount_other"   // what was paid is not what the server makes of it
	ReturnPaidOther     = "return_paid_other"     // the ways do not make what was paid, or one cannot be read
	ReturnMoneyUnknown  = "return_money_unknown"  // it does not say how much was paid, so nobody can tell what else of the bill may come back
	ReturnAmountUnknown = "return_amount_unknown" // the bill does not say enough to tell, or its amounts do not add up
	ReturnTimeWrong     = "return_time_wrong"     // no time, one that is still to come, or before the sale
	ReturnClockOther    = "return_clock_other"    // as ClockOther
	ReturnNumberWrong   = "return_number_wrong"   // no number in order, one of a series that the device does not have now, or one that something else has
	ReturnReasonMissing = "return_reason_missing" // or it is none that can be kept
	ReturnUnknownFields = "return_unknown_fields" // as UnknownFields. sale.sale_return has all of it
	ReturnByNobody      = "return_staff_unknown"  // these five: as those of lookAtStaff, of who gave the money
	ReturnByStranger    = "return_staff_not_here" //
	ReturnByClosed      = "return_staff_closed"   //
	ReturnByChanged     = "return_staff_changed"  //
	ReturnByNoRight     = "return_staff_no_right" //
	// These four: as bySeller, of who gave the money. No device hears of them either.
	ReturnNotUnlocked   = "return_staff_not_unlocked"
	ReturnPINWrong      = "return_staff_pin_wrong"
	ReturnInPause       = "return_staff_in_pause"
	ReturnUnproven      = "return_staff_unproven"
	ReturnUnreadable    = "return_unreadable"     // this and the next four are only in sale.sale_sent: nothing moved, and the money is in no shift
	ReturnOther         = "return_other"          // another return came with this event before
	ReturnBillUnread    = "return_bill_unread"    // its bill came, and could not be recorded
	ReturnBillElsewhere = "return_bill_elsewhere" // another device sold the bill
	ReturnFailed        = "return_failed"         // as Failed
)

// OtherContent is what the queue says of sale.sale_other: the event came before, and what a Bill holds was not the same. sale.sale_sent
// has it too, when what a Bill has no field for was not the same either.
const OtherContent = "other_content"
