package audit_test

// What the tests of this package let through and what they forbid, apart from the tests, so that make verify
// shows every change here to the owner (gate/S29). Add no list like these anywhere else.

// Tables, with the changes that leave no entry, and why. A reviewer checks every line. A table may be here
//   - for its insert, when the row itself holds who and when, or is a line of a document that does;
//   - when another table keeps each change, as stock_movement does for stock_balance;
//   - when it is machinery and not about the shop, such as the tables of River and idempotency_key.
var untraced = map[string]string{
	"platform.audit_log: insert update delete":     "it is the log",
	"org.staff_name_change: insert":                "the row itself says who and when. Only org.keep_old_name writes it, with every change of a name or number (SYS-02/S25)",
	"org.legal_entity_change: insert":              "the row itself says who and when. Only org.keep_old_entity writes it, with every change of a name or tax number (SYS-01/S10)",
	"org.password_attempt: insert update delete":   "the row itself says when, whose account and from which device. Rows of names that nobody has go after a day (SYS-03/S6)",
	"org.pin_attempt: insert update delete":        "the row itself says when, who, on which device and who ended a pause, and the server may only add (SYS-03/S16)",
	"org.pin_key: insert update delete":            "machinery: the row itself says since when and until when it is used, and nobody chooses it. Only org.keep_pin_key and org.forget_pin_keys write it (OFF-01/S172, S174)",
	"org.device_event: insert update delete":       "the row itself says which device, who and when, and when its PIN was checked. The database refuses every other change, and a log of it would keep the PIN that was sealed (OFF-01/S197, S203)",
	"org.device_event_other: insert update delete": "the row itself says which device and when, and the server may only add (OFF-01/S194, S203)",
	"org.staff_unlock: insert update delete":       "the row itself says who used which device from when until when and why it ended (SYS-03/S11)",

	"stock.lot: insert":                          "the row itself says who and when, and the document that it came with does too. Every later change leaves an entry (STK-02/S2)",
	"stock.lot_change: insert":                   "the row itself says who, when, why and what was there before. The change of stock.lot that it makes leaves an entry (STK-11/S11)",
	"stock.stock_movement: insert update delete": "the row itself says who, when and why, and the server may only add (STK-02/S2)",
	"stock.backorder: insert update delete":      "the row itself says who, when and why, the server may only add, and stock.stock_movement keeps what filled it (BUY-04/S2, S4)",
	"stock.backorder_drop: insert update delete": "the row itself says who, when and which document, or why, and the server may only add. What a person ended or took back is an event too (BUY-04/S8, S12, S59)",
	"stock.backorder_fill: insert update delete": "the row itself says who, when, which lot and what they accepted, and the server may only add (BUY-04/S37, S38)",
	"stock.backorder_undo: insert update delete": "the row itself says who, when, why and which one, and the server may only add (BUY-04/S66)",
	"stock.backorder_left: insert update delete": "stock.backorder, stock.backorder_drop and stock.stock_movement keep each change. Only stock.count_left writes it (BUY-04/S12)",
	"stock.stock_balance: insert update delete":  "stock.stock_movement keeps each change. Only stock.apply_movement writes it (STK-02/S1, S2)",

	"customer.customer_change: insert":    "the row itself says who and when. Only customer.keep_old_customer writes it, with every change of a name or phone (CUS-01/S16)",
	"purchase.supplier_change: insert":    "the row itself says who and when. Only purchase.keep_old_supplier writes it, with every change of what it holds (BUY-03/S16)",
	"purchase.goods_receipt: insert":      "the row itself says who and when. Every later change leaves an entry (BUY-01/S1, S2)",
	"purchase.goods_receipt_line: insert": "the row itself says who and when, and so does the receipt that it is a line of. Every later change leaves an entry (BUY-01/S2)",

	"customer.customer_asked: insert delete":           "the row itself says who, when, where and on which device, and the database refuses every change but one confirmation, which leaves an entry. An entry of each answer would tell for ever how much was said about health (CUS-01/S33, S37)",
	"customer.customer_allergy: insert update delete":  "the row itself says who, when, where and on which device it was added and ended, and why, and the database refuses every other change. An entry stays for ever, and the name of the table alone says that somebody has an allergy (CUS-01/S32, S37)",
	"customer.customer_medicine: insert update delete": "the row itself says who and when, and customer.customer_asked where. The database refuses every later change. Otherwise as customer.customer_allergy (CUS-01/S33, S37)",
	"customer.health_access_log: insert update delete": "it is a log itself: who looked at what, when, where and on which device. The server may only add, and it goes together with the file (CUS-01/S33, S36)",

	"customer.customer_different: insert update delete": "the row itself says who, when, where and on which device, and the server may only add. An event has the number of each file (CUS-03/S53, S59, S72)",

	"sale.sale: insert update delete":          "the row itself says who and when. The database refuses every later change (BIL-01/S12)",
	"sale.sale_line: insert update delete":     "a part of sale.sale, which says who and when. The database refuses every later change (BIL-01/S12)",
	"sale.sale_line_lot: insert update delete": "a part of sale.sale, which says who and when. The database refuses every later change (BIL-01/S12)",
	"sale.sale_payment: insert update delete":  "a part of sale.sale, which says who and when. The database refuses every later change (BIL-01/S12)",
	"sale.sale_check: insert update delete":    "a part of sale.sale, which says who and when. The database refuses every later change (BIL-01/S12)",
	"sale.sale_priced: insert update delete":   "a part of sale.sale, which says who and when. The database refuses every later change (BIL-01/S43)",
	"sale.sale_review: insert update delete":   "a part of sale.sale, which says who and when. The database refuses every later change (BIL-01/S215)",
	"sale.sale_sent: insert update delete":     "the row itself says which device and when. The database refuses every later change (BIL-01/S16)",
	"sale.shift_event: insert update delete":   "the row itself says which device, who and when. The database refuses every later change (PAY-03/S13)",
	"label.drug_change: insert update delete":  "the row itself says who, which product and when, and the server may only add. The change of the product leaves an entry (LBL-03/S19)",
	"label.own_line: insert update delete":     "a part of label.own_revision, which leaves an entry that says who and when. The server may only add it together with that (LBL-03/S25)",
	"sale.shift_ack: insert update delete":     "the row itself says who and when. The database refuses every later change (PAY-03/S123)",
	"sale.bill_series: insert update delete":   "the row itself says who, which device and when. The database refuses every later change (OFF-01/S100)",
	"sale.queue_closed: insert update delete":  "a part of sale.queue_closing, which leaves an entry that says who and when. The database refuses every later change (BIL-01/S56)",
	"sale.sale_other: insert update delete":    "the row itself says who and when. The database refuses every later change (BIL-01/S12)",

	"sale.label_print: insert update delete":         "the row itself says who, which device and when. The database refuses every later change (LBL-04/S10)",
	"sale.label_printed: insert update delete":       "a part of sale.label_print, which says who and when. The database refuses every later change (LBL-04/S10)",
	"sale.sale_reason: insert update delete":         "the row itself says which device and when, and the bill who approved. The database refuses every later change (BIL-01/S268)",
	"sale.sale_prescription: insert update delete":   "the row itself says which device and when, and who sold. The database refuses every later change (POS-07/S58)",
	"sale.sale_customer: insert update delete":       "a part of sale.sale, which says who and when. The database refuses every later change (CUS-02/S5)",
	"sale.label_print_person: insert update":         "a part of sale.label_print, which says who and when. The database refuses every change of it, and a removal leaves an entry (LBL-04/S11)",
	"sale.sale_return_line: insert update delete":    "a part of sale.sale_return, which leaves an entry that says who and when. The database refuses every later change (BIL-03/S10)",
	"sale.sale_return_payment: insert update delete": "a part of sale.sale_return, which leaves an entry that says who and when. The database refuses every later change (BIL-03/S10)",

	"sale.sale_prescription_picture: insert update delete": "the row itself says which device and when. The database refuses every later change, and an event says each time who looks (POS-07/S178)",
	"sale.sale_prescription_fill: insert update delete":    "the row itself says who, when and on which device. The database refuses every later change, and an event says which bill (POS-07/S150, S156)",

	"platform.file_check: insert update delete":   "machinery: how far the weekly comparison of files is, and how the last one ended. The log says that too",
	"platform.file_loose: insert update delete":   "machinery: since when a file in the storage has no row. It changes nothing that belongs to a shop",
	"platform.installation: insert update delete": "machinery: one random number, made by the migration. The server may only read it (OFF-01/S158)",
	"platform.file_claim: insert update delete":   "machinery: which names of files are being stored or removed now. The row of the file leaves its own entry",

	"platform.river_job: insert update delete":          "machinery: a job holds only ids, and what it changes leaves its own trace",
	"platform.river_leader: insert update delete":       "machinery: which program looks after the queue",
	"platform.river_migration: insert update delete":    "machinery: the version of these tables",
	"platform.river_notification: insert update delete": "machinery: not used with PostgreSQL",
	"platform.river_queue: insert update delete":        "machinery: when the queue last worked",
}

// The central data (ADR 0036) is the same in every shop and the server may only read it (OPS-06/S17). A migration changes
// it, and drugref.content_change and content_revision keep what each release did.
func init() {
	for _, table := range []string{
		"release", "document", "strength_unit", "unit_name", "dosage_form", "item_category", "ingredient",
		"content", "content_revision", "content_change", "revision_document", "phrase", "language", "phrase_translation",
		"legal_class", "label", "label_target", "label_line", "warning_topic", "warning", "warning_ingredient",
		"warning_gap", "interaction", "interaction_pair", "interaction_gap", "ingredient_alias", "dosage_form_alias", "drug_registration", "registration_ingredient", "registration_atc", "item", "item_revision", "item_ingredient", "item_unit", "item_barcode", "item_change", "legal_item", "legal_rule", "legal_exception",
	} {
		untraced["drugref."+table+": insert update delete"] = "only a migration changes it"
	}
}

// unwatched reads the structure, so it also covers later migrations. It does not ask what the server may
// do: a cascade or a function of the owner also changes rows. Each partition has its own copy of the trigger.
const unwatched = `select line from (select c.oid::regclass || ': ' || string_agg(w.what, ' ' order by w.bit = 8, w.bit)
	from pg_class c join pg_namespace n on n.oid = c.relnamespace
		cross join (values ('insert', 4), ('update', 16), ('delete', 8)) w (what, bit)
	where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
		and c.oid <> 'public.goose_db_version'::regclass
		and not exists (select from pg_trigger t join pg_attribute a on a.attrelid = c.oid
			where t.tgrelid = c.oid and t.tgfoid = 'platform.trace()'::regprocedure
				and t.tgtype & w.bit > 0 and t.tgtype & 67 = 1 -- for this event, after it and for each row
				and t.tgenabled in ('O', 'A') and t.tgqual is null and t.tgattr::text = ''
				and a.attname = 'id' and a.atttypid = 'bigint'::regtype and not a.attisdropped
				and (c.oid = 'org.organization'::regclass or exists (select from pg_attribute s where s.attrelid = c.oid
					and s.attname in ('shop_id', 'legal_entity_id', 'organization_id') and not s.attisdropped)))
	group by c.oid) x (line) order by line collate "C"`

// emptying finds functions that empty a table, which leaves no entry. It reads messages and comments too: use
// another word there.
const emptying = `select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
	where p.prosrc ~* '\mtruncate\M' and n.nspname !~ '^pg_' and n.nspname <> 'information_schema' order by 1`

// The columns whose values an entry holds, and why that is no harm for ever. A reviewer checks every line.
// Not here: anything that names a person, says something about health, or lets someone in. That includes
// tax_id, which is the number of the ID card when the owner is a person.
var shown = map[string]string{
	"org.organization.name": "the name of the group",
	"org.shop.name":         "the name on the sign",

	"org.shop.address_short":          "where the shop is, on every receipt and label",
	"org.shop.tax_address":            "where the shop is, on every tax document",
	"org.shop.province":               "where the shop is",
	"org.shop.phone":                  "the phone of the shop, on every label",
	"org.shop.license_no":             "the licence of the shop, which hangs in it. Not the number of a pharmacist",
	"org.shop.license_hours":          "the hours on that licence",
	"org.shop.tax_branch":             "which branch it is for the tax office, on every tax document",
	"org.shop.logo_file_id":           "a number: which file is the logo, not what it shows",
	"org.legal_entity.kind":           "person or company",
	"org.legal_entity.vat_registered": "yes or no",
	"org.legal_entity.vat_rate":       "a rate",

	"org.staff.licensed":              "whether there is a licence number, not the number",
	"org.staff.active":                "whether the person may sign in",
	"org.staff.sales_scope":           "all or own",
	"org.staff_shop.staff_id":         "a number, and who it is stays in org.staff",
	"org.staff_shop.role":             "one of four words",
	"org.staff_shop.valid_until":      "the last day in this role, without why",
	"org.staff_permission.staff_id":   "a number, and who it is stays in org.staff",
	"org.staff_permission.permission": "the text of a right in internal/modules/org/rights.go",
	"org.staff_permission.allowed":    "yes or no",
	"org.staff_name_change.staff_id":  "a number, and who it is stays in org.staff",

	"org.account.staff_id":         "a number, and who it is stays in org.staff",
	"org.device.code":              "a letter, which is on every bill",
	"org.device.name":              "the name of a till",
	"org.device.revoked_at":        "since when the device may not be used",
	"org.device.color_mode":        "light, dark or auto",
	"org.shop_setting.key":         "one of the names in the check shop_setting_known",
	"org.shop_setting.value":       "a colour or a number of minutes. That check lets nothing else in, and nothing about a person may come there",
	"org.device_session.device_id": "a number",
	"org.device_session.staff_id":  "a number: the owner whose account signed the device in",
	"org.pin_code.staff_id":        "a number: whose PIN may be set",
	"org.pin_code.valid_until":     "a time",
	"org.staff_pin.staff_id":       "a number: whose PIN it is",
	"org.staff_pin.pin_code_id":    "a number: the code that was used, not what it was",

	"org.pay_channel.name":            "what the shop calls a way to pay, such as a bank. The server refuses a name with as many digits as an account, a card or PromptPay has (PAY-05/S9)",
	"org.pay_channel.method":          "one of four words",
	"org.pay_channel.needs_reference": "yes or no",
	"org.pay_channel.promptpay_last4": "the last four digits of the number, not more, as it may be that of an ID card (PAY-02/S6)",
	"org.pay_channel.retired_at":      "since when the shop does not use it",

	"cash.cutoff_plan.mode":          "cut or remind",
	"cash.cutoff_plan.count_minutes": "a number of minutes",
	"cash.shift_cutoff.minute":       "a time of the day",
	"cash.shift_cutoff.weekdays":     "days of the week",
	"cash.shift_cutoff.is_on":        "yes or no",

	"org.shop_option.key":                   "one of the names in the check shop_option_known",
	"org.shop_option.enabled":               "yes or no",
	"org.shop_option.answer":                "one of three words",
	"org.shop_option_answer.option_id":      "a number: which topic",
	"org.shop_option_answer.answer":         "one of three words",
	"org.shop_option_answer.answered_on":    "the day of an answer",
	"org.pharmacist_post.staff_id":          "a number, and who it is stays in org.staff",
	"org.pharmacist_post.type":              "one of two words",
	"org.pharmacist_post.replaces_staff_id": "a number, and who it is stays in org.staff",
	"org.pharmacist_post.starts_on":         "a day of being in charge of the shop, which the shop has to show",
	"org.pharmacist_post.ends_on":           "as starts_on",
	"org.pharmacist_post.notified_on":       "the day of a notice, without what it says",
	"org.pharmacist_post.replaces_id":       "a number: which row does not count any more",
	"org.pharmacist_post.is_cancelled":      "yes or no",
	"org.shop_option_file.answer_id":        "a number: which answer",
	"org.shop_option_file.file_id":          "a number: which file, and nothing of what it shows",
	"org.shop_option_file.reason":           "one of three words",

	"catalog.product.item_id":               "a number of the central data",
	"catalog.product.item_revision_id":      "a number of the central data",
	"catalog.product.seen_release_id":       "a number of the central data",
	"catalog.product.kind":                  "what the product is",
	"catalog.product.kind_by":               "a number: who said what it is",
	"catalog.product.kind_at":               "when",
	"catalog.product.was_drug":              "about the product",
	"catalog.product.named_like_drug":       "about the product",
	"catalog.product.needs_pharmacist":      "about the product",
	"catalog.product.legal_class":           "the legal class of the product",
	"catalog.product.class_by_registration": "the legal class of the product",
	"catalog.product.class_by_label":        "the legal class of the product",
	"catalog.product.checked_by":            "a number: the pharmacist who confirmed it",
	"catalog.product.checked_at":            "when",
	"catalog.product.trade_name":            "the name of a product",
	"catalog.product.name_th":               "the name of a product",
	"catalog.product.generic_name":          "the name of a product",
	"catalog.product.strength_text":         "as the box says",
	"catalog.product.dosage_form":           "about the product",
	"catalog.product.bottle_ml":             "about the product: how much is in one bottle",
	"catalog.product.route":                 "about the product",
	"catalog.product.is_kit":                "about the product",
	"catalog.product.has_ingredient":        "about the product",
	"catalog.product.ingredients_complete":  "about the product",
	"catalog.product.manufacturer":          "a company that makes products, as the box says",
	"catalog.product.registration_no":       "of the product, public",
	"catalog.product.picture_file_id":       "a number: the picture before and after (PRD-01/S56)",
	"catalog.product.picture_to_check":      "about the product",

	"catalog.product_ingredient.product_id":     "a number",
	"catalog.product_ingredient.position":       "the place in the list",
	"catalog.product_ingredient.ingredient_id":  "a number of the central data",
	"catalog.product_ingredient.substance_name": "what is in the product",
	"catalog.product_ingredient.strength":       "what is in the product",
	"catalog.product_ingredient.strength_unit":  "what is in the product",
	"catalog.product_ingredient.per_amount":     "what is in the product",
	"catalog.product_ingredient.per_unit":       "what is in the product",

	"catalog.product_unit.product_id":  "a number",
	"catalog.product_unit.name":        "the name of a unit",
	"catalog.product_unit.factor":      "how many of the base unit",
	"catalog.product_unit.is_base":     "about the unit",
	"catalog.product_unit.replaces_id": "a number",
	"catalog.product_unit.retired_at":  "when",
	"catalog.product_unit.retired_by":  "a number: who stopped using it",

	"catalog.product_barcode.product_unit_id": "a number",
	"catalog.product_barcode.barcode":         "the number on a product, not about a person",
	"catalog.product_barcode.in_shop":         "about the barcode",
	"catalog.product_barcode.item_barcode_id": "a number of the central data",
	"catalog.product_barcode.confirmed_by":    "a number: who saw it on a pack",
	"catalog.product_barcode.confirmed_at":    "when",
	"catalog.product_barcode.removed_by":      "a number: who took it off",
	"catalog.product_barcode.removed_at":      "when",

	"catalog.sent_picture.product_id":   "a number",
	"catalog.sent_picture.file_id":      "a number: the picture that somebody sent (PRD-01/S86)",
	"catalog.sent_picture.from_shop":    "a number: where it was sent",
	"catalog.sent_picture.seen_file_id": "a number: the picture that the product had then",
	"catalog.sent_picture.is_renamed":   "about the product",
	"catalog.sent_picture.outcome":      "taken, declined or replaced",
	"catalog.sent_picture.ended_at":     "when",
	"catalog.sent_picture.ended_by":     "a number: who took, declined or replaced it",

	"catalog.product_merge.product_id":       "a number",
	"catalog.product_merge.into_id":          "a number: the product that it is the same thing as",
	"catalog.product_merge.into_unit_id":     "a number",
	"catalog.product_merge.factor":           "how many are in that unit",
	"catalog.product_merge.needs_classifier": "about the two products",
	"catalog.product_merge.undone_at":        "when",
	"catalog.product_merge.undone_by":        "a number: who said that they are two after all",

	"catalog.till_product.product_id":   "a number",
	"catalog.till_product.from_shop":    "a number: where somebody added it",
	"catalog.till_product.from_device":  "a number: which device sent it",
	"catalog.till_product.name":         "the name of a product, as in catalog.product.trade_name",
	"catalog.till_product.unit_name":    "the name of a unit",
	"catalog.till_product.price_satang": "what the shop asks, which every customer sees",
	"catalog.till_product.barcode_id":   "a number: the barcode of the product",
	"catalog.till_product.said_by":      "a number: who added it, as the till says",
	"catalog.till_product.said_at":      "when, as the till says",
	"catalog.till_product.class_said":   "the legal class of the product, as the till says",
	"catalog.till_product.class_by":     "a number: who said the class, as the till says",
	"catalog.till_product.class_at":     "when, as the till says",
	"catalog.till_product.confirmed_at": "when a pharmacist first confirmed the product",
	"catalog.till_product.looked_at":    "when",
	"catalog.till_product.looked_by":    "a number: who saved it first",
	"catalog.till_product.made_for":     "a number: the line of the bill from which somebody made it",
	"catalog.till_product.barcode_drug": "a number: the product that had the barcode that the till sent",

	"label.own_label.product_id":      "a number",
	"label.own_label.ended_at":        "when",
	"label.own_label.ended_by":        "a number: the pharmacist who ended it",
	"label.own_revision.own_label_id": "a number",
	"label.own_revision.number":       "a number",
	"label.own_revision.audience":     "adults, children or any",
	"label.own_revision.written_at":   "when",
	"label.own_revision.written_by":   "a number: who wrote it",
	"label.own_revision.is_accepted":  "yes or no",
	"label.own_revision.decided_at":   "when",
	"label.own_revision.decided_by":   "a number: the pharmacist who decided",
	"label.own_warning.added_at":      "when",
	"label.own_warning.added_by":      "a number: the pharmacist who added it",
	"label.own_warning.ended_at":      "when",
	"label.own_warning.ended_by":      "a number: the pharmacist who ended it",

	"label.product_label.product_id":   "a number",
	"label.product_label.audience":     "adults, children or any",
	"label.product_label.code":         "a number of the central data",
	"label.product_label.own_label_id": "a number: the label that the shop wrote",
	"label.product_label.chosen_at":    "when",
	"label.product_label.chosen_by":    "a number: the pharmacist who chose it",

	"catalog.product_price.product_unit_id": "a number",
	"catalog.product_price.price_type":      "retail or member",
	"catalog.product_price.min_qty":         "how many",
	"catalog.product_price.price_satang":    "what the shop asks, which every customer sees",
	"catalog.product_price.is_total":        "about the price",
	"catalog.product_price.is_cancelled":    "about the price",
	"catalog.product_price.starts_at":       "when",

	"catalog.shop_product.product_id":    "a number",
	"catalog.shop_product.storage_place": "a cabinet and shelf",
	"catalog.shop_product.is_quick":      "whether it is a quick button of the shop",
	"catalog.shop_product.reorder_point": "how many",
	"catalog.shop_product.suspended":     "about the product",

	"purchase.supplier.credit_days":         "a number of days: when a bill is due",
	"purchase.supplier.fda_partner_type":    "one of the words of the FDA",
	"purchase.supplier.fda_partner_code":    "the code of a business at the FDA",
	"purchase.supplier.retired_at":          "when",
	"purchase.supplier.retired_by":          "a number: who stopped using it",
	"purchase.supplier_license.supplier_id": "a number",
	"purchase.supplier_license.license_no":  "the licence of a business to sell, make or import drugs. Not the number of a pharmacist",
	"purchase.supplier_license.expires_on":  "the date on a licence",
	"purchase.supplier_license.retired_at":  "when",
	"purchase.supplier_license.retired_by":  "a number: who stopped using it",

	"purchase.goods_receipt.status":           "one of three words",
	"purchase.goods_receipt.supplier_id":      "a number",
	"purchase.goods_receipt.bill_no":          "the number that a supplier gave a bill, not about a person",
	"purchase.goods_receipt.received_date":    "a day",
	"purchase.goods_receipt.due_date":         "a day",
	"purchase.goods_receipt.tax_mode":         "one of three words",
	"purchase.goods_receipt.vat_rate":         "a rate",
	"purchase.goods_receipt.vat_registered":   "yes or no",
	"purchase.goods_receipt.receipt_no":       "the number that this program gave it",
	"purchase.goods_receipt.confirmed_at":     "when",
	"purchase.goods_receipt.confirmed_by":     "a number, and who it is stays in org.staff",
	"purchase.goods_receipt_line.receipt_id":  "a number",
	"purchase.goods_receipt_line.position":    "which line of it",
	"purchase.goods_receipt_line.product_id":  "a number",
	"purchase.goods_receipt_line.unit_id":     "a number",
	"purchase.goods_receipt_line.unit_name":   "what a product is counted in",
	"purchase.goods_receipt_line.unit_factor": "how many of the base unit",
	"purchase.goods_receipt_line.base_unit":   "what a product is counted in",
	"purchase.goods_receipt_line.qty":         "how many",
	"purchase.goods_receipt_line.free_qty":    "how many",
	"purchase.goods_receipt_line.lot_no":      "the number on a pack, not about a person",
	"purchase.goods_receipt_line.mfg_date":    "the date on a pack",
	"purchase.goods_receipt_line.exp_date":    "the date on a pack",

	"purchase.goods_receipt_accepted.receipt_id": "a number",
	"purchase.goods_receipt_accepted.line_id":    "a number",
	"purchase.goods_receipt_accepted.kind":       "one of seven words. It does not say which way something is unusual, or by how much",
	"purchase.goods_receipt_told.receipt_id":     "a number",
	"purchase.goods_receipt_told.product_id":     "a number",
	"purchase.goods_receipt_unkept.receipt_id":   "a number",
	"purchase.goods_receipt_unkept.lot_id":       "a number",
	"purchase.goods_receipt_unkept.status":       "one of two parts of a lot",
	"purchase.goods_receipt_unkept.qty":          "a number",

	"purchase.goods_receipt_price.receipt_id":   "a number",
	"purchase.goods_receipt_price.product_id":   "a number",
	"purchase.goods_receipt_price.unit_id":      "a number",
	"purchase.goods_receipt_price.unit_name":    "what a product is counted in",
	"purchase.goods_receipt_price.unit_factor":  "how many of the base unit",
	"purchase.goods_receipt_price.base_unit":    "what a product is counted in",
	"purchase.goods_receipt_price.seen_satang":  "what the shop asked, which every customer sees",
	"purchase.goods_receipt_price.price_satang": "what the shop is to ask. It says nothing about what the goods cost",
	"purchase.goods_receipt_price.outcome":      "one of three words",

	"purchase.goods_receipt_price_decision.price_id": "a number",
	"purchase.goods_receipt_price_decision.is_taken": "yes or no",
	"purchase.goods_receipt_void.receipt_id":         "a number",

	"sale.queue_closing.entry":       "the number that a device made up for a bill, or a number of the server. It says nothing about the bill",
	"sale.queue_closing.is_by_party": "yes, no or not known",

	"sale.sale_return.sale_id":     "a number",
	"sale.sale_return.n":           "a number: the first return of the bill is 1",
	"sale.sale_return.amount":      "what the customer got back, which everybody who may read the bill sees. No cost",
	"sale.sale_return.is_void":     "yes or no",
	"sale.sale_return.returned_by": "the number of somebody, who gave the money while the device had no server",

	"stock.lot.product_id":          "a number",
	"stock.lot.lot_no":              "the number on a pack, not about a person",
	"stock.lot.mfg_date":            "the date on a pack",
	"stock.lot.exp_date":            "the date on a pack",
	"stock.lot_change.lot_id":       "a number",
	"stock.lot_change.lot_no":       "the number on a pack, not about a person",
	"stock.lot_change.mfg_date":     "the date on a pack",
	"stock.lot_change.exp_date":     "the date on a pack",
	"stock.lot_change.old_lot_no":   "the number on a pack, not about a person",
	"stock.lot_change.old_mfg_date": "the date on a pack",
	"stock.lot_change.old_exp_date": "the date on a pack",
	"stock.lot_move.lot_id":         "a number",
	"stock.lot_move.from_status":    "one of three parts of a lot",
	"stock.lot_move.to_status":      "one of three parts of a lot",
	"stock.lot_move.qty":            "a number",
	"stock.lot.unit_cost":           "what the shop paid for one. The page of the trace does not show it (notInTrace of the package org)",
}

// The other columns of tables with the trigger, and why an entry holds only the name of the column when one
// changes. A column that may change is here only with the table of the module that keeps the old value when it
// belongs to a document (docs/design/05-data-model.md rule 5), is private (rule 15), or is any column at all of
// customer, care or payroll (ADR 0018). Write the name of that table, such as "the name of a buyer, old value in
// sale.buyer_name_change". A reviewer checks every line.
var hidden = map[string]string{
	"org.shop_option.reason":             "the entry of the save that opened it has it as the reason, and it stays there",
	"org.shop_option.switched_at":        "every entry has the time, so the old ones stay there",
	"org.shop_option.switched_by":        "every entry has the person, so the old ones stay there",
	"org.shop_option_answer.answered_by": "may be the name of a person. The row is never changed",
	"org.shop_option_answer.condition":   "may name a person. The row is never changed",
	"org.shop_option_answer.letter_no":   "of a letter that may name a person. The row is never changed",
	"org.shop_option_answer.message":     "may name a person. The row is never changed",

	"org.pharmacist_post.notice_ref": "of a notice about a person. The row is never changed",
	"org.pharmacist_post.reason":     "the row keeps it, and the entry has it as the reason. It is never changed",

	"cash.cutoff_plan.mode_changed_at": "every entry has the time, so the old ones stay there",

	"org.pay_channel.promptpay_id": "may be the number of an ID card. An entry says that it changed, and promptpay_last4 has the end of it",

	"org.legal_entity.name":          "may be the name of a person, old value in org.legal_entity_change",
	"org.legal_entity.tax_id":        "may be the number of an ID card, old value in org.legal_entity_change",
	"org.legal_entity_change.name":   "may be the name of a person. Only org.keep_old_entity writes it",
	"org.legal_entity_change.tax_id": "may be the number of an ID card. Only org.keep_old_entity writes it",

	"org.staff.name":                     "the name of a person, old value in org.staff_name_change",
	"org.staff.license_no":               "the number of a person, old value in org.staff_name_change",
	"org.staff_name_change.name":         "the name of a person. Only org.keep_old_name writes it",
	"org.staff_name_change.license_no":   "the number of a person. Only org.keep_old_name writes it",
	"org.staff_shop.needs_licence":       "PostgreSQL makes it from the role",
	"org.staff_permission.needs_licence": "PostgreSQL makes it from the right",

	"org.account.login":             "lets someone in, together with the password. The server may not change it",
	"org.account.password_hash":     "lets someone in. An entry says that it changed, and nothing keeps the old one",
	"org.device.epoch":              "machinery: which database added the device (OFF-01/S103). The server may not change it",
	"org.device.revoked_by":         "the row keeps it, and an entry says who as well. It changes once",
	"org.device.revoked_reason":     "the row keeps it, and an entry has it as the reason. It changes once",
	"org.device_session.token_hash": "lets someone in. The server may not change it",
	"org.device_session.ended_at":   "the row keeps it, and an entry says when as well. It changes once",
	"org.device_session.ended_by":   "the row keeps it, and an entry says who as well. It changes once",
	"org.pin_code.hash":             "lets someone in. The server may not change it",
	"org.staff_pin.hash":            "lets someone in. A new PIN is a new row, and the server may not change one",
	"org.staff_pin.hint_salt":       "helps to guess a PIN. The server may not change it",
	"org.staff_pin.hint":            "helps to guess a PIN. The server may not change it",
	"org.staff_pin.valid_from":      "the row keeps it, and the server may not change it",

	"catalog.product_barcode.gtin": "PostgreSQL makes it from the barcode",

	"catalog.product.named_version":     "machinery: a number that follows the version. The names and the strength are in the trail themselves",
	"catalog.till_product.till_id":      "machinery: tells a product that is sent again from another one. The row keeps it, and the server may not change it",
	"label.product_label.symptom":       "what somebody typed. The row keeps it, also when nobody wants the choice any more, and the server may not change or delete it",
	"label.product_label.label_key":     "machinery: tells whether the label is still for the same drug, strength and ages",
	"label.product_label.drug_key":      "machinery: tells whether the product is still what it was",
	"label.own_revision.drug_key":       "machinery, as in label.product_label",
	"label.own_revision.name":           "what somebody typed. The row keeps it, and the server may not change or delete it",
	"label.own_revision.min_age_months": "a part of the text of the label. The row keeps it, and the server may not change or delete it",
	"label.own_revision.max_age_months": "a part of the text of the label. The row keeps it, and the server may not change or delete it",
	"label.own_revision.reason":         "what somebody typed, which may repeat the text. The row keeps it. It is written once",
	"label.own_revision.copied_from":    "says where the words came from. The row keeps it, and the server may not change or delete it",
	"label.own_revision.copied_version": "as copied_from",
	"label.own_revision.copied_details": "as copied_from. It has what the product was then",
	"label.own_revision.warned":         "what its writer was warned of, which may repeat a reason. The row keeps it, and the server may not change or delete it",
	"label.own_warning.text_th":         "what somebody typed. The row keeps it, and the server may not change or delete it",
	"catalog.sent_picture.event_id":     "machinery: tells a picture that is sent again from another one. The row keeps it, and the server may not change it",

	"catalog.shop_product.suspended_reason": "the row keeps it, and an entry has it as the reason, each time",

	"customer.customer.key":                    "a number that the screen made up. The row keeps it, and the server may not change it",
	"customer.customer.name":                   "the name of a customer, who may ask to be forgotten, old value in customer.customer_change",
	"customer.customer.name_key":               "PostgreSQL makes it from the name",
	"customer.customer.phone":                  "of a person, old value in customer.customer_change",
	"customer.customer_change.customer_id":     "a number. Only customer.keep_old_customer writes it",
	"customer.customer_change.name":            "the name of a customer. Only customer.keep_old_customer writes it",
	"customer.customer_change.phone":           "of a person. Only customer.keep_old_customer writes it",
	"customer.customer_merge.customer_id":      "a number of a customer. The row keeps it, and the server may not change it",
	"customer.customer_merge.into_id":          "as customer_id",
	"customer.customer_merge.into_version":     "a number. The row keeps it, and the server may not change it",
	"customer.customer_merge.undone_at":        "when. The row keeps it, and PostgreSQL refuses a second one (CUS-03/S13)",
	"customer.customer_merge.undone_by":        "a number: who said that they are two after all. As undone_at",
	"customer.customer.created_shop_id":        "a number. The row keeps it, and the server may not change it",
	"customer.customer.device_id":              "the entry has the device",
	"customer.customer.said_by":                "a number of staff, as a till says. The row keeps it, and the server may not change it. The action says that it came from a till",
	"customer.customer.said_at":                "as said_by",
	"customer.customer_access.customer_id":     "a number. The row keeps it, and the server may not change it",
	"customer.customer_access.owner_entity_id": "as customer_id",
	"customer.customer_access.granted_at":      "when. The row keeps it, and the server may not change it",
	"customer.customer_access.revoked_at":      "when. Nothing writes it before there is a consent to end",

	"customer.customer_asked.customer_id":         "a number. PostgreSQL refuses a change (CUS-01/S33), as of the next seven",
	"customer.customer_asked.about":               "about the health of a customer",
	"customer.customer_asked.topic":               "PostgreSQL makes it from about",
	"customer.customer_asked.is_yes":              "about the health of a customer",
	"customer.customer_asked.asked_at":            "when. The row keeps it",
	"customer.customer_asked.asked_by":            "a number of staff. The row keeps it",
	"customer.customer_asked.asked_at_shop_id":    "a number. The row keeps it",
	"customer.customer_asked.device_id":           "a number. The row keeps it",
	"customer.customer_asked.confirmed_at":        "when. The row keeps it, and PostgreSQL refuses a second one (CUS-01/S33)",
	"customer.customer_asked.confirmed_by":        "a number of staff. As confirmed_at",
	"customer.customer_asked.confirmed_shop_id":   "a number. As confirmed_at",
	"customer.customer_asked.confirmed_device_id": "a number. As confirmed_at",

	"purchase.supplier.name":               "may be the name of a person, old value in purchase.supplier_change",
	"purchase.supplier.name_key":           "PostgreSQL makes it from the name",
	"purchase.supplier.tax_id":             "may be the number of an ID card, old value in purchase.supplier_change",
	"purchase.supplier.phone":              "may be of a person, old value in purchase.supplier_change",
	"purchase.supplier.contact":            "the name of a person, old value in purchase.supplier_change",
	"purchase.supplier.address":            "may be where a person lives, old value in purchase.supplier_change",
	"purchase.supplier_change.supplier_id": "a number. Only purchase.keep_old_supplier writes it",
	"purchase.supplier_change.name":        "may be the name of a person. Only purchase.keep_old_supplier writes it",
	"purchase.supplier_change.tax_id":      "may be the number of an ID card. Only purchase.keep_old_supplier writes it",
	"purchase.supplier_change.phone":       "may be of a person. Only purchase.keep_old_supplier writes it",
	"purchase.supplier_change.contact":     "the name of a person. Only purchase.keep_old_supplier writes it",
	"purchase.supplier_change.address":     "may be where a person lives. Only purchase.keep_old_supplier writes it",

	"purchase.goods_receipt.request_key":          "tells one request from another. The server may not change it",
	"purchase.goods_receipt.device_code":          "receipt_no has it. It changes once",
	"purchase.goods_receipt.period":               "receipt_no has it. It changes once",
	"purchase.goods_receipt.running_no":           "receipt_no has it. It changes once",
	"purchase.goods_receipt.bill_discount":        "money, which not everybody may see (BUY-01/S15). A draft is no document yet, and the row of a confirmed one keeps it",
	"purchase.goods_receipt_line.line_total":      "money, which not everybody may see (BUY-01/S15). A draft is no document yet, and the row of a confirmed one keeps it",
	"purchase.goods_receipt_line.line_discount":   "money, which not everybody may see (BUY-01/S15). A draft is no document yet, and the row of a confirmed one keeps it",
	"purchase.goods_receipt.bill_total":           "money, which not everybody may see (BUY-01/S15). A draft is no document yet, and the row of a confirmed one keeps it",
	"purchase.goods_receipt_line.unit_price":      "money, which not everybody may see (BUY-01/S15). A draft is no document yet, and the row of a confirmed one keeps it",
	"purchase.goods_receipt_accepted.seen":        "it has a cost, which not everybody may see (BUY-02/S13). The server may not change it, and the row of a confirmed receipt keeps it",
	"purchase.goods_receipt_told.unit_costs":      "costs, which not everybody may see (BUY-02/S13). The server may not change it",
	"purchase.goods_receipt_line.is_cost_unusual": "it says something about the cost before, which not everybody may see (BUY-02/S13). It changes once, and the row keeps it",
	"purchase.goods_receipt_line.cost_net":        "a cost, which not everybody may see (BUY-01/S15). It changes once, and the row keeps it",

	"stock.lot.received_on":                        "a day, as in the receipt. The server may not change it, and the row keeps it",
	"stock.lot_move.reason":                        "free text, in which somebody may write a name. The server may not change it, and the row keeps it",
	"stock.lot_move.event_id":                      "a number that the screen made up. The server may not change it, and the row keeps it",
	"stock.lot_change.reason":                      "free text, in which somebody may write a name. The server may not change it, and the row keeps it",
	"purchase.goods_receipt.replaces_id":           "a number. The server says it once, when it begins the draft, and may not change it",
	"purchase.goods_receipt.is_rate_filled":        "yes or no. It changes once, and the row keeps it",
	"purchase.goods_receipt.is_of_others":          "yes or no. Each save of the draft has its person",
	"purchase.goods_receipt_void.reason":           "free text, in which somebody may write a name. The server may not change it, and the row keeps it",
	"sale.queue_closing.reason":                    "free text, in which somebody may write a name or a cost. The server may not change it, and the row keeps it",
	"purchase.goods_receipt_price_decision.reason": "free text, in which somebody may write a name. The server may not change it, and the row keeps it",

	"sale.label_print_person.name":   "private: for whom a label was. It can be removed, and an entry stays for ever",
	"sale.label_print_person.years":  "private, as the name",
	"sale.label_print_person.months": "private, as the name",

	"sale.sale_return.reason":       "free text, in which somebody may say something about health. The server may not change it, and the row keeps it",
	"sale.sale_return.return_no":    "the number of the bill and n. The entry has n, and the row keeps it",
	"sale.sale_return.event_id":     "a number that a device made up. The server may not change it, and the row keeps it",
	"sale.sale_return.content_hash": "tells whether the same was asked twice. It is made from the reason too, so nobody may try to guess that",
	"sale.sale_return.device_id":    "the entry has the device",
	"sale.sale_return.content":      "every byte that a device sent, with the reason, which may say something about health. The server may not change it, and the row keeps it",
	"sale.sale_return.happened_at":  "a time that a device said. The server may not change it, and the row keeps it",
	"sale.sale_return.used_by":      "who used the device, when returned_by did not. It hangs on a PIN, so only the queue asks for it. The server may not change it, and the row keeps it",
	"sale.sale_return.is_unproven":  "as used_by: nobody can tell who that was",
	"sale.sale_return.listed_at":    "the database makes it from happened_at and created_at",
	"sale.sale_return.series":       "a name of a counter. The server may not change it, and the row keeps it",
	"sale.sale_return.device_seq":   "a number. The server may not change it, and the row keeps it",

	"platform.file_object.kind":           "says something about somebody's health, as a medical certificate does. The row keeps it, and the server may not change it",
	"platform.file_object.is_health_data": "PostgreSQL makes it from the kind",
	"platform.file_object.storage_key":    "says which picture it is to somebody who has the files. The row keeps it, and the server may not change it",
	"platform.file_object.mime":           "the row keeps it, and the server may not change it",
	"platform.file_object.size":           "helps to tell which picture it is. The row keeps it, and the server may not change it",
	"platform.file_object.encryption_key": "opens a file with health data. The server may not change it",
	"platform.file_object.deleted_at":     "the row keeps it, and an entry says when as well. Only platform.drop_file writes it, once, and only of a logo or the picture of a product",
}

// undecided reads the columns that no trigger names. Not those that cannot change, or that change with
// every save.
const undecided = `select distinct c.oid::regclass || '.' || a.attname
	from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
	where t.tgfoid = 'platform.trace()'::regprocedure and not c.relispartition
		and a.attname not in ('id', 'shop_id', 'legal_entity_id', 'organization_id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'version')
		and not exists (select from pg_trigger o where o.tgrelid = c.oid and o.tgfoid = t.tgfoid
			and a.attname = any (string_to_array(encode(o.tgargs, 'escape'), '\000')))
	order by 1`

// Nothing of a customer, their care or wages may ever be shown (docs/design/05-data-model.md rule 15),
// nothing that can hold more than one value, and nothing that platform.trace leaves out. Such a column is
// found with a word that shown never has.
const named = `select t.tgrelid::regclass || '.' || v.col || case when n.nspname in ('customer', 'care', 'payroll') then ' private'
		when a.atttypid is null then ' missing'
		when v.col in ('updated_at', 'updated_by', 'version') then ' bookkeeping'
		when a.atttypid not in ('text'::regtype, 'boolean'::regtype, 'smallint'::regtype, 'integer'::regtype, 'bigint'::regtype,
			'numeric'::regtype, 'date'::regtype, 'timestamptz'::regtype) then ' ' || a.atttypid::regtype else '' end
	from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
		cross join lateral unnest(string_to_array(encode(t.tgargs, 'escape'), '\000')) with ordinality v (col, nr)
		left join pg_attribute a on a.attrelid = c.oid and a.attname = v.col and a.attnum > 0 and not a.attisdropped
	where t.tgfoid = 'platform.trace()'::regprocedure and v.nr <= t.tgnargs and t.tgparentid = 0 order by 1` // a partition may have one of its own

// kept finds the three columns that platform.trace leaves out when one of them is not what its name says.
const kept = `select c.oid::regclass || '.' || a.attname || ' ' || a.atttypid::regtype
	from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid and not a.attisdropped
	where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
		and (a.attname = 'updated_at' and a.atttypid <> 'timestamptz'::regtype or a.attname = 'updated_by' and a.atttypid <> 'bigint'::regtype
			or a.attname = 'version' and a.atttypid not in ('integer'::regtype, 'bigint'::regtype))
	order by 1`

// careless finds functions that name a type or table of PostgreSQL without pg_catalog. An ordinary function of
// a trigger counts too: it runs as the owner when a cascade changes the row. It reads messages and comments
// too: use another word there. Words such as bigint can only mean the type of PostgreSQL, and functions and
// operators are never searched in the temporary schema.
const careless = `select distinct p.oid::regprocedure || ': ' || y.typname
	from pg_proc p join pg_namespace n on n.oid = p.pronamespace
		join pg_type y on y.typnamespace = 'pg_catalog'::regnamespace and p.prosrc ~* ('(^|[^[:alnum:]_.$])' || y.typname || '($|[^[:alnum:]_$])')
	where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
		and not exists (select from pg_get_keywords() k where k.word = y.typname and k.catcode in ('R', 'C'))
	order by 1`

// The tables of payroll, which belong to the legal entity also when a row has a shop_id
// (docs/design/05-data-model.md rule 15). Returns each one with its shop_id, if any, and its triggers.
const ofEntity = `select c.oid::regclass || '|' || case when exists (select from pg_attribute a
			where a.attrelid = c.oid and a.attname = 'shop_id' and not a.attisdropped) then 'shop_id, ' else '' end
		|| '|' || coalesce((select string_agg(pg_get_triggerdef(t.oid), ';') from pg_trigger t
			where t.tgrelid = c.oid and t.tgfoid = 'platform.trace()'::regprocedure), '')
	from pg_class c join pg_namespace n on n.oid = c.relnamespace
	where c.relkind in ('r', 'p') and not c.relispartition and n.nspname = 'payroll' order by 1`

// The texts of the functions in the schema platform that the log must know (log/S18), and how many there are however
// they are written. Only close_database is left out: migrate calls it, and shows what to do instead.
const raises = `select p.oid::regproc || '|' || replace(m[1], '''''', '''') from pg_proc p, regexp_matches(p.prosrc, 'raise\s+exception\s+''((?:[^'']|'''')*)''', 'gi') m
		where p.pronamespace = 'platform'::regnamespace and p.proname <> 'close_database'`

const countRaises = `select count(*)::text from pg_proc p, regexp_matches(p.prosrc, '\mraise\M\s+(?!notice|warning|info|log|debug)', 'gi') m
		where p.pronamespace = 'platform'::regnamespace and p.proname <> 'close_database'`
