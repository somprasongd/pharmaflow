package org

import "slices"

// Right is one thing that a person may do in a shop. Its text is in the database and in openapi.yaml, so it
// never changes.
type Right string

// Role is what a person is in a shop. One person can have several.
type Role string

const (
	Owner      Role = "owner"
	Pharmacist Role = "pharmacist"
	Assistant  Role = "assistant"
	Accountant Role = "accountant"
)

// Roles in the order of the table in docs/design/03-screens-permissions.md section 3.
var Roles = []Role{Owner, Pharmacist, Assistant, Accountant}

// Limit is what a right alone does not say. The server checks only that the caller has the right: the module
// that does the work holds the limit.
type Limit uint8

const (
	// Licensed: only for a person with a licence number (note 1). This one is held here and by the database.
	Licensed Limit = 1 << iota
	// Logged: every use leaves a line about who looked at whose data (note 2, and the history of a customer).
	Logged
	// OwnerOpens: somebody with ManageShop opens the page, then the pharmacist enters their PIN (note 3).
	OwnerOpens
	// Employer: only for the legal entity that employs the person (note 4).
	Employer
	// NotOwn: not for the wages of the person who holds the right.
	NotOwn
)

// The rights that Go code names. The others are used by their text in openapi.yaml.
const (
	Sell       Right = "sell"
	Dispense   Right = "dispense-controlled"
	ViewCost   Right = "view-cost"
	ManageShop Right = "manage-shop"
	ViewHealth Right = "view-health"
	OpenHealth Right = "open-health-when-needed"
	Classify   Right = "classify-drugs"
	EditGoods  Right = "edit-products"
	EditPrices Right = "edit-prices"

	ViewAllergies  Right = "view-allergies"
	PriceOnReceipt Right = "price-on-receipt"
	ExceedDiscount Right = "exceed-discount-limit" // and set a price for one line
	OverrideSafety Right = "override-safety-gate"  // allergies and the others for the patient
	ViewSales      Right = "view-sales-report"

	ReceiveGoods Right = "receive-goods"
	PaySuppliers Right = "pay-suppliers"
	AdjustStock  Right = "adjust-stock"
	CountStock   Right = "count-stock"
	Refund       Right = "refund"             // and void a bill, and close what waits about one
	ManageCash   Right = "manage-cash"        // money in and out of a shift
	ViewExpected Right = "view-expected-cash" // what should be in the drawer, and all that tells it

	ViewCustomers Right = "view-customers" // their names and phones, and add and change one

	EditRegister Right = "edit-drug-register" // and what a prescription lacks for it

	RecordDuty Right = "record-duty-pharmacists" // who is in charge of the shop, or stands in (post.go)

	enableUnverified Right = "enable-unverified"          // opens a topic about prices or labels (topics.go)
	enableClinical   Right = "enable-unverified-clinical" // opens a topic about treatment or tramadol
)

type line struct {
	text   string // the first cell in document 03, without marks and links
	rights []right
}

type right struct {
	id     Right
	name   string // for the screen. Empty: the text of the line
	roles  []Role // who has it without a change for one person
	limits Limit
}

func of(roles ...Role) []Role { return roles }

// table is the table in docs/design/03-screens-permissions.md section 3, line by line. A line with a cell that
// is more than yes or no has a right for each part. A test reads the document and compares every cell.
// A new right with Licensed also goes into a migration, in needs_licence of org.staff_permission.
var table = []line{
	{"ขายสินค้าทั่วไป", []right{{Sell, "", of(Owner, Pharmacist, Assistant), 0}}},
	{"ส่งมอบยาอันตราย/ควบคุมพิเศษ", []right{{Dispense, "", of(Pharmacist), Licensed}}},
	{"ข้ามด่านความปลอดภัยและ ขย.", []right{{OverrideSafety, "", of(Pharmacist), Licensed}}},
	{"แก้ราคา/ส่วนลดเกินเพดาน", []right{{ExceedDiscount, "", of(Owner, Pharmacist), 0}}},
	{"ข้ามวงเงินเครดิต", []right{{"exceed-credit-limit", "", of(Owner), 0}}},
	{"คืนเงิน ยกเลิกบิล", []right{{Refund, "", of(Owner, Pharmacist), 0}}},
	{"เปิดลิ้นชักโดยไม่ขาย", []right{{"open-drawer", "", of(Owner, Pharmacist), 0}}},
	{"เห็นยอดที่ควรมีตอนปิดรอบ", []right{{"view-expected-cash", "", of(Owner, Pharmacist), 0}}},
	{"แก้ทะเบียนสินค้า ที่เก็บ และแผนผังร้าน", []right{{"edit-products", "", of(Owner, Pharmacist), 0}}},
	{"กำหนดประเภทยา ตรวจฉลาก ตัวยา รูปแบบยา และจำนวนเม็ด ขวด มิลลิลิตรต่อหน่วย", []right{{"classify-drugs", "", of(Pharmacist), Licensed}}},
	{"แก้ทุนและราคาขาย", []right{{EditPrices, "", of(Owner, Pharmacist), 0}}},
	{"เห็นทุนและกำไร", []right{{ViewCost, "", of(Owner, Pharmacist, Accountant), 0}}},
	{"เงินเข้า–ออกรอบขาย", []right{{"manage-cash", "", of(Owner, Pharmacist), 0}}},
	{"รับชำระหนี้ลูกค้า", []right{{"receive-debts", "", of(Owner, Pharmacist, Assistant, Accountant), 0}}},
	{"จ่ายผู้ขาย บันทึกค่าใช้จ่าย", []right{{"pay-suppliers", "", of(Owner, Accountant), 0}}},
	{"ดูและคิดค่าแรงของทุกคน ใส่รายการเพิ่ม/หัก แก้ภาษีที่ร่าง (ยกเว้นของตัวเอง)", []right{{"prepare-payroll", "", of(Owner, Accountant), Employer | NotOwn}}},
	{"ยืนยันเวลาและวันลา ตั้งอัตราค่าจ้าง ตั้งอัตราค่าคอม ปิดงวดค่าแรง", []right{{"approve-payroll", "", of(Owner), Employer}}},
	{"ลงเวลา ขอลา ดูสลิปของตัวเอง", []right{{"own-attendance", "", of(Owner, Pharmacist, Assistant, Accountant), Employer}}},
	{"รับเข้า แก้ล็อต/วันหมดอายุ", []right{{"receive-goods", "", of(Owner, Pharmacist, Assistant), 0}}},
	{"เห็นทุนเดิมและตั้งราคาขายตอนรับเข้า", []right{{PriceOnReceipt, "", of(Owner, Pharmacist), 0}}},
	{"สร้างสินค้าชั่วคราวที่หน้าขาย", []right{{"add-temporary-products", "", of(Owner, Pharmacist, Assistant), 0}}},
	{"ปรับสต็อก ปิดงวดนับ ทำลาย", []right{{"adjust-stock", "", of(Owner, Pharmacist), 0}}},
	{"นับสต็อก ลงอุณหภูมิ", []right{{"count-stock", "", of(Owner, Pharmacist, Assistant), 0}}},
	{"อนุมัติสั่งซื้อ", []right{{"approve-orders", "", of(Owner), 0}}},
	{"บันทึกเภสัชกรผู้มีหน้าที่ปฏิบัติการและผู้แทนของสาขา", []right{{"record-duty-pharmacists", "", of(Owner), 0}}},
	{"ดู เพิ่ม และแก้ชื่อกับเบอร์ของลูกค้า และดูประวัติซื้อเฉพาะลูกค้าที่ยินยอมเรื่องสุขภาพ ลงบันทึกทุกครั้งที่เปิดประวัติ (04 ข้อ 5)", []right{
		{"view-customers", "ดู เพิ่ม และแก้ชื่อกับเบอร์ของลูกค้า ดูเลขบิล วันที่ และยอดของลูกค้าทุกคนถ้าดูบิลได้ และดูประวัติซื้อของลูกค้าที่ยินยอม", of(Owner, Pharmacist, Assistant), Logged}}},
	{"ดูข้อมูลสุขภาพอื่น นอกจากประวัติซื้อ", []right{
		{ViewAllergies, "ดูแพ้ยา", of(Pharmacist, Assistant), 0},
		{ViewHealth, "ดูข้อมูลสุขภาพทั้งหมด", of(Pharmacist), 0},
		{OpenHealth, "เปิดข้อมูลสุขภาพเมื่อจำเป็น ลงบันทึกทุกครั้ง", of(Owner), Logged}}},
	{"บันทึกความยินยอมเรื่องสุขภาพ และรับการถอนหรือคำตอบว่าไม่ยินยอม ซึ่งมีผลทันที (04 ข้อ 5)", []right{
		{"record-health-consent", "บันทึกความยินยอมเรื่องสุขภาพ และรับการถอน", of(Owner, Pharmacist, Assistant), 0}}},
	{"รับทราบการถอนหรือไม่ยินยอมเรื่องสุขภาพ แล้วลบข้อมูลที่ล็อกไว้", []right{{"erase-locked-health", "", of(Pharmacist), Licensed}}},
	{"กำหนดระยะเวลาเก็บและข้อความประกาศของข้อมูลสุขภาพ ลดระยะเวลาต้องให้เภสัชกรใส่ PIN ยืนยัน", []right{
		{"set-health-retention", "กำหนดระยะเวลาเก็บและข้อความประกาศของข้อมูลสุขภาพ", of(Owner), 0}}},
	{"รายงานยอดขาย การเงิน ภาษี", []right{
		{"view-sales-today", "ดูยอดขายของวันนี้", of(Owner, Pharmacist, Assistant, Accountant), 0},
		{ViewSales, "ดูรายงานยอดขาย", of(Owner, Pharmacist, Accountant), 0},
		{"view-financial-reports", "ดูรายงานการเงินและภาษี", of(Owner, Accountant), 0}}},
	{"พิมพ์/แก้ ขย.", []right{
		{"view-drug-register", "ดู ขย.", of(Owner, Pharmacist, Accountant), 0},
		{EditRegister, "พิมพ์และแก้ ขย.", of(Pharmacist), Licensed}}},
	{"สร้างไฟล์ Track and Trace (มีเลขบัตรเต็ม)", []right{{"track-and-trace", "", of(Pharmacist), Licensed}}},
	{"ส่งออกไฟล์", []right{{"export-files", "", of(Owner, Pharmacist, Accountant), 0}}},
	{"พนักงาน ตั้งค่า สำรอง นำเข้า อัปเดตรุ่น", []right{{ManageShop, "", of(Owner), 0}}},
	{"ดูเนื้อหายาที่เปลี่ยนหลังอัปเดตโปรแกรม (ไม่เปลี่ยนข้อที่ตรวจแล้วจนเภสัชกรเลือก แต่ข้อเร่งด่วนของข้อที่ตรวจแล้วกั้นพิมพ์ทันที)", []right{
		{"view-drug-content-changes", "ดูเนื้อหายาที่เปลี่ยนหลังอัปเดตโปรแกรม", of(Owner, Pharmacist), 0}}},
	{"เปิดตัวเลือกที่ยังไม่ยืนยัน: ราคายา ฉลากภาษาเดียว", []right{{enableUnverified, "", of(Owner), 0}}},
	{"เปิดตัวเลือกที่ยังไม่ยืนยัน: INR น้ำหนักเด็ก ทรามาดอล", []right{{enableClinical, "", of(Pharmacist), Licensed | OwnerOpens}}},
	{"ปิด PIN ครั้งที่สองหลังดูคำเตือนจากแฟ้ม มีผลเฉพาะเภสัชกรที่ยอมรับเอง (06 ข้อ 2)", []right{
		{"skip-second-pin", "ปิด PIN ครั้งที่สองหลังดูคำเตือนจากแฟ้ม", of(Pharmacist), Licensed | OwnerOpens}}},
}

var known = func() map[Right]right {
	all := map[Right]right{}
	for _, l := range table {
		for _, r := range l.rights {
			if r.name == "" {
				r.name = l.text
			}
			all[r.id] = r
		}
	}
	return all
}()

// Known reports whether there is such a right, for the names in openapi.yaml.
func Known(r Right) bool { _, ok := known[r]; return ok }

// lastDay is until when somebody has a role or a right: 2026-12-31, forever, or "" for not at all. A later one is
// the greater text.
type lastDay string

const forever lastDay = "~"

func lastDayOf(validUntil *string) lastDay {
	if validUntil == nil {
		return forever
	}
	return lastDay(*validUntil)
}

// person is what decides the rights of somebody in one shop.
type person struct {
	licensed bool
	roles    []staffRole
	given    []Right
	taken    []Right
}

// until is the last day in a role, "" for somebody who does not have it.
func (p person) until(role Role) lastDay {
	for _, r := range p.roles {
		if r.role == role {
			return lastDayOf(r.validUntil)
		}
	}
	return ""
}

// stays is the last day in this shop.
func (p person) stays() (last lastDay) {
	for _, r := range p.roles {
		last = max(last, lastDayOf(r.validUntil))
	}
	return last
}

// rights that this person really has: those of every role, and then what is changed for this one person. Each lasts as
// long as the longest role that gives it. One that is given alone lasts as long as the person stays.
func (p person) rights() map[Right]lastDay {
	held := map[Right]lastDay{}
	for id, r := range known {
		var last lastDay
		switch {
		case r.limits&Licensed != 0 && !p.licensed, slices.Contains(p.taken, id):
		case slices.Contains(p.given, id):
			last = p.stays()
		default:
			for _, role := range r.roles {
				last = max(last, p.until(role))
			}
		}
		if last != "" {
			held[id] = last
		}
	}
	return held
}
