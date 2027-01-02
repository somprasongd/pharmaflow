// Package org looks after the shop itself: its staff, their roles and rights, and who is signed in on which device now;
// settings, time clock and closing of periods later. It knows nothing about wages: that is payroll.
package org

import (
	"context"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

type Service struct {
	db *db.DB
	// How many hashes run at once: for a device that is signed in, and for a password from any browser. Apart, so that
	// nobody outside takes the place of a PIN.
	inside, outside slots
}

func New(d *db.DB) *Service { return &Service{d, make(slots, 2), make(slots, 1)} }

// labelSeen is of the package sale: somebody saw for whom a label was (LBL-04/S18).
const labelSeen = "label.person_seen"

// Sentences say in Thai what each action in the audit log means, for the page that shows it.
var Sentences = map[string]string{
	staffAdded:       "เพิ่มพนักงาน",
	staffChanged:     "แก้ข้อมูล บทบาท หรือสิทธิ์ของพนักงาน",
	staffDeactivated: "ปิดการใช้งานพนักงาน",
	staffReactivated: "เปิดการใช้งานพนักงานอีกครั้ง",
	shopCreated:      "ตั้งร้านครั้งแรก",
	deviceSignedIn:   "ให้เครื่องเข้าใช้ด้วยบัญชีเจ้าของ",
	deviceSignedOut:  "ให้เครื่องออกจากการเข้าใช้",
	deviceRenamed:    "แก้ชื่อเครื่อง",
	deviceRevoked:    "เพิกถอนเครื่อง",
	pinCodeIssued:    "ออกรหัสตั้ง PIN",
	pinSet:           "ตั้งหรือเปลี่ยน PIN ของตัวเอง",
	pauseLifted:      "ปลดพักหลังใส่ PIN ผิดหลายครั้ง",
	accountChanged:   "เปลี่ยนรหัสผ่านของบัญชีเจ้าของ",
	shopChanged:      "แก้ข้อมูลร้าน",
	licenceChanged:   "แก้เลขใบอนุญาตหรือเวลาทำการตามใบอนุญาตของร้าน",
	entityChanged:    "แก้ข้อมูลนิติบุคคล ซึ่งใช้ร่วมกันทุกสาขา",
	vatChanged:       "เปลี่ยนการจด VAT หรืออัตรา VAT ของนิติบุคคล",
	logoChanged:      "เปลี่ยนโลโก้ของร้าน",
	logoRemoved:      "เอาโลโก้ของร้านออก",

	themeChanged:          "เปลี่ยนธีมสีของร้าน",
	pharmacistLockChanged: "เปลี่ยนเวลาล็อกจอของเภสัชกร",
	otherLockChanged:      "เปลี่ยนเวลาล็อกจอของคนที่ไม่ใช่เภสัชกร",
	costTimesChanged:      "เปลี่ยนเกณฑ์เตือนทุนต่างจากครั้งก่อน",
	markupTimesChanged:    "เปลี่ยนเกณฑ์เตือนราคาขายสูงกว่าทุน",
	lossTimesChanged:      "เปลี่ยนเกณฑ์เตือนทุนสูงกว่าราคาขาย",
	quantityTimesChanged:  "เปลี่ยนเกณฑ์เตือนจำนวนรับมากกว่าที่เคย",
	cashRoundingChanged:   "เปลี่ยนการปัดเศษเงินสด หน่วยเป็นสตางค์",
	showPicturesChanged:   "เปลี่ยนการแสดงรูปสินค้าบนหน้าขาย",
	overCeilingChanged:    "เปิดหรือปิดการกั้นเมื่อลดเกินเพดาน",
	pinAgainChanged:       "เปิดหรือปิดการให้เภสัชกรที่ขายเองใส่ PIN ใหม่ทุก 30 นาที",
	channelAdded:          "เพิ่มช่องทางรับเงิน",
	channelChanged:        "แก้ เลิกใช้ หรือเปิดใช้ช่องทางรับเงิน",
	colorModeChanged:      "เปลี่ยนโหมดสีของเครื่อง",
	"bill.returned":       "คืนสินค้าจากบิล",                           // of the package sale
	"bill.reasons_seen":   "เปิดดูเหตุผลที่เภสัชกรข้ามด่านความปลอดภัย", // the same
	"bill.paper_filled":   "เติมใบสั่งยาของบิล",                        // the same
	"bill.paper_seen":     "เปิดดูใบสั่งยาของบิล",                      // the same
	"bill.picture_came":   "เครื่องขายส่งรูปใบสั่งยา",                  // the same
	"bill.picture_seen":   "เปิดดูรูปใบสั่งยาของบิล",                   // the same
	labelSeen:             "เปิดดูฉลากที่มีชื่อหรืออายุผู้รับยา",       // the same
	"cutoff_plan.changed": "แก้เวลาปิดยอดของสาขา",                      // of the package cash
	postAdded:             "บันทึกเภสัชกรผู้มีหน้าที่ปฏิบัติการหรือผู้แทน",
	postChanged:           "แก้รายการเภสัชกรผู้มีหน้าที่ปฏิบัติการหรือผู้แทน",
	postCancelled:         "ยกเลิกรายการเภสัชกรผู้มีหน้าที่ปฏิบัติการหรือผู้แทน",

	DrugItemDiscount.action(): aboutTopic + "ลดราคายาทีละรายการ",
	DrugBulkPrice.action():    aboutTopic + "ราคาซื้อมากใช้กับยา",
	DrugBillDiscount.action(): aboutTopic + "ส่วนลดท้ายบิลรวมค่ายา",
	SellTramadol.action():     aboutTopic + "ร้านนี้ขายทรามาดอล",

	DrugItemDiscount.attached(): aboutFile + "ลดราคายาทีละรายการ",
	DrugBulkPrice.attached():    aboutFile + "ราคาซื้อมากใช้กับยา",
	DrugBillDiscount.attached(): aboutFile + "ส่วนลดท้ายบิลรวมค่ายา",
	SellTramadol.attached():     aboutFile + "ร้านนี้ขายทรามาดอล",
	onScreenOf:                  "ใส่ PIN บนจอที่คนนี้ปลดล็อกไว้",
}

const aboutFile = "แนบไฟล์กับคำตอบของเรื่องที่ยังไม่มีคนยืนยัน: "

const aboutTopic = "เปิด ปิด หรือบันทึกคำตอบของเรื่องที่ยังไม่มีคนยืนยัน: "

const (
	staffAdded       = "staff.added"
	staffChanged     = "staff.changed"
	staffDeactivated = "staff.deactivated"
	staffReactivated = "staff.reactivated"
	shopCreated      = "shop.created"
	deviceSignedIn   = "device.signed_in"
	deviceSignedOut  = "device.signed_out"
	deviceRenamed    = "device.renamed"
	deviceRevoked    = "device.revoked"
	pinCodeIssued    = "pin.code_issued"
	pinSet           = "pin.set"
	pauseLifted      = "pin.pause_lifted"
	accountChanged   = "account.password_changed"
	shopChanged      = "details.shop_changed"
	licenceChanged   = "details.licence_changed"
	entityChanged    = "details.entity_changed"
	vatChanged       = "details.vat_changed"
	logoChanged      = "logo.changed"
	logoRemoved      = "logo.removed"
	onScreenOf       = "unconfirmed.on_screen_of"

	themeChanged          = "settings.theme_changed"
	pharmacistLockChanged = "settings.pharmacist_lock_changed"
	otherLockChanged      = "settings.other_lock_changed"
	costTimesChanged      = "settings.unusual_cost_changed"
	markupTimesChanged    = "settings.unusual_markup_changed"
	lossTimesChanged      = "settings.unusual_loss_changed"
	quantityTimesChanged  = "settings.unusual_quantity_changed"
	cashRoundingChanged   = "settings.cash_rounding_changed"
	showPicturesChanged   = "settings.show_pictures_changed"
	overCeilingChanged    = "settings.block_over_ceiling_changed"
	pinAgainChanged       = "settings.ask_pin_again_changed"
	channelAdded          = "pay_channel.added"
	channelChanged        = "pay_channel.changed"
	colorModeChanged      = "settings.color_mode_changed"
	postAdded             = "pharmacist_post.added"
	postChanged           = "pharmacist_post.changed"
	postCancelled         = "pharmacist_post.cancelled"
)

// Caller is who sent a request, in which shop, and what they may do there.
type Caller struct {
	Session
	// OwnBillsOnly: this person sees only the bills that they sold.
	OwnBillsOnly bool
	rights       map[Right]lastDay
}

// May reports whether the caller has a right. Leave out of an answer what a caller may not see: hiding it on
// the screen is not enough. A right with a Limit needs more than this.
func (c Caller) May(r Right) bool { return c.rights[r] != "" }

// SeesBills reports whether they may open bills at all: who sells, or may see the sales report, which these bills add up to.
func (c Caller) SeesBills() bool { return c.May(Sell) || c.May(ViewSales) }

var (
	errSignedOut = problem.New(problem.SignedOut, "signed_out", "ยังไม่ได้เข้าใช้")
	errNoShop    = problem.New(problem.NotFound, "not_found", "ไม่พบรายการที่เรียก")
)

// Caller reads the rights of who for this one request, so a change holds from the next one. Who comes from
// signing in, never from the request. A person who may enter no shop, or is closed, is as good as signed
// out. One who may enter only other shops gets the same answer as for a shop that does not exist.
func (s *Service) Caller(ctx context.Context, who db.Actor) (Caller, error) {
	shops, err := s.db.ShopsOf(ctx, who.Staff)
	switch {
	case err != nil:
		return Caller{}, err
	case len(shops) == 0:
		return Caller{}, errSignedOut
	case !slices.Contains(shops, who.Shop):
		return Caller{}, errNoShop
	}
	var c Caller
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) (err error) {
		c, err = callerIn(ctx, r)
		return err
	})
	return c, err
}

func callerIn(ctx context.Context, r db.Reader) (Caller, error) {
	c := Caller{Session: Session{Actor: r.Actor()}}
	now, err := orgdb.New(r).Working(ctx, c.Staff)
	if db.NoRow(err) { // closed after the shops were asked for
		return c, errSignedOut
	} else if err != nil {
		return c, err
	}
	c.OwnBillsOnly = now.SalesScope == ownBills
	c.rights = personOf(now).rights()
	return c, nil
}

// ShopNow is the shop of a transaction.
type ShopNow struct {
	Name        string
	LegalEntity int64
}

// CallerNow is what the person of r may do in the shop of r, and that shop. For a question of another module about several shops,
// each in a transaction of its own.
func CallerNow(ctx context.Context, r db.Reader) (Caller, ShopNow, error) {
	c, err := callerIn(ctx, r)
	if err != nil {
		return c, ShopNow{}, err
	}
	shop, err := orgdb.New(r).ShopNow(ctx)
	return c, ShopNow{Name: shop.Name, LegalEntity: shop.LegalEntityID}, err
}

func personOf(now orgdb.WorkingRow) person {
	p := person{licensed: now.Licensed, given: texts[Right](now.Given), taken: texts[Right](now.Taken)}
	for i, role := range now.Roles {
		p.roles = append(p.roles, staffRole{Role(role), day(now.LastDays[i])})
	}
	return p
}

func texts[T ~string](all []string) []T {
	out := make([]T, len(all))
	for i, one := range all {
		out[i] = T(one)
	}
	return out
}

// Everyone is who can use the program in the shop of the transaction now, by their numbers, with what they may do: the one that asks,
// and whoever works there and has a PIN to unlock a device with. It asks for each of them, so it is for a command and for a count, not
// for each row of a list.
func Everyone(ctx context.Context, r db.Reader) (map[int64]Caller, error) {
	q, all := orgdb.New(r), map[int64]Caller{}
	staff, err := q.ListStaff(ctx)
	for _, one := range staff {
		now, err := q.Working(ctx, one.ID)
		if db.NoRow(err) { // closed
			continue
		} else if err != nil {
			return nil, err
		}
		if hasPin, err := q.HasPin(ctx, one.ID); err != nil {
			return nil, err
		} else if !hasPin && one.ID != r.Actor().Staff {
			continue
		}
		all[one.ID] = Caller{Session{Actor: db.Actor{Shop: r.Actor().Shop, Staff: one.ID}}, now.SalesScope == ownBills, personOf(now).rights()}
	}
	return all, err
}

type callerKey struct{}

// WithCaller gives the caller to the HTTP handler of a module. Only internal/server calls it.
func WithCaller(ctx context.Context, c Caller) context.Context {
	return context.WithValue(ctx, callerKey{}, c)
}

// CallerOf is for http.go of a module, which passes it on as a parameter. Without a caller it has no rights,
// and platform/db opens nothing for it.
func CallerOf(ctx context.Context) Caller {
	c, _ := ctx.Value(callerKey{}).(Caller)
	return c
}
