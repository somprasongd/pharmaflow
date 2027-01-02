package server

import (
	"cmp"
	"context"
	"fmt"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/customer"
	"github.com/somprasongd/pharmaflow/internal/modules/label"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase"
	"github.com/somprasongd/pharmaflow/internal/modules/report"
	"github.com/somprasongd/pharmaflow/internal/modules/sale"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// pending is every kind of pending work and who counts it. A module that has something to do adds it here.
var pending = []report.Source{
	{Kind: "product.waiting", Title: "สินค้าที่รอเภสัชกรยืนยัน ยังขายไม่ได้", OpenAt: "/catalog/products?status=cannot_sell", Urgent: true,
		Needs: []org.Right{org.EditGoods, org.Classify}, Count: catalog.CountWaiting}, // both, as confirming a product needs
	{Kind: "product.kind_unknown", Title: "สินค้าที่ยังไม่ระบุชนิด ยังขายไม่ได้", OpenAt: "/catalog/products?status=cannot_sell", Urgent: true, // the list has no filter for these alone
		Needs: []org.Right{org.EditGoods}, Count: catalog.CountKindUnknown},
	{Kind: "product.unchecked", Title: "สินค้าที่ขายได้แต่ยังไม่ตรวจ", OpenAt: "/catalog/products?status=can_sell&unchecked=true",
		Needs: []org.Right{org.EditGoods, org.Classify}, Count: catalog.CountUnchecked},
	{Kind: "product.from_till", Title: "สินค้าที่เพิ่มจากหน้าขาย ยังไม่ได้เติมข้อมูลหรือยังไม่ยืนยันบาร์โค้ด", OpenAt: "/catalog/products?fromTill=true",
		Needs: []org.Right{org.EditGoods}, List: fromTill},
	{Kind: "product.picture_waiting", Title: "รูปสินค้าที่มีคนส่งมา รอกดรับหรือไม่รับ", OpenAt: "/catalog/waiting-pictures", // the page comes with the other part of #375
		Needs: []org.Right{org.EditGoods}, Count: catalog.CountWaitingPictures},
	{Kind: "label.choose_again", Title: "สินค้าที่ต้องเลือกหรือเขียนฉลากใหม่ เพราะข้อมูลสินค้าหรือฉลากที่ใช้เปลี่ยนไป", OpenAt: "/catalog/products",
		Needs: []org.Right{org.EditGoods, org.Classify}, List: products(label.ToChooseAgain)}, // both, as the labels of a product are in its details
	{Kind: "label.own_waiting", Title: "สินค้าที่มีร่างฉลากของร้าน รอเภสัชกรรับหรือไม่รับ", OpenAt: "/catalog/products",
		Needs: []org.Right{org.EditGoods, org.Classify}, List: products(label.ToDecide)},
	{Kind: "topic.unconfirmed", Title: "เรื่องที่ร้านเปิดใช้แต่ยังไม่มีคนยืนยัน", OpenAt: "/settings/shop#topics",
		Needs: []org.Right{org.ManageShop, "enable-unverified"}, Count: org.CountUnconfirmed}, // both, as saving an answer needs
	{Kind: "topic.needs_pharmacist", Title: "เรื่องที่ร้านเปิดใช้แต่ยังไม่มีคนยืนยัน บันทึกคำตอบด้วย PIN เภสัชกร", OpenAt: "/settings/shop#topics",
		Needs: []org.Right{org.ManageShop}, Count: org.CountUnconfirmedClinical},
	{Kind: "supplier.license_incomplete", Title: "ผู้ขายที่ไม่มีเลขใบอนุญาต หรือไม่ทราบวันหมดอายุ", OpenAt: "/stock/suppliers?license=incomplete",
		Needs: []org.Right{org.ReceiveGoods}, Count: purchase.CountLicenseIncomplete},
	{Kind: "supplier.license_expired", Title: "ผู้ขายที่ใบอนุญาตหมดอายุ", OpenAt: "/stock/suppliers?license=expired",
		Needs: []org.Right{org.ReceiveGoods}, Count: purchase.CountLicenseExpired},
	{Kind: "receipt.lot_incomplete", Title: "ใบรับที่ยังขาดเลข Lot หรือวันหมดอายุ", OpenAt: "/stock/receipts?lotIncomplete=true",
		Needs: []org.Right{org.ReceiveGoods}, Count: purchase.CountLotIncomplete},
	{Kind: "stock.backorder_open", Title: "ของที่ขายไปแล้วยังไม่รู้ว่ามาจาก Lot ใด", OpenAt: "/stock/receipts?view=backorders",
		Needs: []org.Right{org.ReceiveGoods}, Count: stock.CountBackorders},
	{Kind: "receipt.price_proposed", Title: "ราคาขายใหม่จากใบรับที่รอรับหรือไม่รับ", OpenAt: "/stock/price-proposals", // the page comes with #274
		Needs: []org.Right{org.PriceOnReceipt}, Count: purchase.CountProposals},
	{Kind: "customer.alike", Title: "แฟ้มลูกค้าที่อาจเป็นคนเดียวกัน รอเภสัชกรดูว่าใช่หรือไม่", OpenAt: "/customers?view=alike", // the page comes with the other part of #682
		Needs: []org.Right{org.ViewCustomers, org.Classify}, Count: customer.CountAlike}, // both, as merging two needs
	{Kind: "bill.to_check", Title: "บิลที่รอคนตรวจ", OpenAt: "/sale/bill-queue",
		Needs: []org.Right{org.Refund}, Count: sale.CountToClose},
	{Kind: "bill.prescription_incomplete", Title: "ใบสั่งยาที่ขาดช่องของ ขย.12 หรือไม่มาถึง ในรอบหนึ่งปี", OpenAt: "/sale/bills", // the page that fills it in comes with #701
		Needs: []org.Right{org.ViewHealth, org.EditRegister}, List: papers}, // both, as filling it in needs
	{Kind: "shift.to_count_late", Title: "รอบขายที่ตัดยอดแล้ว รอนับเงินเกินเวลาที่ร้านตั้งไว้ · นับทั้งลิ้นชักครั้งเดียวที่เครื่องขายนั้น", OpenAt: "/sale/shifts?waiting=true", Urgent: true,
		AnyOf: []org.Right{org.Sell, org.ManageCash}, List: toCount(true, false)},
	{Kind: "shift.count_unknown_late", Title: "เครื่องขายที่เกินเวลานับเงินแล้ว และเซิร์ฟเวอร์ไม่ได้ข่าว · " + askDevice, OpenAt: "/sale/shifts?closed=false", Urgent: true,
		AnyOf: []org.Right{org.Sell, org.ManageCash}, List: toCount(true, true)},
	{Kind: "shift.to_count", Title: "รอบขายที่ตัดยอดแล้ว รอนับเงิน · นับทั้งลิ้นชักครั้งเดียวที่เครื่องขายนั้น", OpenAt: "/sale/shifts?waiting=true",
		AnyOf: []org.Right{org.Sell, org.ManageCash}, List: toCount(false, false)},
	{Kind: "shift.count_unknown", Title: "เครื่องขายที่ถึงเวลาปิดยอดแล้ว และเซิร์ฟเวอร์ไม่ได้ข่าว · " + askDevice, OpenAt: "/sale/shifts?closed=false",
		AnyOf: []org.Right{org.Sell, org.ManageCash}, List: toCount(false, true)},
	{Kind: "shift.not_closed", Title: "รอบขายที่เปิดค้างมาตั้งแต่ก่อนวันนี้ นับเงินแล้วปิดรอบที่เครื่องขายนั้น · ถ้าปิดที่เครื่องไปแล้ว ให้ต่อเน็ตรอส่งให้ครบ", OpenAt: "/sale/shifts?closed=false",
		AnyOf: []org.Right{org.Sell, org.ManageCash}, List: shifts(false)}, // either may close one
	{Kind: "shift.passed", Title: "รอบขายที่เซิร์ฟเวอร์ไม่ได้รับรายการปิด และปิดที่เครื่องขายไม่ได้แล้ว · เปิดดูแล้วกดรับทราบ", OpenAt: "/sale/shifts?closed=false",
		Needs: []org.Right{org.ManageCash}, List: shifts(true)},
	{Kind: "shift.kept", Title: "รายการของรอบขายที่เครื่องส่งมาแต่ใช้ไม่ได้ · ดูแล้วกดรับทราบ", OpenAt: "/sale/shifts",
		Needs: []org.Right{org.ManageCash}, Count: sale.CountShiftsKept},
}

// comparing is how long that may take for the names of them. A test has its own.
var comparing = catalog.CompareWithin

// fromTill tells of each product, and which of them its address opens. The address has them all, so the page can go on to the next.
func fromTill(ctx context.Context, r db.Reader) (out report.Listed, err error) {
	found, err := catalog.ListFromTill(ctx, r, 20, comparing)
	all, isAway := found.All, false
	mayPrice, ids := org.CallerOf(ctx).May(org.EditPrices), make([]string, len(all))
	for i, one := range all {
		ids[i] = strconv.FormatInt(one.ID, 10)
	}
	for i, one := range all {
		var says []string
		if mayPrice && one.Satang == nil {
			says = append(says, "ยังไม่ได้ตั้งราคาปลีก")
		} else if mayPrice {
			says = append(says, fmt.Sprintf("ราคาปลีก %d.%02d บาท ต่อ 1 %s", *one.Satang/100, *one.Satang%100, one.Unit))
		}
		if isAway = isAway || one.IsElsewhere; one.IsElsewhere {
			says = append(says, "เพิ่มที่สาขาอื่น")
		} else {
			says = append(says, "เครื่อง "+one.Device, "คนเพิ่ม ตามที่เครื่องบอก "+*cmp.Or(one.By, new("ไม่ทราบ")))
		}
		out.Items = append(out.Items, report.Item{Title: one.Name, Detail: strings.Join(says, " · "), Since: one.At, Badge: one.Badge, IsElsewhere: one.IsElsewhere,
			OpenAt: "/catalog/products?" + url.Values{"fromTill": {"true"}, "ids": ids, "open": ids[i : i+1]}.Encode()})
	}
	var notes []string
	if !found.IsCompared {
		notes = append(notes, "ยังเทียบชื่อยาไม่ได้ จึงเรียงตามที่ค้างนานที่สุด ดูเองก่อนยืนยันว่าเป็นยาหรือไม่")
	} else if len(all) > 0 && all[0].Badge != "" {
		notes = append(notes, "เรียงตัวที่ชื่อคล้ายยาก่อน แล้วตัวที่มีคำตรงกับชื่อยา แล้วตัวที่ค้างนานที่สุด")
	}
	if isAway {
		notes = append(notes, "ตัวที่เพิ่มที่สาขาอื่นอยู่ท้ายของแต่ละกลุ่ม")
	}
	if found.Cut > 0 {
		notes = append(notes, fmt.Sprintf("มี %d ตัวที่ชื่อยาวมาก เทียบชื่อยาได้เฉพาะช่วงแรกของชื่อ", found.Cut))
	}
	if found.IsCompared && found.N > catalog.MostCompared {
		notes = append(notes, fmt.Sprintf("เทียบชื่อยาเฉพาะ %d ตัวที่ค้างนานที่สุด ที่เหลือยังไม่ได้เทียบ", catalog.MostCompared))
	}
	out.N, out.Note = found.N, strings.Join(notes, " · ")
	return out, err
}

// products tells of no product by itself. The page shows them: the first ones, as many as fit in an address.
func products(find func(context.Context, db.Reader) ([]string, error)) func(context.Context, db.Reader) (report.Listed, error) {
	return func(ctx context.Context, r db.Reader) (out report.Listed, err error) {
		ids, err := find(ctx, r)
		if out.N = int64(len(ids)); len(ids) > 0 {
			out.More = "?" + url.Values{"ids": ids[:min(len(ids), 100)]}.Encode()
		}
		return out, err
	}
}

const askDevice = "ไปดูที่เครื่องนั้น ยังไม่ได้นับก็นับเงินทั้งลิ้นชัก นับแล้วแต่เน็ตหลุดก็ต่อเน็ตให้ส่งข้อมูล"

func papers(ctx context.Context, r db.Reader) (out report.Listed, err error) {
	all, n, err := sale.PapersToFill(ctx, r, time.Now())
	out.N = n
	for _, one := range all {
		out.Items = append(out.Items, report.Item{Title: "บิล " + cmp.Or(one.No, strconv.FormatInt(one.Bill, 10)), Detail: one.Detail, Since: &one.Since, OpenAt: fmt.Sprintf("/sale/bills?bill=%d", one.Bill)})
	}
	return out, err
}

func shifts(passed bool) func(context.Context, db.Reader) (report.Listed, error) {
	return listed(func(ctx context.Context, r db.Reader, now time.Time) ([]sale.OpenShift, int64, error) {
		return sale.OpenShifts(ctx, r, passed, now)
	})
}

func toCount(late, unknown bool) func(context.Context, db.Reader) (report.Listed, error) {
	return listed(func(ctx context.Context, r db.Reader, now time.Time) ([]sale.OpenShift, int64, error) {
		return sale.ShiftsToCount(ctx, r, late, unknown, now)
	})
}

func listed(find func(context.Context, db.Reader, time.Time) ([]sale.OpenShift, int64, error)) func(context.Context, db.Reader) (report.Listed, error) {
	return func(ctx context.Context, r db.Reader) (out report.Listed, err error) {
		now := time.Now()
		all, n, err := find(ctx, r, now)
		out.N = n
		for _, one := range all {
			out.Items = append(out.Items, report.Item{Title: one.Device, Detail: one.Detail, Since: one.Since, OpenAt: fmt.Sprintf("/sale/shifts?shift=%d", one.ID)})
		}
		if len(all) > 0 {
			out.More = sale.DaysFrom(slices.MinFunc(all, func(a, b sale.OpenShift) int { return a.Day.Compare(b.Day) }).Day, now)
		}
		return out, err
	}
}
