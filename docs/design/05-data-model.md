# 05 · โมเดลข้อมูล

ข้อเสนอเบื้องต้น ยังไม่ใช่ schema จริง
ทุกตารางมี `id`, `created_at/by`, `updated_at/by` · เงินเป็นจำนวนเต็มหน่วยสตางค์ ทุนต่อหน่วยที่หารไม่ลงตัวเก็บ `numeric` ไม่ใช้เลขทศนิยมลอยตัว · เวลาเก็บ `timestamptz` แสดง พ.ศ. เขตเวลาไทย

**ใช้ร่วมทั้งองค์กร** (มี `organization_id`): สินค้า หน่วย บาร์โค้ด ตัวยา ฉลาก ผู้ขาย ลูกค้า สุขภาพและแพ้ยา สมาชิกและแต้ม ผู้ใช้ การยอมรับเนื้อหายา
**แยกต่อสาขา** (มี `shop_id`): ราคา ต้นทุน ล็อต สต็อก บิล รับเข้า รอบขาย เครื่อง ใบอนุญาต บัญชี ขย. อุณหภูมิ การเงิน

## ร้านและผู้ใช้
- **organization**: name · **shop** (หนึ่งแถว = หนึ่งสาขา): organization_id, code, name, address_short, tax_address, license_no, tax_id, tax_branch, phone, pharmacist_name, vat_registered, vat_rate, logo, currency
- **shop_option** (เรื่องที่ยังไม่ยืนยัน): shop_id, key, enabled, enabled_by, enabled_at, reason, answer (ทำได้/มีเงื่อนไข/ทำไม่ได้), answered_by, answer_ref, answer_date, condition, file_object_id · ไม่มีแถว = ปิด · เปลี่ยนทุกครั้งลง `audit_log`
- **shop_setting**: key, value (ธีมสีของร้านเก็บที่ key `theme`) · **device**: code, name, layout, color_mode (light/dark/auto), shortcuts, printer/label/receipt/drawer settings
- **staff**: name, role, pin_hash, license_no, active, sales_scope (all/own) · **staff_permission**: staff_id, permission, allowed
- **staff_shop**: staff_id, shop_id, role (พนักงานหนึ่งคนอยู่ได้หลายสาขา)

## สินค้า
- **legal_category**: name, legal_class, goes_to_ky9/10/11 · **shop_category**: name, parent_id
- **product**: code, trade_name, generic_name, print_name, aliases, legal_category_id, shop_category_id, base_unit, dosage_form, manufacturer, pack_size, registration_no, tmt_tpu_id (→ ฐานยา, ว่างได้ ซ้ำได้), tax_type, default_sale_qty, sale_note, default_usage, ky11_flag, tramadol_type (สูตรเดี่ยวเม็ด/สูตรผสมเม็ด/อื่น, ว่าง = ไม่ใช่), tablets_per_base (null = ไม่ทราบ), narrow_therapeutic, infant_formula, print_name, no_label, needs_detail, no_active_ingredient, merged_into_id (สินค้าซ้ำที่รวมแล้ว)
- **shop_product** (ต่อสาขา): shop_id, product_id, last_cost, pick_fee, reorder_point, max_qty, fixture_id?, shelf_no?, shelf_order?, default_supplier_id, suspended · ไม่มีแถว = สาขานี้ไม่เปิดขาย
- **product_unit**: name, factor_to_base, is_default_purchase, fda_package_code (ใช้ใน Track and Trace) · **shop_unit_price** (ต่อสาขา): shop_id, product_unit_id, retail_price, member_price
- **product_price_tier** (ต่อสาขา): shop_id, product_unit_id, tier (1–5), price · **product_qty_price** (ต่อสาขา): shop_id, product_id, min_qty_base, unit_price, total_price
- **product_barcode**: product_id, product_unit_id, barcode (ไม่ซ้ำในองค์กร), confirmed_by/at · **product_image**
- **active_ingredient**: code (ถาวร ไม่ใช้ซ้ำ `ING-…` ของโครงการ ของร้านใช้ชุดแยก), name_en, name_th, merged_into_id · **ingredient_alias**: ingredient_id, name, source · **tmt_substance_match** (คู่ที่ร้านจำไว้ ไม่แจก): tmt_substance_id, ingredient_id, matched_by (ชื่อตรง/เภสัชกร), confirmed_by/at · **product_ingredient**: product_id, ingredient_id, strength, strength_unit, source, confirmed_by
- **bundle**: code, barcode, name, price_mode, fixed_price · **bundle_item**: product, unit, qty

- **shop_room** (ต่อสาขา): width_cm, depth_cm, height_cm · **shop_fixture**: shop_id, code (ไม่ซ้ำในสาขา), name, kind, shelf_count, แล้วขนาดกับตำแหน่งที่ว่างได้จนกว่าจะวาดผัง: x_cm, y_cm, width_cm, depth_cm, height_cm, base_cm, rotation

## สต็อก
- **lot** (หนึ่งแถวต่อการรับหนึ่งบรรทัด เลขล็อตเดียวกันรับสองครั้งเป็นสองแถว เพราะ ขย.10/11 แยกแผ่นตามการรับ): product_id, lot_no, mfg_date, exp_date, unit_cost (null = ไม่ทราบ), supplier_id, receipt_line_id, note
- **stock_balance**: lot_id, status (ขายได้/กัก/รอทำลาย), qty (≥ 0)
- **stock_movement** (เพิ่มอย่างเดียว ห้ามแก้): lot_id, status, qty_delta, type (receive, sale, return, void, adjust, count, quarantine_in/out, destroy, supplier_return, transfer_in/out), ref, reason
- **recall_case**: lot, เหตุผล, ผู้ซื้อที่ติดต่อแล้ว
- **backorder** (ค้างรับเข้า): sale_line_id, qty_open, reason, resolved_lot_id
- **stock_count** + **stock_count_line**: scope, mode, lot_id?, system_qty, counted_qty (null = ไม่นับ), counted_by
- **disposal** (DS-…) + lines: method, witness · **transfer** + lines: from/to, status, sent_by ≠ received_by, override_reason

## ซื้อ
- **supplier**: name, tax_id, phone, contact, address, credit_days, fda_partner_type, fda_partner_code · **supplier_license**: เลขที่, วันหมดอายุ, ไฟล์
- **purchase_request**, **purchase_order** + lines: status, reason, needed_by, approved_by, pharmacist_signed_by/at (ทรามาดอล)
- **goods_receipt**: supplier_id, bill_no, received_date, tax_mode, vat_rate, bill_discount, due_date, status, void_reason
- **goods_receipt_line**: product, unit, qty, free_qty, line_total, line_discount, unit_cost_net, new_retail_price, lot_no, mfg, exp, anomaly_confirmed_by
- **supplier_payment**, **supplier_payment_drawer**: shift_id, amount · **supplier_return** + lines: type (refund/exchange), destination, cause

## ลูกค้า
- **customer**: name, phone, sex, birth_date, id_last4, id_hash, address, tax_id, tax_branch, tax_address, is_wholesale, buyer_license_no, buyer_license_expiry, price_tier, credit_days, credit_limit, member_tier_id, tier_locked, special_group_id, note
- **customer_health** (แยกตาราง คุมสิทธิ์): weight, height, pregnant, gestation_weeks, breastfeeding, kidney, liver, conditions, dialysis, warfarin, inr_low/inr_high (ช่วงที่แพทย์กำหนด), inr_next_date, g6pd_*, พร้อมวันที่บันทึก · **lab_result** (เก็บทุกครั้ง ไม่ทับ): type (SCr, eGFR, CrCl 24 ชั่วโมง, INR), value, date, formula (เมื่อคำนวณเอง)
- **warfarin_event**: customer_id, type (ปรับขนาด/เริ่มยาอื่น/หยุดยาอื่น), date
- **customer_condition**: customer_id, topic_id (รหัสเดียวกับหัวข้อคำเตือนในฐานยา), answer (yes/no, ไม่มีแถว = ไม่ทราบ), recorded_at/by
- **customer_allergy**: ingredient_id หรือ drug_group, reaction, severity, certainty, source, raw_text, matched_by
- **consent**: เรื่อง, รุ่นข้อความ, ให้/ถอนเมื่อไร · **health_access_log** · **data_request**
- **member_tier**, **special_group**, **discount_category** · **point_ledger**: type (earn, redeem, reverse, restore, adjust), points, reason
- **referral_note**, **counselling_note**, **follow_up**, **adverse_event**, **quality_issue**

## ขาย
- **shift_cutoff**: shop_id, time, weekdays, active · โหมด เตือนล่วงหน้า และเวลาแจ้งเจ้าของอยู่ใน `shop_setting`
- **shift**: device_id, status (open, awaiting_count, closed), opened_at, cutoff_at, counted_at, auto_opened, prev_shift_id, opened_by, closed_by, opening_float, expected_cash, counted_cash?, counted_with_shift_id?, cash_removed, diff_reason · **cash_movement**: type, amount, ref
- **sale**: bill_no, channel (retail/wholesale), sale_type, customer_id, buyer_name, prescriber_name, is_prescription, prescriber_address, patient_age, patient_address, prescription_file_id, sold_at, keyed_at, shift_id?, device_id, staff_id, subtotal, promo/member/bill/point discount, vat_base, vat, rounding, total, status
- **sale_line**: product_id, printed_name, unit, factor, qty, qty_base, price_source, list_price, unit_price, discount, bundle_id · **sale_line_lot**: lot_id, qty_base, unit_cost
- **screening**: sale_id, for_whom, age, answers · **dispense_approval**: sale_id, pharmacist_id, approved_at, cart_hash, gates, drug_db_version
- **sale_buyer_id** (เฉพาะบิลทรามาดอล): sale_id, id_type (บัตรประชาชน/Passport), id_encrypted, id_hash, id_last4, age · **prescription_qty**: sale_id, product_id, tablets
- **sale_payment**: method, amount, tendered, change, reference, platform, confirmed_by/at · **sale_warning**: type, detail, override_reason, acknowledged_by
- **sale_return** + lines + **sale_return_line_lot** (lot_id, qty_base): refund method, reason, credit_note_no · **held_sale**, **reservation**: deposit, expires_at, ยอดที่กันไว้
- **quotation** + lines · **delivery_note** + lines: source, show_price, status, sale_id
- **receivable** + **receivable_payment**, **billing_note** · **promotion**: type, value, scope, category, min_total, start, end
- **document_sequence**: device_id, prefix, period, next_no (แยกต่อเครื่องเพื่อขายออฟไลน์)
- **sync_event**: event_id (สร้างที่เครื่อง, unique), device_id, device_seq, type, payload, created_at, received_at, status, conflict_note

## ฉลาก กฎหมาย การเงิน
- **label_template**: product_id, audience (adult/child), indication, route, dose, …, source_content_id?, source_version?, reviewed_by · **label_profile** · **label_phrase** + **label_phrase_translation**: lang, text, reviewed_by/at (ว่าง = ยังไม่มีคนตรวจ) · **label_print**: sale_line_id, เนื้อหาที่พิมพ์จริง รวมข้อความว่าคำแปลยังไม่ตรวจ, printed_by/at
- **receipt_template**: channel, layout_json
- **legal_rule** (มีวันเริ่ม/สิ้นสุด): substance_id, dosage_forms, single_ingredient_only, legal_class, ky_forms, effective_from, effective_to, source_url · ใช้กติกา ณ วันที่ขาย
- **ky_view** สร้างจากธุรกรรม ไม่พิมพ์ซ้ำ รวมรายการคืนเป็นบรรทัดหักพร้อมหมายเหตุ · **buyer_name_change**: old, new, reason
- **tt_event** สร้างจากเอกสาร ไม่คีย์ซ้ำ: type (ยอดยกมา ซื้อ รับคืน ขาย ทำลาย คืนผู้ขาย ไม่มีการขาย), ref, lot_id, package_code, qty, batch_id · **tt_batch**: group (ซื้อ/อื่น), status, file_sha256, created_by, uploaded_at, confirmed_at · **tt_round**: ช่วง 4 เดือน, receipt_no, approved_by
- **temp_point**, **temp_reading**: date, slot, temp, humidity, source, history · **pharmacist_duty**: staff_id, device_id, start_at, end_at · **substitute_pharmacist_form** · **staff_document** · **period_lock**
- **expense**, **recurring_expense**, **balance_entry**: type, category, name, amount, as_of
- **time_clock**, **roster** · **alert_rule**, **alert_event**
- **audit_log**: actor, device, action, entity, before, after, reason

## ไฟล์แนบ
- **file_object**: organization_id, shop_id (ว่าง = ใช้ร่วม), kind (รูปสินค้า/ใบสั่งยา/ใบอนุญาต/ใบเสร็จ/โลโก้/คำตอบของหน่วยงาน), storage_key, sha256, mime, size, is_health_data, encrypted, deleted_at
- ตารางที่มีรูปหรือไฟล์อ้าง `file_object_id` ไม่เก็บตัวไฟล์ในฐานข้อมูล ([08](08-tech-stack.md) ข้อ 11)

## กติกาที่ต้องบังคับในฐานข้อมูลหรือเซิร์ฟเวอร์
0. ตรวจ `organization_id` และ `shop_id` ทุกคำขอ พนักงานเข้าถึงได้เฉพาะสาขาที่มีสิทธิ์ และเปิดสิทธิ์รายแถวของ PostgreSQL เป็นด่านที่สอง
1. ผลรวม `stock_movement` ต่อล็อตและสถานะ = `stock_balance.qty` และไม่ติดลบ
2. ขาย/รับ/คืนทำในธุรกรรมเดียว ล็อกแถวล็อตด้วย `SELECT … FOR UPDATE` เรียงตาม id เสมอเพื่อกันล็อกไขว้ และมี idempotency key กันบันทึกซ้ำ
3. เลขเอกสารไม่ซ้ำและไม่ใช้ใหม่ มีรหัสเครื่องในเลข เครื่องออกเลขของตัวเองได้ เซิร์ฟเวอร์ตรวจ unique (device, prefix, period, no)
4. `unit_cost` null ต้องไหลไปเป็น "ไม่ทราบต้นทุน" ห้ามแทนด้วย 0
5. เอกสารที่บันทึกแล้วแก้ด้วยเอกสารใหม่ + audit log
6. API ตัดช่องทุน/กำไร/คงเหลือออกตามสิทธิ์ ไม่ใช่แค่ซ่อนที่หน้าจอ
7. เลขบัตรผู้ซื้อทรามาดอลเข้ารหัส API ส่งแค่ 4 ตัวท้าย เลขเต็มออกได้ทางเดียวคือไฟล์ที่เภสัชกรสร้าง และไม่ลง audit_log
8. เซิร์ฟเวอร์อ่าน `shop_option` เองทุกครั้งที่ตรวจบิล ไม่เชื่อค่าจากเครื่อง และตรวจสิทธิ์ผู้เปิดตามเรื่อง

## ย้ายข้อมูลและฐานยา
- **legacy_sale**: ประวัติขายจากโปรแกรมเดิม อ่านอย่างเดียว · ไม่นำ PIN หรือรหัสผ่านเดิมเข้า
- **content_acceptance**: organization_id, content_type (ฉลาก/คำเตือน/ยาตีกัน/ประเภทยา), content_id, base_version, **base_content** (ฉบับโครงการที่เภสัชกรเห็น เก็บทั้งฉบับ), decision (ยอมรับ/แก้แล้วยอมรับ/ไม่ใช้), edited_content, reason, pharmacist_id, license_no, shop_id ที่ตรวจ, accepted_at, revoked_at
- ฐานยาอยู่ใน schema แยก (`drug_ref`) งานขายอ่านได้อย่างเดียว มีสองส่วนและรุ่นแยกกัน คือเนื้อหาของโครงการซึ่งอ้างด้วยเลขตัวยา ([ADR 0025](../adr/0025-ingredient-is-the-link.md)) กับรายการ TMT ที่ร้านนำเข้าเอง ผลจับคู่สร้างในเซิร์ฟเวอร์ของร้าน ([ADR 0019](../adr/0019-shop-imports-tmt.md)) สินค้าอ้างด้วย `tmt_tpu_id` การอัปเดตจึงไม่ทับราคา หมวด บาร์โค้ด หรือฉลากของร้าน
- หนึ่งข้อที่ยอมรับ = ข้อความฉลากหนึ่งชุด หรือกติกาหนึ่งข้อพร้อมคู่ยาและตัวยาในนั้น · การเตือนใช้เนื้อหาใน `content_acceptance` ไม่ใช่ฉบับล่าสุดในฐานยา
- `drug_ref` เก็บเนื้อหารุ่นปัจจุบันกับรุ่นก่อนหน้า นำเข้าด้วยแพ็กเกจ ไม่ใช่ migration ([ADR 0024](../adr/0024-drug-content-packs.md))
- ค่าที่ร้านยืนยัน (ประเภทยา บาร์โค้ด ฉลาก) ชนะค่าจากฐานยา · ยาที่เลิกใช้ไม่ถูกลบ แต่ขึ้นรายการให้ตรวจพร้อมรหัสแทน
