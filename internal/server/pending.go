package server

import (
	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase"
	"github.com/somprasongd/pharmaflow/internal/modules/report"
	"github.com/somprasongd/pharmaflow/internal/modules/sale"
)

// pending is every kind of pending work and who counts it. A module that has something to do adds it here.
var pending = []report.Source{
	{Kind: "product.waiting", Title: "สินค้าที่รอเภสัชกรยืนยัน ยังขายไม่ได้", OpenAt: "/catalog/products?status=cannot_sell", Urgent: true,
		Needs: []org.Right{org.EditGoods, org.Classify}, Count: catalog.CountWaiting}, // both, as confirming a product needs
	{Kind: "product.kind_unknown", Title: "สินค้าที่ยังไม่ระบุชนิด ยังขายไม่ได้", OpenAt: "/catalog/products?status=cannot_sell", Urgent: true, // the list has no filter for these alone
		Needs: []org.Right{org.EditGoods}, Count: catalog.CountKindUnknown},
	{Kind: "product.unchecked", Title: "สินค้าที่ขายได้แต่ยังไม่ตรวจ", OpenAt: "/catalog/products?status=can_sell&unchecked=true",
		Needs: []org.Right{org.EditGoods, org.Classify}, Count: catalog.CountUnchecked},
	{Kind: "product.picture_waiting", Title: "รูปสินค้าที่มีคนส่งมา รอกดรับหรือไม่รับ", OpenAt: "/catalog/waiting-pictures", // the page comes with the other part of #375
		Needs: []org.Right{org.EditGoods}, Count: catalog.CountWaitingPictures},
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
	{Kind: "receipt.price_proposed", Title: "ราคาขายใหม่จากใบรับที่รอรับหรือไม่รับ", OpenAt: "/stock/price-proposals", // the page comes with #274
		Needs: []org.Right{org.PriceOnReceipt}, Count: purchase.CountProposals},
	{Kind: "bill.to_check", Title: "บิลที่รอคนตรวจ", OpenAt: "/sale/bill-queue", // the page comes with #299
		Needs: []org.Right{org.Refund}, Count: sale.CountToClose},
}
