package org

// What the tests of this package let through, apart from the tests, so that make verify shows every change here to the
// owner (gate/S29). Add no list like this anywhere else.

// Tables and columns with entries in the audit log that the page of the trace does not show, and why. What it does show
// is in traced. A reviewer checks every line of both (docs/design/12-api-design.md section 9).
var notInTrace = map[string]string{
	"platform.file_object":    "an entry does not say the kind, which may be a prescription or a medical certificate. The job that shows changes of a file reads it from the row and lists the kinds",
	"org.staff_name_change":   "the names and licence numbers that a person had",
	"org.legal_entity_change": "the names and tax numbers that a legal entity had",
	"org.staff_pin":           "of the group: this reader never gets its rows, and no save has it together with a row of a shop",

	"catalog.product":            "of the group: this reader never gets its rows. A save that adds a product may have it together with rows of catalog.shop_product and catalog.product_price, which the page does not show either",
	"catalog.product_ingredient": "of the group: this reader never gets its rows, and no save has it together with a row of a shop",
	"catalog.product_unit":       "of the group: this reader never gets its rows. A save that adds a product may have it together with rows of catalog.shop_product and catalog.product_price, which the page does not show either",
	"catalog.product_barcode":    "of the group: this reader never gets its rows. A save that adds a product may have it together with rows of catalog.shop_product and catalog.product_price, which the page does not show either",
	"catalog.sent_picture":       "of the group: this reader never gets its rows, and no save has it together with a row of a shop",
	"catalog.till_product":       "of the group: this reader never gets its rows. A save that adds a product may have it together with rows of catalog.shop_product and catalog.product_price, which the page does not show either",
	"catalog.product_merge":      "of the group: this reader never gets its rows, and no save has it together with a row of a shop",
	"catalog.shop_product":       "the page has no kind for products yet. Only a save that adds a product has it together with rows of other tables, all of catalog, and the page shows none of those. The job with the page of products adds it (#27)",
	"catalog.product_price":      "the page has no kind for prices yet, and the history of the prices of a product has who and when. Only a save that confirms a receipt, takes a price from one, or adds a product from a till has it together with rows of other tables, and the page shows none of those",

	"label.product_label": "of the legal entity: this reader never gets its rows, and no save has it together with a row of a shop",
	"label.own_label":     "of the legal entity: this reader never gets its rows, and no save has it together with a row of a shop",
	"label.own_revision":  "of the legal entity: this reader never gets its rows, and no save has it together with a row of a shop",
	"label.own_warning":   "of the legal entity: this reader never gets its rows, and no save has it together with a row of a shop",

	"customer.customer":        "a page of the trace never shows anything of a customer (SYS-06/S27)",
	"customer.customer_access": "as customer.customer",
	"customer.customer_change": "the names and phones that a customer had",
	"customer.customer_merge":  "as customer.customer",
	"customer.customer_asked":  "as customer.customer. An entry is only that an answer was confirmed",

	"purchase.supplier":         "of the group: this reader never gets its rows, and no save has it together with a row of a shop",
	"purchase.supplier_license": "of the group: this reader never gets its rows, and no save has it together with a row of a shop",
	"purchase.supplier_change":  "the names, tax numbers, phones and addresses that a supplier had",

	"purchase.goods_receipt":          "the page has no kind for receipts yet, and an entry says that money changed, which only who may see costs may know. No save has it together with a row of another table that the page shows. The job with the page of receipts decides what it shows to whom (#36)",
	"purchase.goods_receipt_line":     "as purchase.goods_receipt, and no save has it without a row of that table",
	"purchase.goods_receipt_accepted": "as purchase.goods_receipt: which check was unusual says something about costs. No save has it together with a row of another table that the page shows",

	"purchase.goods_receipt_told": "as purchase.goods_receipt_accepted",

	"purchase.goods_receipt_unkept": "as purchase.goods_receipt, and no save has it without a row of that table. The receipt shows it (BUY-05/S45)",

	"purchase.goods_receipt_price": "as purchase.goods_receipt, and no save has it without a row of that table",

	"purchase.goods_receipt_price_decision": "the page has no kind for prices yet, as catalog.product_price, which is the only other table in a save with it. The page of the proposals decides what it shows (#274)",

	"purchase.goods_receipt_void": "the page has no kind for receipts yet, as purchase.goods_receipt. No save has it together with a row of another table, and the receipt shows who, when and why (#257)",

	"sale.queue_closing": "the page shows of a bill only its returns. No save has it together with a row of another table. The queue shows who and when once more comes for the same bill, and the reason may tell of a cost, so nobody gets it (BIL-01/S55)",

	"sale.label_print_person": "for whom a label was: private. Nothing removes one yet, and the job that does decides what the page says of it (LBL-04/S11)",

	"sale.sale_return.return_no":    "the bill shows it. The entry has the number of the bill and n",
	"sale.sale_return.event_id":     "a number that a device made up",
	"sale.sale_return.content_hash": "tells whether the same was asked twice. It is made from the reason too",
	"sale.sale_return.reason":       "it may say something about health. Only who may refund gets it, with the bill (BIL-03/S8)",
	"sale.sale_return.series":       "a name of a counter",
	"sale.sale_return.device_seq":   "a number",
	"sale.sale_return.device_id":    "the save has the device",
	"sale.sale_return.content":      "every byte that a device sent, with the reason. Nobody gets it (BIL-03/S64)",
	"sale.sale_return.happened_at":  "the bill shows it",
	"sale.sale_return.used_by":      "who used the device, when returned_by did not. It hangs on a PIN, so only the queue asks for it",
	"sale.sale_return.is_unproven":  "as used_by: nobody can tell who that was",
	"sale.sale_return.listed_at":    "the database makes it from happened_at and the time of the save",

	"stock.lot":        "it has the cost, which only who may see costs gets, and the page has no kind for lots. Only a correction changes one (STK-11), no save has that together with a row of another table, and GET /api/lots/{id} shows its whole history to who receives goods. The job with the page of lots decides what this page shows (#255)",
	"stock.lot_change": "what each lot was before. The server only adds to it, which leaves no entry: one says that the owner of the database changed or removed the history",
	"stock.lot_move":   "the page has no kind for lots, as stock.lot. No save has it together with a row of another table that the page shows, and the row keeps who, when, why and how many (STK-05/S9)",

	"org.shop_option_file": "every save with it also has a row of platform.file_object, so the page does not get it yet. The page of the topics has who, when and why",

	"org.shop.logo_file_id":              "a number. Every save with it also has a row of platform.file_object, so the page does not get it yet",
	"cash.cutoff_plan.mode_changed_at":   "the save has the time",
	"org.shop_setting.key":               "the action says which setting it is",
	"org.shop_option.key":                "the action says which topic it is",
	"org.shop_option.reason":             "the entry has it as the reason",
	"org.shop_option.switched_at":        "the save has the time",
	"org.shop_option.switched_by":        "the save has the person",
	"org.shop_option.answer":             "the row of the answer has it",
	"org.shop_option_answer.option_id":   "a number. The action says which topic it is",
	"org.shop_option_answer.answered_by": "may name a person outside the shop. The page of the topics has it",
	"org.shop_option_answer.condition":   "may name a person outside the shop. The page of the topics has it",
	"org.shop_option_answer.letter_no":   "of a letter to the shop. The page of the topics has it",
	"org.shop_option_answer.message":     "may name a person outside the shop. The page of the topics has it",
	"org.staff_shop.staff_id":            "a number. The answer has the name of the person",
	"org.staff_shop.needs_licence":       "PostgreSQL makes it from the role",
	"org.staff_permission.staff_id":      "a number. The answer has the name of the person",
	"org.staff_permission.needs_licence": "PostgreSQL makes it from the right",
	"org.pharmacist_post.staff_id":       "a number. The answer has the name of the person",
	"org.pharmacist_post.notice_ref":     "of a notice about a person. The page of the posts has it",
	"org.pharmacist_post.reason":         "the entry has it as the reason",
	"org.device.epoch":                   "machinery: which database added it (OFF-01/S103)",
	"org.device.revoked_reason":          "the entry has it as the reason",
	"org.device_session.device_id":       "a number. The answer has the name of the device",
	"org.device_session.token_hash":      "lets someone in",
}

// tracedNow reads the structure: each table that leaves entries, and the columns of those where a row belongs to a shop.
const tracedNow = `with t as (select distinct c.oid, c.oid = 'org.shop'::regclass or exists (select from pg_attribute s where s.attrelid = c.oid and s.attname = 'shop_id' and not s.attisdropped) as of_shop
		from pg_trigger g join pg_class c on c.oid = g.tgrelid where g.tgfoid = 'platform.trace()'::regprocedure and not c.relispartition)
	select oid::regclass::text from t
	union all select t.oid::regclass || '.' || a.attname from t join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
	where t.of_shop and a.attname not in ('id', 'shop_id', 'legal_entity_id', 'organization_id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'version') order by 1`
