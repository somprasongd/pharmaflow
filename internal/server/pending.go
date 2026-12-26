package server

import (
	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/report"
)

// pending is every kind of pending work and who counts it. A module that has something to do adds it here.
var pending = []report.Source{
	{Kind: "product.waiting", Title: "สินค้าที่รอเภสัชกรยืนยัน ยังขายไม่ได้", OpenAt: "/catalog/products?status=cannot_sell", Urgent: true,
		Needs: []org.Right{org.EditGoods, org.Classify}, Count: catalog.CountWaiting}, // both, as confirming a product needs
	{Kind: "product.unchecked", Title: "ยาที่ขายได้แต่ยังไม่ตรวจ", OpenAt: "/catalog/products?status=can_sell&kind=drug&unchecked=true",
		Needs: []org.Right{org.EditGoods, org.Classify}, Count: catalog.CountUnchecked},
	{Kind: "topic.unconfirmed", Title: "เรื่องที่ร้านเปิดใช้แต่ยังไม่มีคนยืนยัน", OpenAt: "/settings/shop",
		Needs: []org.Right{org.ManageShop}, Count: org.CountUnconfirmed},
}
