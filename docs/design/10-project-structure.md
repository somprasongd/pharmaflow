# 10 · โครงสร้างโปรเจกต์

ร่าง 3 · 24 ธ.ค. 2569 · **โครงตัดสินแล้ว และมีระบบเปล่าที่รันได้แล้ว** · ต่อจาก [08 Tech stack](08-tech-stack.md) และ [05 โมเดลข้อมูล](05-data-model.md) · เหตุผลที่เลือกอยู่ใน [ADR 0023](../adr/0023-one-repo-modules-by-business-area.md) · วิธีเรียกข้ามส่วนและธุรกรรมอยู่ใน [12 แบบ API](12-api-design.md)

## 1. เป้าหมาย และสิ่งที่ทำให้ได้

| เป้าหมาย | วิธี |
|---|---|
| แยกเรื่องชัดเจน | แบ่งตามงานของร้าน ตารางหนึ่งมีเจ้าของเดียว เรียกกันได้ทิศเดียว (ข้อ 3) |
| แก้ได้เร็ว | เรื่องที่เปลี่ยนบ่อยแยกเป็นไฟล์หรือข้อมูลของตัวเอง และมีตารางบอกว่าแก้ที่ไหน (ข้อ 6) |
| ไม่กระทบงานเดิม | เครื่องตรวจขอบเขตให้ และทดสอบกับข้อมูลของทุกรุ่นที่แจกไปแล้ว (ข้อ 7) |
| ดูแลได้หลายปี | ไลบรารีแต่ละตัวถูกเรียกจากที่เดียว เปลี่ยนได้โดยไม่รื้อทั้งระบบ (ข้อ 8) |

## 2. โฟลเดอร์

```
pharmaflow/
├─ api/                     สัญญา: openapi.yaml (เว็บ ↔ เซิร์ฟเวอร์), sync/ (บิลจากเครื่องขาย), helper.yaml (สำเนาสัญญาของ POS agent)
├─ cmd/                     จุดเริ่มโปรแกรม: pharmaflow/ (เซิร์ฟเวอร์), setup/ (ตัวติดตั้ง) · POS agent อยู่อีก repo ([ADR 0034](../adr/0034-separate-open-source-pos-agent.md))
├─ internal/
│  ├─ modules/              งานของร้าน 15 ส่วน และ report (ข้อ 3)
│  ├─ platform/             ของกลางที่ไม่รู้จักร้านยา: db, dbaddress (ตรวจรูปแบบที่อยู่ฐาน), disk (เตือนก่อนดิสก์เต็ม), auth, audit, files, jobs, log, money, problem (ข้อผิดพลาดที่ผู้เรียกอ่านได้), soon (การทดสอบรอแบบมีกำหนด), thaidate
│  ├─ server/               ที่เดียวที่รู้จักทุกส่วน: ประกอบ API งานเบื้องหลัง ตัวรับซิงก์
│  ├─ host/                 เครื่องที่ติดตั้ง: PostgreSQL ในชุด, ชื่อและใบรับรองในร้าน, Windows service
│  └─ setup/                ติดตั้ง เปลี่ยนรุ่น ถอน
├─ db/migrations/           โครงฐานข้อมูล ลำดับเดียว ฝังในเซิร์ฟเวอร์ (ยกเว้นตารางของ River ข้อ 8)
├─ web/                     หน้าเว็บ PWA (ข้อ 5)
├─ packages/rules/          กติกาขาย TypeScript ล้วน (ข้อ 5)
├─ design-system/           สี ตัวอักษร ธีม (มีแล้ว)
├─ test/
│  ├─ cases/                กรณีทดสอบกลาง Go และ TypeScript ใช้ไฟล์เดียวกัน
│  ├─ scenarios/            เกิดอะไร ต้องได้ผลอะไร หนึ่งไฟล์ต่อรหัสฟีเจอร์
│  ├─ manual/               ขั้นตอนที่ต้องใช้คนทดสอบ
│  ├─ compat/               ข้อมูลจากทุกรุ่นที่แจกแล้ว (ข้อ 7)
│  └─ e2e/ shop/ random/    เบราว์เซอร์ · Windows Sandbox · สุ่มขายและคืน
├─ deploy/                  windows/, docker/ (Compose, Caddy ใช้ทั้งในร้านและ VPS)
├─ tools/                   รวมไฟล์ตัวติดตั้ง และ boundaries/ ตรวจขอบเขต
├─ docs/ assets/ spikes/    มีแล้ว · spikes เป็นหลักฐาน ห้าม import
├─ .github/workflows/       ci.yml, release.yml · ไม่มี deploy อัตโนมัติ
├─ compose.yaml             PostgreSQL สำหรับคนพัฒนาเท่านั้น ไม่ใช้พอร์ต 5432
├─ .env.example
├─ Makefile                 รวมคำสั่งทั้งหมด (ข้อ 9)
├─ sqlc.yaml                ให้แต่ละส่วนเห็นเฉพาะ SQL ของตัวเอง
├─ go.mod                   Go module เดียว
└─ package.json             npm workspaces: web, packages/rules, design-system · แพ็กเกจใหม่ใส่ชื่อตรง ๆ พร้อมขั้น lint ใน tools/steps.mjs
```

ข้อมูลทดสอบทั้งหมดใช้ชื่อสมมติ · สร้างโฟลเดอร์เมื่อมีงานจริง ไม่สร้างโฟลเดอร์เปล่ารอไว้ (ข้อ 10)

## 3. ส่วนงานฝั่งเซิร์ฟเวอร์

แต่ละส่วนคือหนึ่งโฟลเดอร์ใน `internal/modules/` เรียกได้เฉพาะส่วนในช่อง "เรียกใช้" ทุกส่วนใช้ `platform` ได้ และไม่มีส่วนใดเรียกย้อนขึ้น

หนึ่งส่วนต่อหนึ่ง schema ชื่อเดียวกับส่วน เช่น `stock.lot` แต่ละส่วนอ่านและเขียน schema ของตัวเองได้เลย ข้ามส่วนต้องเรียก method ของเจ้าของ ([ADR 0027](../adr/0027-entry-point-owns-the-transaction.md))

| ชั้น | ส่วน | ดูแล | ตารางที่เป็นเจ้าของ | เรียกใช้ |
|:-:|---|---|---|---|
| 1 | `org` | ร้าน พนักงาน สิทธิ์ เครื่อง ค่าตั้ง ลงเวลา เภสัชกรผู้มีหน้าที่และการลงเวร ปิดงวด | organization, legal_entity, legal_entity_change, shop, shop_option, shop_option_answer, shop_option_file, shop_setting, device, device_session, account, password_attempt, staff, staff_pin, pin_key, pin_code, pin_attempt, staff_unlock, device_event, device_event_other, staff_permission, staff_shop, staff_name_change, staff_document, pharmacist_post, time_clock, roster, period_lock | – |
| 2 | `drugref` | ฐานกลางของยาและเวชภัณฑ์ เนื้อหายา การยอมรับของเภสัชกร | release, item และตารางลูก, unit_name, dosage_form, strength_unit, ingredient, ingredient_alias, content และตารางลูก (ฉลาก วลี คำแปล คำเตือน ยาตีกัน), content_acceptance · ครบใน [13](13-central-catalogue.md) | org |
| 2 | `cash` | เวลาปิดยอด โหมด และนาทีที่ยอมให้ค้างนับ (รอบขายและเงินเข้าออกเป็นของ `sale` เพราะยอดของรอบคิดจากบิล และส่วนนี้เรียก `sale` ไม่ได้) | cutoff_plan, shift_cutoff | org |
| 2 | `ops` | สำรอง กู้คืน อัปเดต สุขภาพระบบ แจ้งเตือน | alert_rule, alert_event | org |
| 2 | `sync` | รับเหตุการณ์จากเครื่องขายที่ไม่ใช่บิล กันซ้ำ (บิลและเหตุการณ์ของรอบขายเป็นของ `sale` การปลดล็อก ล็อกจอ และ PIN ของการยืนยันเป็นของ `org`) | sync_event | org |
| 3 | `catalog` | สินค้า หน่วย ราคา บาร์โค้ด โปรโมชัน ประเภทยา | legal_category, legal_rule, shop_category, product, product_group, shop_product, product_unit, product_price, product_barcode, product_ingredient, commission_rate, bundle, bundle_item, promotion | org, drugref |
| 3 | `customer` | ลูกค้า สุขภาพ แพ้ยา ยาที่กินอยู่ ความยินยอม สมาชิก แต้ม · มีแล้วเฉพาะชื่อและเบอร์ (customer, customer_change, customer_access, customer_merge, customer_different) และตารางที่ยังเขียนไม่ได้จนมีความยินยอม (customer_asked, customer_allergy, customer_medicine, health_access_log) | customer, customer_change, customer_access, customer_health, lab_result, warfarin_event, customer_asked, customer_medicine, customer_allergy, consent, health_record_policy, health_access_log, data_request, member_tier, special_group, discount_category, point_ledger | org, drugref |
| 4 | `stock` | ล็อต ยอด ความเคลื่อนไหว ค้างรับเข้า นับ ทำลาย โอน แผนผังร้าน | shop_room, shop_fixture, lot, lot_change, lot_move, serial, stock_balance, stock_movement, backorder, backorder_drop, backorder_fill, backorder_left, stock_count, stock_count_line, disposal, transfer | org, catalog |
| 4 | `care` | ซักประวัติระหว่างขาย การยืนยันของเภสัชกร ติดตามผู้ป่วย | screening, screening_answer, dispense_approval, approval_ticket, single_pin_consent, referral_note, counselling_note, follow_up, adverse_event, quality_issue | org, drugref, catalog, customer |
| 4 | `label` | แม่แบบฉลากและใบเสร็จ ฉลากที่เลือกให้สินค้า (ฉลากที่พิมพ์จริงเป็นของ `sale` เพราะเก็บกับบิล และส่วนนี้เรียก `sale` ไม่ได้) · มีแล้วเฉพาะการอ่านฉลากของฐานกลางที่ตรงกับสินค้า ([13](13-central-catalogue.md) ข้อ 4) และฉลากที่เภสัชกรเลือกให้สินค้า (ตาราง product_label กับ drug_change) กับฉลากที่ร้านเขียนเอง (own_label, own_revision, own_line) และคำเตือนที่ร้านเก็บไว้ใช้ซ้ำ (own_warning) | label_profile, product_label, drug_change, own_label, own_revision, own_line, own_warning, receipt_template | org, drugref, catalog |
| 4 | `finance` | ลูกหนี้ ค่าใช้จ่าย งบ | receivable, receivable_payment, billing_note, expense, recurring_expense, balance_entry | org, customer, cash |
| 5 | `purchase` | ผู้ขาย สั่งซื้อ รับเข้า เจ้าหนี้ | supplier, supplier_license, supplier_change, purchase_request, purchase_order, goods_receipt, goods_receipt_line, goods_receipt_accepted, goods_receipt_told, goods_receipt_unkept, consignment_term, supplier_payment, supplier_payment_drawer, supplier_return | org, catalog, stock, cash |
| 5 | `sale` | บิล รับเงิน รอบขาย คืน ใบสั่งยา ใบเสนอราคา ใบส่งของ | sale, sale_line, sale_line_lot, sale_check, sale_priced, sale_review, sale_other, sale_sent, bill_series, queue_closing, queue_closed, shift_event, shift_ack, sale_buyer_id, prescription_qty, sale_payment, sale_warning, sale_return, sale_return_line, sale_return_payment, label_print, label_printed, label_print_person, sale_reason, sale_customer, sale_prescription, sale_prescription_fill, held_sale, reservation, quotation, delivery_note, document_sequence, buyer_name_change, commission_entry, legacy_sale | org, catalog, customer, stock, cash, care, label, finance |
| 6 | `law` | ขย. Track and Trace อุณหภูมิ เภสัชกรแทน เรียกคืนยา | ky_view, tt_event, tt_batch, tt_round, temp_point, temp_reading, substitute_pharmacist_form, recall_case | org, catalog, customer, stock, purchase, sale, care |
| 6 | `payroll` ¹ | การจ้าง วันลา ยืนยันเวลา คิดค่าแรง สลิป ปิดงวดค่าแรง | payroll_setting, employment, pay_rate, holiday, leave_entry, work_day, pay_item_type, pay_item, payroll_rule, minimum_wage, payroll_run, payslip, payslip_line, payslip_shop_cost, payroll_settlement, payroll_exception, payroll_payment | org, sale, finance |

¹ ตาม [ADR 0029](../adr/0029-small-shop-payroll.md) ยังไม่มีโค้ด

`platform` เป็นเจ้าของ audit_log, file_object, file_claim, file_loose, file_check, idempotency_key และตารางของ River

**รายงาน แดชบอร์ด งานค้าง และค้นหารวม** ต้องอ่านข้ามทุกส่วน จึงอยู่ใน `internal/modules/report` ชั้นบนสุด อ่านผ่าน view ที่แต่ละส่วนเปิดให้เท่านั้น เขียนตารางของใครไม่ได้ และไม่มีส่วนใดเรียก `report` · **งานค้างไม่ใช้ view** ส่วนที่มีข้อมูลเป็นคนนับเอง แล้ว `internal/server/pending.go` ส่งตัวนับให้ `report` จึงใช้กติกาเดิมของส่วนนั้น และแหล่งหนึ่งเสียไม่ทำให้แหล่งอื่นหาย (ฝั่งเซิร์ฟเวอร์ทำแล้ว 5 แหล่ง หน้าจอยังไม่มี [SYS-07](../../test/scenarios/SYS-07.md))

### จุดที่แยกยาก และทางที่เลือก

| เรื่อง | วิธี |
|---|---|
| บันทึกบิลต้องสำเร็จพร้อมกันทั้งสต็อก เงิน แต้ม และหนี้ | ธุรกรรมเดียว จุดเริ่มงานเป็นผู้เปิด บิลจากเครื่องขายคือ `sale` ซึ่งกันซ้ำในธุรกรรมเดียวกับบิล แล้วส่งต่อให้ `stock` `cash` `customer` `finance` เขียนตารางของตัวเอง |
| คำตอบซักประวัติของบิลต้องลงแฟ้มลูกค้าด้วย | `sale` บันทึกบิลแล้วให้ `care` เขียน `screening` ซึ่งไม่มีคำตอบ · คำตอบมาอีกคำขอหนึ่งที่ `care` รับเอง หาบิลจาก `event_id` ใน `screening` เก็บใน `screening_answer` แล้วเรียก `customer` ซึ่งตรวจความยินยอมเองและเขียน `customer_asked` ในธุรกรรมเดียวกัน · ไม่ผ่าน `sync_event` เพราะตารางนั้นเก็บเนื้อหาที่ส่งมา |
| รับของเข้าแล้วต้องล้างค้างรับเข้าของบิลเก่า | `backorder` อยู่ใน `stock` ทั้งขายและรับเข้าเรียก `stock` ไม่ต้องเรียกกันเอง |
| ส่วนอื่นใช้เงินในลิ้นชัก เช่น จ่ายผู้ขาย รับชำระหนี้ แต่เรียก `sale` ไม่ได้ | เครื่องส่งเหตุการณ์ของรอบ (เงินเข้าหรือเงินออก) แล้วเอกสารของส่วนนั้นอ้างเลขเหตุการณ์ (ยังไม่มีโค้ด) |
| ซิงก์รับข้อมูลหลายชนิด | `sync` ไม่รู้จักบิล `internal/server` ลงทะเบียนตัวรับของแต่ละส่วนให้ เช่น รอบขาย อุณหภูมิ ลงเวลา |
| ค่าคอมเกิดตอนขาย แต่จ่ายพร้อมค่าแรง | `sale` บันทึก `commission_entry` พร้อมบิล ตอนปิดงวด `payroll` ขอรายการจาก `sale` จดว่าใช้รายการใดแล้วใน `payroll_settlement` ของตัวเอง และส่งค่าใช้จ่ายให้ `finance` ในธุรกรรมเดียว |
| ปิดงวดค่าแรงแตะหลายสาขาพร้อมกัน แต่ธุรกรรมหนึ่งผูกกับสาขาเดียว | [ADR 0030](../adr/0030-entity-transaction-reads-all-writes-one.md): อ่านได้ทุกสาขาของนิติบุคคล เขียนได้ทีละสาขาที่ระบุ |
| กระแสเงินสดต้องรู้วันที่จ่ายค่าแรง แต่ `finance` เรียก `payroll` ไม่ได้ | FIN-03 อยู่ใน `report` · แบ่งเงินที่จ่ายเข้าสาขาตามสัดส่วนของ `payslip_shop_cost` |
| บิลต้องรู้ว่าคนขายใช้เครื่องอยู่ตอนขายหรือไม่ | การปลดล็อกอยู่ใน `org` ซึ่งตอบผ่าน `org.WhoUsed` อย่างเดียว · `sale` นับว่าลำดับของเครื่องมาครบหรือไม่ เพราะบิลและรอบขายอยู่ที่นั่น แล้วเลือกเหตุ |
| งานที่ทำหลังบันทึก เช่น แจ้งเตือน | สร้างงาน River ในธุรกรรมเดียวกัน ไม่เรียกออกไปข้างนอกระหว่างธุรกรรม |
| ตารางล่างอ้างแถวของส่วนบน เช่น `backorder` ที่อ้างบรรทัดของบิล | เก็บ `ref` เป็นข้อความเหมือน `stock_movement` หรือมี foreign key ก็ได้ แต่โค้ดของ `stock` ไม่อ่านตารางของ `sale` |

## 4. ข้างในหนึ่งส่วน

```
internal/modules/sale/
├─ sale.go                 สิ่งที่ส่วนอื่นเรียกได้ ต้นไฟล์บอกว่าดูแลอะไรและไม่ดูแลอะไร
├─ http.go                 รับคำขอ เรียกงาน ตัดช่องตามสิทธิ์
├─ sync.go                 รับบิลจากเครื่องขาย
├─ set.go  changes.go      ข้อมูลขายที่ส่งให้เครื่องขาย ทั้งชุดและเฉพาะที่เปลี่ยน
├─ post.go  return.go      หนึ่งไฟล์ต่อหนึ่งงาน มีไฟล์ทดสอบคู่กัน
└─ internal/
   ├─ saledb/              queries.sql ที่เขียนเอง และโค้ดที่ sqlc สร้าง
   └─ saleapi/             โค้ดที่ oapi-codegen สร้าง
```

- ส่วนอื่นเห็นแค่ `sale.go` ข้างในจึงรื้อเขียนใหม่ได้โดยไม่ต้องแก้ที่อื่น
- ไม่แบ่งเป็นชั้น controller, service, repository และไม่สร้าง interface เผื่อไว้ สร้างเมื่อมีของจริงสองแบบ
- สิทธิ์เข้าใช้ตรวจที่เดียวใน `internal/server` จาก `x-permission` ใน `openapi.yaml` ก่อนถึง `http.go`
- งานเขียนรับ `*db.Tx` งานอ่านรับ `db.Reader` งานอ่านจึงเรียกงานเขียนไม่ได้
- เข้าฐานข้อมูลทางเดียวคือ `platform/db` ซึ่งตั้ง `organization_id`, `legal_entity_id` และ `shop_id` ให้ทุกธุรกรรม สิทธิ์รายแถวจึงกันได้แม้โค้ดลืมกรอง
- ทดสอบกับ PostgreSQL จริง ไม่จำลองฐานข้อมูล

## 5. หน้าเว็บและกติกาขาย

```
web/
├─ embed.go                ฝัง dist/ เข้าเซิร์ฟเวอร์
└─ src/
   ├─ app/                 เส้นทาง เมนู กันหน้าตามสิทธิ์
   ├─ features/            หน้าจอ ชื่อเดียวกับส่วนฝั่ง Go: sale/ stock/ catalog/ … · เว้น bills/ และ shifts/ คือหน้าหลังร้านของบิลและรอบขาย ใช้ API ของ sale แต่แยกจาก sale/ เพราะหน้าขายห้ามเรียก api ตรง
   ├─ ui/                  ปุ่ม ฟอร์ม ตาราง แถบกั้น/เตือน/ไม่ทราบ
   ├─ samples/             หน้าตัวอย่างส่วนประกอบ เปิดที่ /samples.html ตอนพัฒนาเท่านั้น
   ├─ local/               ข้อมูลในเครื่อง คิวบิล ซิงก์ PIN ออฟไลน์ · มีแล้ว:
   │   ├─ products.ts       ค้นสินค้าและแปลบาร์โค้ดจากหน่วยความจำ
   │   ├─ strength.ts       เทียบความแรง
   │   ├─ pin.ts            จับ PIN ที่พิมพ์ผิด และเข้ารหัส PIN ให้เซิร์ฟเวอร์เปิดได้ที่เดียว
   │   ├─ unlock.ts         รูปของข้อมูลปลดล็อกตอนเน็ตหลุด และสิทธิ์ที่คนหนึ่งมีในวันหนึ่ง
   │   ├─ unlock-store.ts   ปลดล็อกในเครื่อง นับ PIN ผิด และเก็บเหตุการณ์ปลดล็อก ล็อกจอ และยืนยันบิล · หน้าจอที่ใช้คือ `app/gate.tsx` และ `app/selling.tsx` สำหรับยืนยันบิล
   │   ├─ unlock-sync.ts    ดึงข้อมูลปลดล็อกจากเซิร์ฟเวอร์เอง
   │   ├─ event-give.ts     ส่งเหตุการณ์หนึ่งครั้ง ใช้โดย `event-send.ts` และ `event-first.ts`
   │   ├─ event-first.ts    ส่งของที่ลำดับต่ำกว่าให้ก่อนบิล ใช้โดย `bill-send.ts`
   │   ├─ event-send.ts     ส่งเหตุการณ์ปลดล็อก ล็อกจอ การยืนยัน และรอบขายให้เซิร์ฟเวอร์เอง
   │   ├─ approval.ts       เนื้อหาที่ยืนยันด้วย PIN และการยืนยันที่ไปกับบิล
   │   ├─ shift.ts          รูปและกติกาของเหตุการณ์รอบขาย ใช้ในธุรกรรมเดียวกับบิล
   │   ├─ shift-store.ts    รอบที่เปิดอยู่ เงินสดสุทธิ เพิ่มเหตุการณ์ของรอบ และปิดรอบ
   │   ├─ entry.ts          แยกจำนวน (3*) เลข และคำค้น
   │   ├─ cart.ts           ตะกร้าของบิลที่กำลังขาย เป็นข้อมูลล้วน รวมคำตอบซักประวัติและการล้างเมื่อเก่า
   │   ├─ cart-check.ts     ยอด ล็อต ด่าน และสิ่งที่เปลี่ยนระหว่างขาย โดยถาม `rules`
   │   ├─ cart-read.ts      ตรวจตะกร้าที่เก็บไว้ก่อนใช้
   │   ├─ open-bill.ts      ถือบิลค้างไว้ในหน่วยความจำขณะล็อกจอ ไม่เก็บลงเครื่อง
   │   ├─ store.ts          เปิดที่เก็บในเครื่องและรุ่นของโครง
   │   ├─ sale-data.ts      รูปของข้อมูลขายรวมข้อมูลร้านบนใบเสร็จ และการตรวจ
   │   ├─ sale-store.ts     เก็บ อ่าน และล้างข้อมูลขาย
   │   ├─ sale-pull.ts      ดึงข้อมูลขายและข้อมูลตัวยาจากเซิร์ฟเวอร์และถือไว้ให้หน้าขาย
   │   ├─ picture-store.ts  เก็บ อ่าน และทิ้งรูปสินค้า ในถังเก็บของตัวเอง
   │   ├─ picture-pull.ts   โหลดรูปสินค้าทีละรูปหลังบิล และหยุดเมื่อจอล็อก
   │   ├─ drug-data.ts      รูปของข้อมูลตัวยาและการแพ้ การตรวจ การอ่าน และค้นชื่อตัวยา
   │   ├─ drug-store.ts     เก็บและอ่านข้อมูลตัวยาและการแพ้
   │   ├─ read.ts           อ่านข้อมูลจากข้างนอกทีละช่อง
   │   ├─ bill.ts           รูปของบิลที่จบแล้ว เลขบิล และล็อตที่หัก
   │   ├─ bill-store.ts     จบบิลและเก็บไว้ในเครื่อง ยังไม่ส่งและยังไม่มีหน้าใดเรียก
   │   ├─ receipt.ts        บิลล่าสุดของเครื่อง เคยมีใบเสร็จหรือยัง และขนาดกระดาษ · หน้าอยู่ใน `features/sale/receipt-dialog.tsx`
   │   ├─ series-store.ts   กุญแจของที่เก็บ ชุดเลขบิลที่ใช้อยู่ และเลขล่าสุดของแต่ละชุด
   │   ├─ series-pull.ts    ขอชุดเลขบิลจากเซิร์ฟเวอร์เอง และบอกเหตุเมื่อยังไม่ได้
   │   ├─ new-key.ts        สร้าง UUID โดยไม่ต้องมี HTTPS
   │   └─ clock.ts          เวลาที่ใช้ขาย · หน้าขายที่ใช้ข้อมูลนี้คือ `features/sale/till-page.tsx` ซึ่ง `app/selling.tsx` ต่อเข้ากับคนและสิทธิ์จาก `/api/me`
   ├─ device/              โปรแกรมช่วยพิมพ์ และวาดฉลากเป็นภาพ
   ├─ api/                 โค้ดที่ Orval สร้าง ห้ามแก้มือ
   └─ sw.ts                service worker เก็บหน้าเว็บไว้เปิดตอนเซิร์ฟเวอร์ดับ build เป็น /sw.js · ข้อความบอกรุ่นใหม่อยู่ที่ app/new-version.tsx · รุ่นของหน้าเว็บอยู่ที่ app/page-version.ts

packages/rules/            ชื่อ @pharmaflow/rules · tsconfig.json และ .oxlintrc.json ของตัวเอง เข้มกว่าของ web
└─ src/
   ├─ index.ts             ที่เดียวที่คนอื่นเรียก และเลขรุ่นของกติกา (rulesVersion)
   ├─ written.ts           เขียนข้อมูลใดก็ได้เป็นข้อความ เพื่อเทียบว่าเหมือนกันหรือไม่
   ├─ price/               ลำดับราคาและส่วนลด หนึ่งไฟล์ต่อหนึ่งขั้น · มีแล้ว: line-price.ts ราคาต่อบรรทัด · bill-lines.ts นับจำนวนรวมทั้งบิลแล้วแบ่งยอดลงบรรทัด · line-override.ts แก้ราคา · bill-discount.ts ส่วนลดท้ายบิลและเพดาน
   ├─ gates/               ด่านก่อนรับเงิน หนึ่งไฟล์ต่อหนึ่งเรื่อง · มีแล้ว: check-sale.ts ถามทุกด่านและดูว่าการยืนยันยังใช้ได้ · kind.ts ด่าน 2 · pharmacist.ts ด่าน 3 และ 4 · stock.ts ด่าน 11 และ 12 · money.ts ด่าน 14 และ 15 · drugs.ts ด่าน 6 และยาซ้ำของด่าน 8 จากคำตอบซักประวัติ · interactions.ts ด่าน 7 และยาตีกันของด่าน 8 · asked.ts ส่วนของด่าน 8 เรื่องซักประวัติที่ไม่ได้คำตอบ · warfarin.ts ส่วนของด่าน 8 เรื่องคนที่กินวาร์ฟาริน · names.ts ด่าน 9 · not-built.ts ด่านที่ยังไม่มี · seal.ts ค่าที่บอกเนื้อหาของบิล
   ├─ history/             answers.ts รูปคำตอบซักประวัติของบิล และเรื่องที่ตรวจไม่ได้
   ├─ lots/                เลือกล็อตตามวันหมดอายุ · มีแล้ว: take-lots.ts เลือกให้ทั้งบิล และรับล็อตที่คนขายหยิบจริง
   ├─ checks/              แพ้ยา ยาซ้ำ ยาตีกัน คำเตือนตามผู้ป่วย · มีแล้ว: drug-facts.ts รูปข้อมูลตัวยาที่เครื่องส่งให้ และรู้ตัวยาของสินค้าครบหรือไม่
   └─ dose/                ค่าไต ยาน้ำเด็ก (ระยะ 2)
```

- `features` ไม่เรียกกันเอง ลบหรือเขียนใหม่ทีละหน้าได้
- **หน้าขายห้ามเรียก `api` ตรง** อ่านและเขียนผ่าน `local` เสมอ ทางออนไลน์กับออฟไลน์จึงเป็นทางเดียวกัน ([ADR 0006](../adr/0006-sell-through-local-queue.md))
- `rules` รับข้อมูลเข้า คืนผลออก ไม่รู้จักหน้าจอ เน็ต ฐานข้อมูล หรือนาฬิกา และมีเลขรุ่นที่บิลทุกใบเก็บไว้ ([ADR 0007](../adr/0007-sale-rules-on-terminal.md)) · แก้แล้วข้อมูลเดิมอาจได้ผลใหม่ ต้องเพิ่มเลขรุ่นหนึ่ง ลืมแล้วการทดสอบใน `version.test.ts` ไม่ผ่านและบอกว่าต้องทำอะไร · ตอนนี้มีราคาต่อบรรทัด แก้ราคา ส่วนลดท้ายบิล การเลือกล็อต และด่านก่อนรับเงินชุดแรก ([POS-02](../../test/scenarios/POS-02.md)) หน้าขายใน `web/src/features/sale` เรียกใช้แล้ว
- กติการาคาฝั่ง Go มีที่เดียวต่อเรื่อง: `catalog/line_price.go` เลือกราคาของหน่วยและแบ่งยอดลงบรรทัด (คู่กับ line-price.ts และ bill-lines.ts) · `sale/price.go` แก้ราคา ส่วนลดท้ายบิล และข้อที่ต้องอนุมัติ (คู่กับ line-override.ts และ bill-discount.ts) · `sale/check.go` เทียบบิลที่ส่งมากับผลของสองไฟล์นี้ และจดเลขรุ่นของ `packages/rules` ที่ฝั่ง Go ให้ผลตรงกัน เพิ่มรุ่นแล้วต้องแก้เลขนี้ด้วย ไม่อย่างนั้นการทดสอบของ `sale` ไม่ผ่าน · `platform/money` คูณและหารสตางค์โดยไม่ผ่านทศนิยม
- ผลตรวจมี 4 แบบ: กั้น เตือน ไม่พบคำเตือนจากข้อมูลที่มี และตรวจไม่ได้ ไม่มีค่าที่แปลว่า "ปลอดภัย"
- กรณีทดสอบอยู่ใน `test/cases/` ฝั่ง TypeScript ตรวจผลเต็ม ฝั่ง Go ตรวจยอดรวม สิทธิ์ สต็อก การยืนยัน และด่านที่ข้ามไม่ได้ · เภสัชกรเพิ่มกรณีได้ในไฟล์ชุดเดียวกัน · มีแล้ว: `line-price.json` ราคาต่อบรรทัด ฝั่ง Go ใช้ตรวจ `pricesOf` ของ `catalog` กับฐานข้อมูลจริง · `bill-discount.json` จำนวนรวมทั้งบิล แก้ราคา และส่วนลดท้ายบิล ฝั่ง Go ใช้ตรวจ `priceBill` ของ `sale` ด้วยผลเต็มเหมือนเครื่องขาย · `sale-lots.json` ล็อตที่จะตัด ฝั่ง Go ใช้ตรวจ `Take` ของ `stock` กับฐานข้อมูลจริง · `sale-gates.json` ด่านก่อนรับเงิน ยังไม่มีฝั่ง Go จนกว่าเซิร์ฟเวอร์รับบิลได้ (issue 41) · ในไฟล์มีคำอธิบายแต่ละช่อง ช่องที่ฝั่งใดไม่รู้จักทำให้การทดสอบไม่ผ่าน

## 6. จะเปลี่ยนเรื่องนี้ แก้ที่ไหน

| จะเปลี่ยน | แก้ที่ | ไม่ต้องแตะ |
|---|---|---|
| เพิ่มหรือแก้ด่านก่อนขาย | ไฟล์เดียวใน `rules/gates` + กรณีทดสอบ · ด่านที่ข้ามไม่ได้ต้องเพิ่มใน `sale/sync.go` ด้วย | หน้าขาย เพราะแสดงผลจากรายการด่าน |
| กฎหมายเปลี่ยนประเภทยา | เพิ่มแถว `legal_rule` พร้อมวันเริ่มมีผล | โค้ด · บิลเก่ายังใช้กติกา ณ วันที่ขาย |
| อัตราประกันสังคมหรือภาษีเปลี่ยน | เพิ่มแถว `payroll_rule` พร้อมวันเริ่มใช้ แล้วออกรุ่นใหม่ · ค่าจ้างขั้นต่ำ ร้านใส่เองใน `minimum_wage` | โค้ดคิดค่าแรง · สลิปที่ปิดแล้วไม่เปลี่ยน |
| แบบ ขย. หรือไฟล์ Track and Trace เปลี่ยน | เพิ่มแบบใหม่ใน `law` คู่กับแบบเดิม เลือกตามวันที่ | การขาย · เอกสารเก่าพิมพ์ซ้ำได้ตามแบบเดิม |
| เรื่องที่หน่วยงานตอบแล้ว | คำตอบใน `shop_option` ([ADR 0022](../adr/0022-strict-defaults-for-unconfirmed-topics.md)) | กติกาอื่น |
| รายการกลาง บาร์โค้ด ข้อความยา คำเตือน ยาตีกัน | repo private ของข้อมูลกลาง แล้วสร้าง migration ใหม่ | โค้ด · ข้อที่ร้านตรวจแล้วใช้ฉบับเดิมต่อจนกว่าเภสัชกรเลือกฉบับใหม่ |
| วิธีรับเงินใหม่ | `rules` ถ้ามีผลต่อยอด, `sale`, หน้ารับเงิน | สต็อก ฉลาก ขย. |
| เครื่องพิมพ์รุ่นใหม่ | repo ของ POS agent | เว็บและเซิร์ฟเวอร์ เพราะส่งเป็นภาพเหมือนเดิม |
| รายงานใหม่ | `report` และหน้าใน `features/report` | ส่วนที่บันทึกข้อมูล |
| สีหรือธีม | `design-system` | หน้าจอแต่ละหน้า |
| เพิ่มช่องข้อมูล | migration ใหม่ + `queries.sql` + `openapi.yaml` ของส่วนนั้น + หน้าจอ + ตัดสินว่าร่องรอยเก็บค่าของช่องนั้นหรือไม่ แล้วลงใน `shown` หรือ `hidden` ของ `internal/platform/audit/exceptions_test.go` ([05](05-data-model.md) กติกา 15) และตัดสินว่าหน้าร่องรอยแสดงช่องนั้นหรือไม่ ลงใน `traced` หรือ `notInTrace` ของ `internal/modules/org` ([12](12-api-design.md) ข้อ 9) ถ้าเก็บค่า migration ต้องสร้าง trigger `platform.trace` ใหม่ที่ระบุช่องครบทั้งช่องเดิมและช่องใหม่ · ถ้าเป็นช่องที่แก้ได้และเป็นข้อมูลส่วนตัว หรือเป็นช่องใดก็ตามของ `customer`, `care` และ `payroll` ([ADR 0018](../adr/0018-append-only-records.md)) migration เดียวกันต้องสร้างตารางเก็บค่าเดิมในส่วนนั้น เหมือน `buyer_name_change` และเขียนชื่อตารางนั้นใน `hidden` + ค่าตัวอย่างของช่องใน `data` ของ `internal/platform/db/db_test.go` | ส่วนอื่น |
| เพิ่มตาราง | migration ใหม่ที่มี `grant`, สิทธิ์รายแถว และ trigger `platform.trace` ([05](05-data-model.md) กติกา 15) + ทุกช่องใน `shown` หรือ `hidden` และตารางเก็บค่าเดิมของช่องที่แก้ได้ซึ่งเป็นข้อมูลส่วนตัวหรือเป็นของสามส่วนนั้น เหมือนแถวบน + แถวตัวอย่างใน `data` ของ `internal/platform/db/db_test.go` | ส่วนอื่น |
| เปลี่ยนชื่อ ย้าย หรือลบตารางหรือช่อง เติมค่าให้ช่องที่เคยว่าง หรือเปลี่ยนจำนวนทศนิยม | migration ใหม่ + รายการใน `changed` ของ `internal/platform/db/exceptions_test.go` พร้อมเหตุผล ([db/S26 และ S27](../../test/scenarios/db.md)) เจ้าของต้องอนุญาตก่อน merge | ตัวการทดสอบ |
| เพิ่มงานเบื้องหลัง | ค่าคงที่ของชนิดงานในส่วนที่เพิ่ม + ผู้ทำใน `server.Jobs` ([12](12-api-design.md) ข้อ 7) | `platform/jobs` |
| เพิ่มแหล่งงานค้าง | ตัวนับ หรือตัวที่บอกทีละรายการ (`List`) ที่รับ `db.Reader` ใน `pending.go` ของส่วนที่มีข้อมูล + หนึ่งรายการใน `internal/server/pending.go` ที่บอกชื่อ ความเร่งด่วน หน้าที่ไปแก้ และ**สิทธิ์ทุกข้อที่ต้องมีจึงจะทำงานนั้นได้** (`Needs` หรือ `AnyOf` เมื่อมีข้อใดข้อหนึ่งก็พอ) ไม่บอกสิทธิ์แล้วโปรแกรมไม่เปิด | `report` และ `openapi.yaml` |
| งานเรื่องใหม่ทั้งเรื่อง | โฟลเดอร์ใหม่ใน `modules` และ `features` + ลงทะเบียนใน `server` และ `tools/boundaries/modules.txt` + migration `<เลข>_platform_<เรื่อง>.sql` ที่สร้าง schema ชื่อเดียวกัน | ส่วนเดิม เว้นแต่ต้องเรียกใช้ |

- ด่าน ตัวรับซิงก์ งานเบื้องหลัง และแหล่งงานค้าง ต่อเพิ่มด้วย**รายการที่เขียนไว้ชัดในไฟล์เดียว** ไม่ลงทะเบียนตัวเองแบบซ่อน จึงไล่อ่านได้ว่าอะไรทำงานบ้าง
- **สัญญาณว่าแบ่งผิด**: แก้เรื่องเดียวแต่ต้องแตะเกิน 3 ส่วนบ่อย ๆ ให้ทบทวนขอบเขต ไม่ใช่เพิ่มทางลัด

## 7. เปลี่ยนแล้วงานเดิมไม่พัง

**ของที่แจกไปแล้วเปลี่ยนไม่ได้ เพิ่มได้อย่างเดียว**

| ของ | กติกา | เพราะ |
|---|---|---|
| migration | แจกแล้วห้ามแก้ไฟล์เดิม ต้องอัปเดตได้จากทุกรุ่นที่เคยแจก · เลขใหม่ต้องสูงกว่าเลขสูงสุดบน `main` (`make verify` ตรวจ) | ร้านอาจข้ามหลายรุ่น · ฐานที่อัปเดตแล้วไม่ยอมรับเลขที่ต่ำกว่า |
| บิลจากเครื่องขาย (`api/sync/`) | มีเลขรุ่นทุกชนิด เซิร์ฟเวอร์รับ**ทุกรุ่นที่เคยแจก** โดยแปลงขึ้นทีละรุ่น | เครื่องที่ปิดไว้นานอาจมีบิลค้าง บิลห้ามหาย |
| API อื่น | หน้าเว็บรุ่นก่อนหน้าหนึ่งรุ่นยังใช้ได้ · รุ่นเก่ากว่านั้นเซิร์ฟเวอร์ยังไม่ปฏิเสธ แค่ลง log และหน้าเว็บบอกว่าคนละรุ่น | หน้าเว็บเปลี่ยนรุ่นเมื่อคนกดหรือปิดทุกแท็บ ([06](06-offline-printing.md) ข้อ 2) |
| ข้อมูลในเครื่องขาย | เปลี่ยนโครงแล้วบิลค้างต้องอยู่ครบ | เหมือนบิลจากเครื่องขาย |
| ข้อมูลกลาง | มากับ migration ของโปรแกรมรุ่นนั้น จึงตรงกับตารางเสมอ · migration ที่ออกแล้วไม่แก้ ข้อมูลผิดให้ออกรุ่นใหม่ ([ADR 0036](../adr/0036-products-come-from-central-catalogue.md)) | ร้านข้ามรุ่นได้โดยไม่ต้องนำเข้าไฟล์ |
| เลขของตัวยาและเนื้อหา | ไม่เปลี่ยน ไม่ใช้ซ้ำ ถอนได้แต่ต้องประกาศ | การยอมรับของร้านอ้างเลขเหล่านี้ |
| ไฟล์สำรอง | รุ่นใหม่กู้ไฟล์ของรุ่นเก่าได้ | ใช้ตอนเครื่องเสีย |

ลบหรือเปลี่ยนชื่อคอลัมน์ใน migration เดียวได้ ไม่ต้องทำเป็นหลายรุ่น เพราะอัปเดตทำในสำเนา และรุ่นเดิมกลับไปใช้ฐานเดิม ([ADR 0016](../adr/0016-upgrade-on-a-copy.md))

**`test/compat/`** ทดสอบกับ POS agent ทุกรุ่นที่ยังรองรับด้วย ทั้งคำสั่งพิมพ์และการต่อเครื่องขายเข้าร้าน · ทุกครั้งที่ออกรุ่น เก็บไฟล์สำรองของร้านสมมติ บิลทุกชนิด และข้อมูลในเครื่องขายของรุ่นนั้นไว้ CI ลองอัปเดต กู้ และส่งบิลจากทุกรุ่น ถ้ารุ่นใดใช้ไม่ได้ ออกรุ่นใหม่ไม่ได้

**ขอบเขตที่เครื่องตรวจให้ ไม่ต้องอาศัยความจำ**

| กติกา | ตรวจด้วย | สถานะ |
|---|---|---|
| ไม่เรียก SQL หรือโค้ดภายในของส่วนอื่น | ตัวแปลภาษา Go | ใช้แล้ว |
| SQL อยู่ใน `queries.sql` เท่านั้น โค้ด Go ไม่สั่งรัน SQL เอง ยกเว้นในการทดสอบ | `forbidigo` ใน `.golangci.yml` | ใช้แล้ว ยกเว้นการเรียกผ่าน interface ที่ไม่มีชื่อหรือ generic |
| เรียกได้เฉพาะส่วนในตารางข้อ 3 และส่วนใหม่ต้องลงทะเบียน | `tools/boundaries` อ่านรายการ import | ใช้แล้ว |
| อ่านและเขียนได้เฉพาะตารางของตัวเอง ส่วน `report` อ่านได้เฉพาะ view | `tools/boundaries` อ่าน `queries.sql` และ migration เจ้าของคือชื่อ schema · ห้ามตั้งชื่อย่อในคำสั่งซ้ำกับชื่อส่วนงาน เพราะแยกจากชื่อตารางไม่ออก · `queries.sql` มีได้แค่คำสั่งอ่านและแก้แถว | ใช้แล้ว |
| migration เปลี่ยนได้เฉพาะ schema ของส่วนในชื่อไฟล์ ยกเว้นอ้าง foreign key และ**เรียก**ฟังก์ชันของ `org` กับ `platform` ที่สิทธิ์รายแถวใช้ แก้ฟังก์ชันนั้นไม่ได้ · คำสั่งเรื่องบัญชี สิทธิ์เริ่มต้น สิทธิ์ของทั้งฐาน และส่วนเสริม อยู่ในไฟล์ของ `platform` เท่านั้น · ตัวตรวจกันความพลาด ไม่ได้กันคนที่ตั้งใจซ่อน ผู้รีวิวต้องดูคำสั่งที่ประกอบขึ้นตอนรัน | `tools/boundaries` | ใช้แล้ว |
| ส่วนใหม่ต้องมี schema ชื่อเดียวกัน สร้างในไฟล์ `<เลข>_platform_<เรื่อง>.sql` | `tools/boundaries` | ใช้แล้ว |
| หน้าขายไม่เรียก `api` และ `features` ไม่เรียกกันเอง | กติกา import ของ Oxlint | ใช้แล้ว |
| `rules` ไม่ import ของอื่น และไม่อ่านนาฬิกา | Oxlint ตาม `packages/rules/.oxlintrc.json` ยกเว้นไฟล์ทดสอบ · กันความพลาด ไม่ได้กันคนที่ตั้งใจซ่อน ผู้รีวิวยังต้องดู | ใช้แล้ว |
| `rules` ไม่รู้จักหน้าจอและเน็ต | TypeScript ตาม `packages/rules/tsconfig.json` ซึ่งไม่มีชนิดของเบราว์เซอร์และ Node | ใช้แล้ว |
| โค้ดที่สร้างอัตโนมัติตรงกับต้นทาง | CI สร้างใหม่แล้วเทียบ | ใช้แล้ว |
| ไลบรารีที่แจกไปกับโปรแกรมใช้สัญญาอนุญาตที่ยอมรับแล้ว | `make gen` อ่านสัญญาแล้วเขียน THIRD-PARTY-NOTICES ถ้าเจอสัญญาอื่นจะหยุด | ใช้แล้ว |
| ไม่มีชื่อต้องห้ามหรือข้อมูล TMT ใน repo | `make verify` ก่อน push | ใช้แล้ว |
| ทุก scenario มีการทดสอบที่อ้างเลข | `make check` | ใช้แล้ว |

`tools/boundaries/modules.txt` เป็นต้นทางของช่อง "เรียกใช้" ในตารางข้อ 3 แก้ที่ไฟล์นั้นก่อนแล้วแก้ตารางตาม · ใช้ Oxlint แทน ESLint เพราะ typescript-eslint ยังไม่รองรับ TypeScript 7

## 8. ไลบรารีแต่ละตัวอยู่ที่เดียว

| ของภายนอก | เรียกได้จาก | ถ้าต้องเปลี่ยน |
|---|---|---|
| Fiber | `server`, `http.go` และโค้ดที่สร้าง | กติกาของร้านไม่เปลี่ยน |
| pgx, sqlc | `platform/db` และ `internal/<ส่วน>db` · `platform/log` ใช้แค่ข้อผิดพลาดของ pgx · `platform/dbaddress` ใช้แค่ตัวอ่านที่อยู่ ไม่เชื่อมต่อ · `cmd/pharmaflow` ใช้ข้อผิดพลาดของ pgx และถือ `pgxpool.Pool` เพื่อส่งต่อ · `platform/jobs` ส่งธุรกรรมกับ pool ให้ River · ทั้งสี่ไม่สั่ง SQL เอง ยกเว้นเงื่อนไขเดียวใน `platform/jobs` ที่เป็นข้อความตายตัวส่งให้ River หางานที่จบโดยไม่สำเร็จ (`forbidigo` กันไม่ให้เพิ่มที่อื่น) | แก้ทีละส่วนได้ |
| River | `platform/jobs` (การทดสอบตรวจ) · migration 7 สร้างตารางด้วยโค้ดใน `platform/jobs/schema` จึงไม่มีไฟล์ใน `db/migrations` | แก้ที่เดียว |
| golang.org/x/crypto | `org/secret.go` ค่าแฮช argon2id ของ PIN และรหัสผ่าน · ไลบรารีของทีม Go มีอยู่แล้วเพราะไลบรารีอื่นใช้ | แก้ที่เดียว ค่าแฮชบอกวิธีและต้นทุนของตัวเอง |
| golang.org/x/term | `cmd/pharmaflow/shop.go` ซ่อนรหัสผ่านที่พิมพ์ตอนสร้างร้าน · ไลบรารีของทีม Go | แก้ที่เดียว |
| golang.org/x/sys | `platform/disk` เฉพาะบน Windows เพราะ Go เองถามที่ว่างของดิสก์ไม่ได้ · มีอยู่แล้วเพราะไลบรารีอื่นใช้ | แก้ที่เดียว |
| โฟลเดอร์ / S3 | `platform/files` | แก้ที่เดียว |
| Dexie | `web/src/local` | หน้าจอไม่เปลี่ยน |
| shadcn/ui, Base UI, TanStack Table | `web/src/ui` | หน้าจอไม่เปลี่ยน |
| qrcode-generator | `web/src/features/sale/pay-qr.tsx` วาด QR พร้อมเพย์ · ไม่เขียนเองเพราะการแก้ข้อผิดพลาดและการเลือกลายของ QR ผิดนิดเดียวลูกค้าก็สแกนไม่ได้ และเห็นได้แค่ตอนลองกับแอปธนาคารจริง · ไม่มีไลบรารีอื่นตามมาและไม่ใช้เครือข่าย · ข้อความใน QR เขียนเองที่ `web/src/local/promptpay.ts` | แก้ที่เดียว |
| เครื่องพิมพ์ ลิ้นชัก | repo ของ POS agent | เว็บไม่เปลี่ยน |

- เพิ่มไลบรารีใหม่ต้องตอบได้ว่าเขียนเองไม่คุ้มเพราะอะไร และจดใน [THIRD-PARTY-NOTICES](../../THIRD-PARTY-NOTICES.md)
- อัปเดตไลบรารีเป็นรอบ เสนอเดือนละครั้ง แยกจากงานฟีเจอร์ · ช่องโหว่ความปลอดภัยทำทันที

## 9. คำสั่ง โค้ดที่สร้าง และ CI

[Makefile](../../Makefile) ที่ราก repo เป็นทางเข้าเดียว คนพัฒนากับ CI เรียกคำสั่งเดียวกัน พิมพ์ `make` เพื่อดูว่าตอนนี้มีอะไรใช้ได้

| คำสั่ง | ทำอะไร | เริ่มมี |
|---|---|---|
| `make setup` | ลงของที่ต้องใช้ | มีแล้ว |
| `make check` | ตรวจชนิด รูปแบบ ขอบเขต และ design system | มีแล้ว |
| `make build` | design system → เว็บ → เซิร์ฟเวอร์ | มีแล้ว |
| `make dev` | เปิด PostgreSQL สำหรับพัฒนา เซิร์ฟเวอร์ และเว็บ | มีแล้ว |
| `make gen` | สร้างโค้ดจาก `api/` และ `queries.sql` | มีแล้ว |
| `make test` | กติกา เว็บ และ Go กับ PostgreSQL จริง | มีแล้ว ยกเว้นกติกา |
| `make migration name=…` | สร้างไฟล์ migration ลำดับถัดไป | P1.1 |
| `make installer` | รวมเป็นตัวติดตั้ง Windows | P1.1 |
| `make verify` | รันเฉพาะที่งานนี้ต้องตรวจก่อน merge แล้วออกใบผ่าน ([11](11-ai-sdlc.md) ข้อ 4) | มีแล้ว ยกเว้นการทดสอบหน้าจอ |
| `make review` | พิมพ์ใบสั่งให้ผู้รีวิวจากโค้ดที่ผ่านด่านแล้ว ([11](11-ai-sdlc.md) ข้อ 6) | มีแล้ว |
| `make trial CMD='…'` | ลองคำสั่งในสำเนาของโค้ดที่ลบตัวเองเมื่อจบ `DB=1` เพิ่ม PostgreSQL · `make trial-clean` เก็บของที่ค้าง ([11](11-ai-sdlc.md) ข้อ 2) | มีแล้ว |
| `make prove` | ทำโค้ดให้ผิดตาม `.verify/breaks.json` แล้วบอกว่าการทดสอบใดจับได้ | มีแล้ว |
| `make ready ISSUE=…` | รวม `main` เขียนไฟล์โจทย์ บอกจำนวนบรรทัดที่เพิ่ม รันด่าน และออกใบสั่งรีวิว | มีแล้ว |
| `make finish` | หลัง merge ลบ worktree กับ branch ในเครื่อง | มีแล้ว |
| `make ask` | พิมพ์รายการที่อาจลดด่านพร้อมรหัส ตามที่ `make merge` จะถามเจ้าของ โดยไม่รวม `main` ไม่ส่งอะไร และไม่ merge ([11](11-ai-sdlc.md) ข้อ 4) | มีแล้ว |
| `make merge` | รวม `main` ตรวจซ้ำ เปิด PR และ merge เมื่อมีใบผ่าน ผลรีวิว และคำอนุญาตของเจ้าของครบ ([11](11-ai-sdlc.md) ข้อ 4) | มีแล้ว |
| `make e2e` | ทดสอบในเบราว์เซอร์ | P1.1 |
| `make compat` | ทดสอบกับข้อมูลทุกรุ่นที่แจกแล้ว | P1.6 |

- เพิ่มคำสั่งเมื่อใช้ได้จริงเท่านั้น
- แต่ละคำสั่งเรียกเครื่องมือตรง ๆ และใช้ได้ทั้งใน cmd และ sh งานที่ต้องเขียนหลายขั้นอยู่ใน `tools/` ไม่เขียนใน Makefile
- Windows ไม่มี `make` มาให้ ลงด้วย `winget install ezwinports.make` · ร้านไม่ต้องใช้ เพราะมีไว้สำหรับคนพัฒนา

| ต้นทาง | เครื่องมือ | ได้ |
|---|---|---|
| `api/openapi.yaml` | oapi-codegen แยกตาม tag, Orval | `internal/<ส่วน>api`, `web/src/api` |
| `api/sync/` | เครื่องมือเดียวกัน เฉพาะชนิดข้อมูล | ฝั่งรับและฝั่งส่ง |
| `api/helper.yaml` | เครื่องมือเดียวกัน เฉพาะชนิดข้อมูล | ฝั่งเว็บ ส่วนฝั่งรับอยู่ใน repo ของ POS agent |
| `db/migrations` + `queries.sql` | sqlc หนึ่งแพ็กเกจต่อหนึ่งส่วน | `internal/<ส่วน>db` |

- โค้ดที่สร้างแล้ว commit ลง repo คนที่ clone จึง build ได้เลย · `web/dist` ไม่ commit มีแค่ไฟล์ว่าง `.keep` ให้ `go build` ผ่านตั้งแต่ครั้งแรก (ทดลองแล้ว)
- `ci.yml` รันพร้อมกัน: โค้ดที่สร้างและขอบเขต · กติกาและเว็บ · Go กับ PostgreSQL 19 · build Windows และ Linux · เบราว์เซอร์ · `compat` · ชุด Compose: เปิด ขาย ฆ่า สำรอง และกู้ (ยังไม่ได้สร้าง)
- `release.yml` สร้างตัวติดตั้งและ image จาก tag เท่านั้น ร้านกดอัปเดตเอง

**วิธีแก้งานหนึ่งเรื่อง** ([11](11-ai-sdlc.md)): แก้เอกสารแบบ → เขียน scenario → เขียนการทดสอบ → แก้ในส่วนเดียว → `make verify` → รีวิว → PR เล็กหนึ่งเรื่อง · เปลี่ยนขอบเขต เจ้าของตาราง หรือเทคโนโลยี ต้องมี ADR

## 10. สร้างส่วนไหนเมื่อไร

| ช่วงใน [แผน](https://github.com/somprasongd/pharmaflow/milestones) | เริ่มมี |
|---|---|
| P1.1 ฐานระบบ | `api` `cmd` `platform` `server` `host` `setup` `org` `ops` (ตรวจสุขภาพระบบ) `db` `deploy` `tools` `.github` `web` (app, ui) `test` (scenarios, e2e) |
| P1.2 สินค้า รับเข้า ล็อต | `drugref` `catalog` `stock` `purchase` และ `report` (งานค้าง) |
| P1.3 ขาย รับเงิน บิล คืน | `packages/rules` `test` `sync` `cash` `sale` `web/src/local` `web/src/device` และ POS agent รุ่นแรกใน repo แยก ซึ่งต้องตั้งด่านและการรีวิวให้เสร็จก่อนเริ่มเขียน |
| P1.4 เภสัชกร ความปลอดภัย ฉลาก | `customer` `care` `label` |
| P1.5 ขย. อุณหภูมิ รายงาน | `law` และหน้ายอดขายใน `report` |
| P1.6 สำรอง อัปเดต พร้อมแจก | ส่วนที่เหลือของ `ops` และ `test/compat` ตั้งแต่รุ่นแรกที่แจก |
| P2.1 ขึ้นไป | `finance` และส่วนเพิ่มในโฟลเดอร์เดิม |

โค้ดใน `spikes/01-shop-machine` เขียนใหม่โดยใช้เป็นตัวอย่าง: `internal/pg` และ `internal/lan` → `host` · `internal/helper` → repo ของ POS agent · `cmd/setup` → `setup` ยกเว้นส่วนของเครื่องขาย (`counter.go`) → repo ของ POS agent · `backup.go` และ `upgrade.go` → `modules/ops` · `web/src/db.ts` และ `sync.ts` → `web/src/local` · ส่วน SQLite ไม่นำมาใช้

## 11. ทดลองแล้ว และยังไม่ได้พิสูจน์

**ทดลองแล้ว**

- oapi-codegen, Orval และ sqlc สร้างโค้ดแยกตามส่วนจาก OpenAPI ไฟล์เดียวและ migration ชุดเดียวได้ รวมถึงคำสั่ง SQL ที่ใช้สอง schema
- เซิร์ฟเวอร์ไม่แก้โครงฐานข้อมูลเอง ถ้าฐานเก่ากว่าหรือใหม่กว่าโปรแกรมจะไม่เปิด และบอกว่าต้องทำอะไร ต้องสั่ง `pharmaflow migrate` แยก เพื่อให้การอัปเดตทำในสำเนาได้ ([ADR 0016](../adr/0016-upgrade-on-a-copy.md))
- sqlc ใช้ไฟล์ที่ผู้พัฒนา sqlc ออกให้และตรวจ SHA-256 เพราะ build เองบน Windows นานเกินไป

**ยังไม่ได้พิสูจน์**

- การรับบิลจากทุกรุ่นที่เคยแจก ใน spike ลองแค่ย้อนหนึ่งรุ่น
- Dexie กับ service worker ใช้แล้ว แต่ยังไม่ได้ลองกับ Windows, Edge, Safari และ Firefox ([06](06-offline-printing.md) ข้อ 2) และยังติดตั้งเป็นแอปไม่ได้
