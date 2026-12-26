// Package catalog looks after the products of the shops: what each one is, what is in it and in which units it is
// counted. The whole group shares them. For now a shop types them itself; copying them from the central data is issue 28,
// and barcodes, prices, categories and what each branch sells come later.
//
// What nobody knows is null here and "ไม่ทราบ" on the screen. A product whose kind or legal class is not known, and a drug
// that no pharmacist has confirmed, cannot be sold.
package catalog

import (
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

type Service struct {
	db    *db.DB
	drugs *drugref.Service
}

func New(d *db.DB, drugs *drugref.Service) *Service { return &Service{d, drugs} }

// Sentences say in Thai what each action in the audit log means, for the page that shows it.
var Sentences = map[string]string{
	productAdded:   "เพิ่มสินค้า",
	productChanged: "แก้ข้อมูลสินค้า",
	productChecked: "ยืนยันชนิด ประเภทยา และตัวยาของสินค้า",
}

const (
	productAdded   = "product.added"
	productChanged = "product.changed"
	productChecked = "product.checked"
)
