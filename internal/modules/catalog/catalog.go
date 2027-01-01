// Package catalog looks after the products of the shops: what each one is, what is in it and in which units it is
// counted. The whole group shares them, and each shop says which of them it sells and where it keeps them. A shop
// types them itself or copies them from the central data, and sets its own prices. Categories come later.
//
// What nobody knows is null here and "ไม่ทราบ" on the screen. A product whose kind or legal class is not known, and a drug
// that waits for a pharmacist, cannot be sold. A copy of a drug of the central data can, and is shown as not checked until a
// pharmacist confirms it (ADR 0038).
package catalog

import (
	"context"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

type Service struct {
	db    *db.DB
	drugs *drugref.Service
	moved Moved
	other DrugChanged // nil: nobody has to know

	hadLots Moved // as Merging says

	likeWithin time.Duration // how long comparing the names of one product with those of drugs may take
}

// Moved reports whether anything of a product was ever in stock. The module of the stock knows, and this one may not call
// it, so who puts the server together passes it on.
type Moved func(ctx context.Context, r db.Reader, product int64) (bool, error)

func New(d *db.DB, drugs *drugref.Service, moved Moved) *Service {
	return &Service{db: d, drugs: drugs, moved: moved, likeWithin: 2 * time.Second}
}

// DrugChanged is told, in the transaction that saves it, that what is in a product, its form, its route or its strength is another now, or a name or its registration number when not every ingredient and strength is known.
type DrugChanged func(ctx context.Context, tx *db.Tx, product int64) error

// Telling is the service that also tells that, for a module that this one may not call.
func (s *Service) Telling(other DrugChanged) *Service {
	told := *s
	told.other = other
	return &told
}

// Sentences say in Thai what each action in the audit log means, for the page that shows it.
var Sentences = map[string]string{
	productAdded:       "เพิ่มสินค้า",
	productCopied:      "เพิ่มสินค้าจากฐานกลาง",
	productChanged:     "แก้ข้อมูลสินค้า",
	productChecked:     "ยืนยันชนิด ประเภทยา และตัวยาของสินค้า",
	productLooked:      "ดูสินค้าที่เพิ่มจากหน้าขายแล้ว ไม่ได้แก้อะไร",
	productRight:       "ยืนยันสินค้าที่เพิ่มจากหน้าขาย พร้อมบาร์โค้ด",
	productMerged:      "รวมสินค้าที่เพิ่มจากหน้าขายเข้ากับสินค้าของร้าน",
	productSplit:       "แยกสินค้าที่รวมไว้",
	productPutInShop:   "เปิดขายสินค้าในสาขา",
	productShopChanged: "แก้ที่เก็บ จุดสั่งซื้อ หรือปุ่มขายบ่อยของสินค้า",
	productSuspended:   "ระงับขายสินค้า",
	productResumed:     "เลิกระงับขายสินค้า",
	unitAdded:          "เพิ่มหน่วยของสินค้า",
	unitChanged:        "แก้หน่วยของสินค้า",
	unitRetired:        "เลิกใช้หน่วยของสินค้า",
	barcodeAdded:       "ผูกบาร์โค้ดกับหน่วยของสินค้า",
	barcodeConfirmed:   "ยืนยันบาร์โค้ดของสินค้า",
	barcodeRemoved:     "ถอดบาร์โค้ดออกจากสินค้า",
	priceSet:           "ตั้งราคาขายของสินค้า",
	priceStopped:       "เลิกใช้ราคาขายของสินค้า",
	priceCancelled:     "ยกเลิกราคาขายที่ตั้งไว้ล่วงหน้า",
	pictureChanged:     "ใส่หรือเปลี่ยนรูปสินค้า",
	pictureKept:        "ยืนยันว่ารูปยังตรงกับสินค้า",
	pictureRemoved:     "ลบรูปสินค้า",
	pictureSent:        "ส่งรูปสินค้าให้คนที่มีสิทธิ์กดรับ",
	pictureTaken:       "รับรูปสินค้าที่มีคนส่งมา",
	pictureDeclined:    "ไม่รับรูปสินค้าที่มีคนส่งมา",
}

const (
	productAdded       = "product.added"
	productCopied      = "product.copied"
	productChanged     = "product.changed"
	productChecked     = "product.checked"
	productLooked      = "product.looked_at"
	productRight       = "product.from_till_confirmed"
	productMerged      = "product.merged"
	productSplit       = "product.split"
	productPutInShop   = "product.put_in_shop"
	productShopChanged = "product.shop_changed"
	productSuspended   = "product.suspended"
	productResumed     = "product.resumed"
	unitAdded          = "product.unit_added"
	unitChanged        = "product.unit_changed"
	unitRetired        = "product.unit_retired"
	barcodeAdded       = "product.barcode_added"
	barcodeConfirmed   = "product.barcode_confirmed"
	barcodeRemoved     = "product.barcode_removed"
	priceSet           = "product.price_set"
	priceStopped       = "product.price_stopped"
	priceCancelled     = "product.price_cancelled"
	pictureChanged     = "product.picture_changed"
	pictureKept        = "product.picture_kept"
	pictureRemoved     = "product.picture_removed"
	pictureSent        = "product.picture_sent"
	pictureTaken       = "product.picture_taken"
	pictureDeclined    = "product.picture_declined"
)
