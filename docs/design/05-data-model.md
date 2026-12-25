# 05 · โมเดลข้อมูล

ข้อเสนอเบื้องต้น ยังไม่ใช่ schema จริง
หนึ่งส่วนงานต่อหนึ่ง schema ชื่อเดียวกับส่วน เช่น `stock.lot` ([ADR 0027](../adr/0027-entry-point-owns-the-transaction.md)) เจ้าของแต่ละตารางอยู่ใน [10](10-project-structure.md) ข้อ 3
ทุกตารางมี `id`, `created_at/by`, `updated_at/by` · เงินเป็นจำนวนเต็มหน่วยสตางค์ ทุนต่อหน่วยที่หารไม่ลงตัวเก็บ `numeric` ไม่ใช้เลขทศนิยมลอยตัว · เวลาเก็บ `timestamptz` แสดง พ.ศ. เขตเวลาไทย

หนึ่งฐานมีหนึ่งเครือ → หนึ่งหรือหลายนิติบุคคล → หนึ่งหรือหลายสาขา ([ADR 0028](../adr/0028-legal-entity-between-group-and-branch.md)) ร้านเดียวมีอย่างละหนึ่งแถว และหน้าจอไม่แสดงสองชั้นบน

**ใช้ร่วมทั้งเครือ** (มี `organization_id`): สินค้า หน่วย บาร์โค้ด ตัวยา ผู้ขาย ผู้ใช้ · คีย์คือ `id`
**แยกต่อนิติบุคคล** (มี `legal_entity_id`): ลูกค้า สุขภาพและแพ้ยา ความยินยอม สมาชิกและแต้ม การยอมรับเนื้อหายา ฉลาก เอกสารพนักงาน การจ้างและค่าแรง · คีย์คือ `id` · นิติบุคคลอื่นเห็นแฟ้มลูกค้าได้เมื่อลูกค้ายินยอมเท่านั้น เรื่องอื่นไม่เห็น
**แยกต่อสาขา** (มี `shop_id`): ราคา ต้นทุน ล็อต สต็อก บิล รับเข้า รอบขาย เครื่อง ใบอนุญาต บัญชี ขย. อุณหภูมิ การเงิน · คีย์คือ `(shop_id, id)`

ข้อมูลที่คนแก้ผ่านฟอร์ม เช่น สินค้าและลูกค้า มีช่อง `version` กันการบันทึกทับกัน

## ร้านและผู้ใช้
- **organization** (เครือ มีแถวเดียวต่อฐาน): name
- **legal_entity** (ผู้รับอนุญาตและผู้เสียภาษี): organization_id, kind (บุคคลธรรมดา/นิติบุคคล), name, tax_id (ไม่ซ้ำ ว่าง = ยังไม่กรอก), vat_registered, vat_rate
- **shop** (หนึ่งแถว = หนึ่งสาขา): legal_entity_id, code, name, address_short, tax_address, province (ใช้หาค่าจ้างขั้นต่ำ), license_no, tax_branch, phone, pharmacist_name, logo, currency, closed_at (ว่าง = ยังเปิด) · เปลี่ยน `legal_entity_id` ไม่ได้ สาขาที่เปลี่ยนเจ้าของเปิดเป็นสาขาใหม่ บิลเก่าจึงยังเป็นของเจ้าของเดิม
- **shop_option** (เรื่องที่ยังไม่ยืนยัน): shop_id, key, enabled, enabled_by, enabled_at, reason, answer (ทำได้/มีเงื่อนไข/ทำไม่ได้), answered_by, answer_ref, answer_date, condition, file_object_id · ไม่มีแถว = ปิด · เปลี่ยนทุกครั้งลง `audit_log`
- **shop_setting**: key, value (ธีมสีของร้านเก็บที่ key `theme`) · **device**: code, name, layout, color_mode (light/dark/auto), shortcuts, printer/label/receipt/drawer settings, revoked_at, revoked_by
- **staff** (ของเครือ ใช้ร่วมทุกสาขา · ปิดด้วย `active` ไม่ลบ): organization_id, name, license_no (ว่าง = ไม่ทราบ ไม่ซ้ำกันในเครือ), active, sales_scope (all/own), version · **staff_name_change** (เพิ่มอย่างเดียว ค่าเดิมของชื่อกับเลขใบประกอบ เพราะร่องรอยไม่เก็บสองช่องนี้ ตามกติกา 15): staff_id, name, license_no, created_by/at · **staff_pin** (เพิ่มอย่างเดียว): staff_id, hash, hint_salt, hint (8 บิต ชุดเดียวต่อหนึ่ง PIN ใช้เหมือนกันทุกเครื่อง), valid_from · **pin_attempt** (เพิ่มอย่างเดียว ไม่เก็บ PIN · PIN ผิดต้องบันทึกให้สำเร็จก่อนตอบว่าผิด ไม่อย่างนั้นหายไปกับธุรกรรม และต้องมีการทดสอบ): staff_id, device_id, source, result, at · **staff_unlock**: staff_id, device_id, device_seq, unlocked_at, locked_at, online, result · **staff_permission** (สิทธิ์ที่เพิ่มหรือลดจากบทบาทของคนหนึ่งในสาขาหนึ่ง): shop_id, staff_id, permission, allowed
- **staff_shop** (บทบาทอยู่ที่นี่ที่เดียว หนึ่งแถวต่อหนึ่งบทบาท คนหนึ่งอยู่ได้หลายสาขาและถือได้หลายบทบาทในสาขาเดียว): shop_id, staff_id, role (เจ้าของ/เภสัชกร/ผู้ช่วย/บัญชี), valid_until (วันสุดท้ายที่ใช้ได้ ตามเวลาไทย · ว่าง = ไม่มีกำหนด ตั้งให้เองเมื่อบันทึกวันออกจากงาน)
- ฐานข้อมูลบังคับเองสองเรื่อง: บทบาทเภสัชกรและสิทธิ์กลุ่มเภสัชกรอยู่ได้เฉพาะกับคนที่มีเลขใบประกอบ (foreign key ไปที่ `staff`) และทุกสาขาเหลือเจ้าของที่ใช้งานอยู่และไม่มีวันหมดเขตอย่างน้อย 1 คน

## สินค้า
- **legal_category**: name, legal_class, goes_to_ky9/10/11 · **shop_category**: name, parent_id
- **product**: code, trade_name, generic_name, print_name, aliases, legal_category_id, shop_category_id, base_unit, dosage_form, manufacturer, pack_size, registration_no, tmt_tpu_id (→ ฐานยา, ว่างได้ ซ้ำได้), tax_type, default_sale_qty, sale_note, default_usage, ky11_flag, tramadol_type (สูตรเดี่ยวเม็ด/สูตรผสมเม็ด/อื่น, ว่าง = ไม่ใช่), tablets_per_base (null = ไม่ทราบ), ml_per_base และ bottles_per_base (ยาน้ำ, null = ไม่ทราบ), narrow_therapeutic, infant_formula, print_name, no_label, needs_detail, no_active_ingredient, merged_into_id (สินค้าซ้ำที่รวมแล้ว)
- **shop_product** (ต่อสาขา): shop_id, product_id, last_cost, reorder_point, max_qty, fixture_id?, shelf_no?, shelf_order?, default_supplier_id, suspended · ไม่มีแถว = สาขานี้ไม่เปิดขาย
- **product_unit**: name, factor_to_base, is_default_purchase, fda_package_code (ใช้ใน Track and Trace) · **shop_unit_price** (ต่อสาขา): shop_id, product_unit_id, retail_price, member_price
- **product_price_tier** (ต่อสาขา): shop_id, product_unit_id, tier (1–5), price · **product_qty_price** (ต่อสาขา): shop_id, product_id, min_qty_base, unit_price, total_price
- **product_barcode**: product_id, product_unit_id, barcode (ไม่ซ้ำในเครือ), confirmed_by/at · **product_image**
- **ingredient_property** (เนื้อหายา ใช้ได้เมื่อร้านยอมรับ): ingredient_id, narrow_therapeutic, renally_excreted, nephrotoxic, is_doac (null = ไม่ทราบ), source
- **active_ingredient**: code (ถาวร ไม่ใช้ซ้ำ `ING-…` ของโครงการ ของร้านใช้ชุดแยก), name_en, name_th, merged_into_id · **ingredient_alias**: ingredient_id, name, source · **tmt_substance_match** (คู่ที่ร้านจำไว้ ไม่แจก): tmt_substance_id, ingredient_id, matched_by (ชื่อตรง/เภสัชกร), confirmed_by/at · **product_ingredient**: product_id, ingredient_id, strength, strength_unit, source, confirmed_by
- **commission_rate** (ต่อสาขา แทนช่องค่าหยิบในสินค้า): shop_id, product_id, staff_id? (ว่าง = ทุกคน), kind (บาทต่อหน่วยฐาน/ร้อยละ), value, effective_from, effective_to · เจ้าของตั้งเท่านั้น เริ่มใช้ย้อนหลังไม่ได้ ช่วงวันไม่ทับกันต่อสินค้าต่อคน · สินค้าที่เป็นยาหรือยังไม่ระบุประเภทสร้างไม่ได้
- **bundle**: code, barcode, name, price_mode, fixed_price · **bundle_item**: product, unit, qty

- **shop_room** (ต่อสาขา): width_cm, depth_cm, height_cm · **shop_fixture**: shop_id, code (ไม่ซ้ำในสาขา), name, kind, shelf_count, แล้วขนาดกับตำแหน่งที่ว่างได้จนกว่าจะวาดผัง: x_cm, y_cm, width_cm, depth_cm, height_cm, base_cm, rotation

## สต็อก
- **lot** (หนึ่งแถวต่อการรับหนึ่งบรรทัด เลขล็อตเดียวกันรับสองครั้งเป็นสองแถว เพราะ ขย.10/11 แยกแผ่นตามการรับ): product_id, lot_no, mfg_date, exp_date, unit_cost (null = ไม่ทราบ), supplier_id, receipt_line_id, note
- **stock_balance**: lot_id, status (ขายได้/กัก/รอทำลาย), qty (≥ 0)
- **stock_movement** (เพิ่มอย่างเดียว ห้ามแก้): lot_id, status, qty_delta, type (receive, sale, return, void, adjust, count, quarantine_in/out, destroy, supplier_return, transfer_in/out), ref, reason
- **recall_case**: lot, เหตุผล, ผู้ซื้อที่ติดต่อแล้ว
- **backorder** (ค้างรับเข้า): sale_line_id, qty_open, reason, resolved_lot_id
- **stock_count** + **stock_count_line**: scope, mode, lot_id?, system_qty, counted_qty (null = ไม่นับ), counted_by
- **disposal** (DS-…) + lines: method, witness · **transfer** (ใบโอนในนิติบุคคลเดียวกัน พิมพ์ว่า "ไม่ใช่ใบกำกับภาษี"): legal_entity_id, from_shop_id, to_shop_id, status, sent_at, received_at, sent_by ≠ received_by, override_reason · **transfer_line**: lot_id, qty_sent, qty_received, unit_cost, close_reason (ของหายหรือเสียหาย) · ส่งแล้วแต่ยังไม่รับและยังไม่ปิด = "ระหว่างทาง" · ข้ามนิติบุคคลใช้บิลขายส่งคู่กับใบรับเข้า ไม่ใช่ตารางนี้

## ซื้อ
- **supplier**: name, tax_id, phone, contact, address, credit_days, fda_partner_type, fda_partner_code · **supplier_license**: เลขที่, วันหมดอายุ, ไฟล์
- **purchase_request**, **purchase_order** + lines: status, reason, needed_by, approved_by, pharmacist_signed_by/at (ทรามาดอล และยาในประกาศ 15 ก.ค. 2558 ทุกตัว), fda_approval_ref (ซื้อเกินเพดาน)
- **goods_receipt**: supplier_id, bill_no, received_date, tax_mode, vat_rate, bill_discount, due_date, status, void_reason, pharmacist_signed_by/at และ fda_approval_ref (ระยะ 1 บันทึกที่นี่ เพราะใบสั่งซื้ออยู่ระยะ 2)
- **goods_receipt_line**: product, unit, qty, free_qty, line_total, line_discount, unit_cost_net, new_retail_price, lot_no, mfg, exp, anomaly_confirmed_by
- **supplier_payment**, **supplier_payment_drawer**: shift_id, amount · **supplier_return** + lines: type (refund/exchange), destination, cause

## ลูกค้า
- **customer**: legal_entity_id (ผู้เก็บข้อมูล), name, phone (ถ้าห้ามซ้ำ ห้ามเฉพาะในนิติบุคคลเดียวกัน), sex, birth_date, id_last4, id_hash, address, tax_id, tax_branch, tax_address, is_wholesale, buyer_license_no, buyer_license_expiry, price_tier, credit_days, credit_limit, member_tier_id, tier_locked, special_group_id, note, legacy_last_sale_on (วันที่ซื้อล่าสุดในโปรแกรมเดิม API ไม่ส่งออก), legacy_imported_on (นำเข้าครั้งแรก), health_expired_at (ลบข้อมูลสุขภาพเพราะครบระยะเวลาเก็บ)
- **customer_access** (นิติบุคคลใดใช้แฟ้มนี้ได้ สร้างแถวของผู้เก็บพร้อมลูกค้า): legal_entity_id, customer_id, owner_entity_id (ผู้เก็บแฟ้ม เป็นผู้ให้และถอนสิทธิ์รายเดียว), consent_id (ว่างได้เฉพาะแถวของผู้เก็บ), granted_at, revoked_at · คีย์คือ `(legal_entity_id, customer_id)` · ถอนแล้วใส่ revoked_at ไม่ลบแถว เพราะบิลเก่าอ้างอยู่
- ตารางข้างล่างที่มี `customer_id` ใช้สิทธิ์รายแถวตามแฟ้ม: อ่านได้เมื่ออ่านแฟ้มได้ เขียนได้เฉพาะผู้เก็บแฟ้ม
- **customer_health** (แยกตาราง คุมสิทธิ์): weight, height, pregnant, gestation_weeks, breastfeeding, kidney, liver, conditions, dialysis, egfr_unreliable_reasons (สภาพที่สูตรไตใช้ไม่ได้, null = ยังไม่ได้ถาม, ว่าง = ถามแล้วไม่มี), warfarin, inr_low/inr_high (ช่วงที่แพทย์กำหนด), inr_interval_days (รอบตรวจที่แพทย์กำหนด), inr_next_date, g6pd_*, พร้อมวันที่บันทึก · **lab_result** (เก็บทุกครั้ง ไม่ทับ): type (SCr, eGFR, CrCl 24 ชั่วโมง, INR), value, date, formula (เมื่อคำนวณเอง)
- **warfarin_event**: customer_id, type (ปรับขนาด/เริ่มยาอื่น/หยุดยาอื่น/กินยาไม่ตรง/เจ็บป่วย/แอลกอฮอล์/สมุนไพรหรืออาหารเสริม/เลือดออก/ศีรษะกระแทก/เปลี่ยนอาหาร/น้ำหนักเปลี่ยน/สูบบุหรี่/ค่าไม่คงที่), date, resolved_at และ resolved_by (เฉพาะเลือดออก ศีรษะกระแทก และค่าไม่คงที่: ว่าง = ยังนับอยู่ · ชนิดอื่นนับเมื่อ date ตรงกับหรือหลังวันตรวจ INR ล่าสุด)
- **customer_condition**: customer_id, topic_id (รหัสเดียวกับหัวข้อคำเตือนในฐานยา), answer (yes/no, ไม่มีแถว = ไม่ทราบ), recorded_at/by
- **customer_allergy**: ingredient_id หรือ drug_group, reaction, severity, certainty, source (รวมค่า "ย้ายมา"), raw_text, matched_by, import_batch_id (เฉพาะที่ย้ายมา)
- **consent**: customer_id, เรื่อง, ให้แก่นิติบุคคลใด (เมื่อเป็นการแชร์แฟ้ม), รุ่นข้อความ, วิธีให้, ผู้ให้และเกี่ยวข้องอย่างไร (เมื่อไม่ใช่ลูกค้าเอง), ผู้บันทึก, ให้เมื่อไร, ถอนหรือไม่ยินยอมเมื่อไรและใครรับ (มีผลทันที), เภสัชกรรับทราบเมื่อไรและโดยใคร, สิ้นสุดเพราะครบระยะเวลาเก็บเมื่อไร (เก็บต่อหลังลบข้อมูลสุขภาพ แต่ไม่เก็บว่าแพ้อะไร) · **health_record_policy** (เพิ่มอย่างเดียว ไม่มีแถว = บันทึกข้อมูลสุขภาพลงแฟ้มไม่ได้): legal_entity_id, retention_months, notice_version, set_by, confirmed_by (เภสัชกรผู้ยืนยันเมื่อลดระยะเวลา), effective_from · **health_access_log** · **data_request**
- **member_tier**, **special_group**, **discount_category** · **point_ledger**: type (earn, redeem, reverse, restore, adjust), points, reason
- **referral_note**, **counselling_note**, **follow_up**, **adverse_event**, **quality_issue**

## ขาย
- **shift_cutoff**: shop_id, time, weekdays, active · โหมด เตือนล่วงหน้า และเวลาแจ้งเจ้าของอยู่ใน `shop_setting`
- **shift**: device_id, status (open, awaiting_count, closed), opened_at, cutoff_at, counted_at, auto_opened, prev_shift_id, opened_by, closed_by, opening_float, expected_cash, counted_cash?, counted_with_shift_id?, cash_removed, diff_reason · **cash_movement**: type, amount, ref
- **sale**: legal_entity_id, bill_no, channel (retail/wholesale), sale_type, customer_id, buyer_name, prescriber_name, prescriber_profession (แพทย์/ทันตแพทย์/สัตวแพทย์ชั้นหนึ่ง, ว่าง = ไม่ทราบ), is_prescription, prescriber_address, patient_age, patient_address, prescription_file_id, sold_at, keyed_at, shift_id?, device_id, staff_id, staff_unlock_id, subtotal, promo/member/bill/point discount, vat_base, vat, rounding, total, status
- **sale_line**: product_id, printed_name, unit, factor, qty, qty_base, price_source, list_price, unit_price, discount, bundle_id · **sale_line_lot**: lot_id, qty_base, unit_cost
- **screening**: sale_id, for_whom, age, asked (เรื่องที่ถาม และได้คำตอบหรือไม่ทราบ), answers (ไม่มีความยินยอม เก็บเฉพาะที่กฎหมายหรือการอนุมัติต้องใช้ `sale_warning.detail` ใช้กติกาเดียวกัน เครื่องขายตัดข้ออื่นออกก่อนทำค่าแฮช) · **dispense_approval**: sale_id, pharmacist_id, approved_at, approved_hash (ค่าแฮชของทุกช่องที่การอนุมัติครอบ), gates, method (PIN/ตั๋ว), result, drug_db_version · **approval_ticket**: event_id, device_id, pharmacist_id, token_hash, viewed_hash (บิลตอนขอดู ยกเว้นช่องของการอนุมัติ), approved_hash, expires_at, used_at, cancelled_at · **single_pin_consent**: shop_id, staff_id, accepted_at, revoked_at, revoked_by
- **sale_buyer_id** (เฉพาะบิลทรามาดอล): sale_id, id_type (บัตรประชาชน/Passport), id_encrypted, id_hash, id_last4, age · **prescription_qty**: sale_id, product_id, tablets
- **sale_payment**: method, amount, tendered, change, reference, platform, confirmed_by/at · **sale_warning**: type, detail, override_reason, acknowledged_by, prescriber_contact (ด่าน 24: แพทย์ที่ติดต่อ เวลา และคำตอบ)
- **sale_return** + lines + **sale_return_line_lot** (lot_id, qty_base): refund method, reason, credit_note_no · **held_sale**, **reservation**: deposit, expires_at, ยอดที่กันไว้
- **commission_entry** (เพิ่มอย่างเดียว): shop_id, sale_line_id หรือ sale_return_line_id, staff_id, base_amount, commission_rate_id, amount (คืนสินค้า = ติดลบ ของคนที่ขายเดิม อัตราเดิม), occurred_at · เซิร์ฟเวอร์คิดตอนบันทึกบิล ไม่เชื่อยอดจากเครื่อง
- **quotation** + lines · **delivery_note** + lines: source, show_price, status, sale_id
- **receivable** + **receivable_payment**, **billing_note** · **promotion**: type, value, scope, category, min_total, start, end
- **document_sequence**: device_id, prefix, period, next_no (แยกต่อเครื่องเพื่อขายออฟไลน์)
- **sync_event**: event_id (สร้างที่เครื่อง, unique), device_id, device_seq, type, payload, payload_hash, created_at, received_at, status (รวม "กักไว้" ของเครื่องที่ถูกเพิกถอน), conflict_note · PIN ที่เข้ารหัสถูกลบออกจาก payload เมื่อตรวจแล้ว ค่าแฮชคิดจากเนื้อหาเดิมจึงยังจับบิลที่ส่งซ้ำได้

## ฉลาก กฎหมาย การเงิน
- **label_template**: legal_entity_id, product_id, audience (adult/child), indication, route, dose, …, source_content_id?, source_version?, reviewed_by · **label_profile** · **label_phrase** + **label_phrase_translation**: lang, text, reviewed_by/at (ว่าง = ยังไม่มีคนตรวจ) · **label_print**: sale_line_id, เนื้อหาที่พิมพ์จริง รวมข้อความว่าคำแปลยังไม่ตรวจ, printed_by/at
- **receipt_template**: channel, layout_json
- **legal_rule** (มีวันเริ่ม/สิ้นสุด): substance_id, dosage_forms, single_ingredient_only, legal_class, ky_forms, limit_group, max_units, max_bottles, max_ml (เพดานต่อครั้งของด่าน 26), max_buy_month, effective_from, effective_to, source_url · ใช้กติกา ณ วันที่ขาย
- **ky_view** สร้างจากธุรกรรม ไม่พิมพ์ซ้ำ รวมรายการคืนเป็นบรรทัดหักพร้อมหมายเหตุ · **buyer_name_change**: old, new, reason
- **tt_event** สร้างจากเอกสาร ไม่คีย์ซ้ำ: type (ยอดยกมา ซื้อ รับคืน ขาย ทำลาย คืนผู้ขาย ไม่มีการขาย), ref, lot_id, package_code, qty, batch_id · **tt_batch**: group (ซื้อ/อื่น), status, file_sha256, created_by, uploaded_at, confirmed_at · **tt_round**: ช่วง 4 เดือน, receipt_no, approved_by
- **temp_point**, **temp_reading**: date, slot, temp, humidity, source, history · **pharmacist_duty**: staff_id, device_id, start_at, end_at · **pharmacist_post** (เพิ่มอย่างเดียว ใช้กับด่าน 3): shop_id, staff_id, type (ผู้มีหน้าที่ปฏิบัติการ/ผู้แทน), replaces_staff_id, starts_on, ends_on (ผู้แทนไม่เกิน 60 วันนับแต่วันเริ่ม), notified_at (ผู้แทนต้องมี และก่อนเริ่ม), notice_ref, recorded_by, replaces_id · แถวที่บันทึกหลังเวลาขายไม่ทำให้บิลนั้นผ่าน · **substitute_pharmacist_form** (ระยะ 2) · **staff_document**: staff_id, legal_entity_id (นายจ้าง) · **period_lock**
- **expense**, **recurring_expense**, **balance_entry**: type, category, name, amount, as_of · `expense` มี paid_at (ว่าง = ค้างจ่าย) และ payroll_run_id (มีแล้วแก้มือไม่ได้ และดูวันจ่ายจาก `payroll_payment`) · หมวดค่าแรงมี period_start, period_end · ใส่ผิดแก้ด้วยรายการกลับยอด: เพิ่มแถวที่มี reverses_id แล้วฐานข้อมูลใส่ reversed_by_id ให้แถวเดิมเอง (กติกา 14)
- **alert_rule**, **alert_event**
- **audit_log** (มีแล้ว · กติกา 15): organization_id, legal_entity_id?, shop_id? (ว่างทั้งสอง = เรื่องของทั้งเครือ ว่างเฉพาะ shop_id = เรื่องของนิติบุคคล), staff_id หรือ job (ชื่องานของระบบ), device_id (null = ไม่ทราบ), action, reason, change (เพิ่ม แก้ ลบ หรือเรื่องที่ไม่เปลี่ยนแถว), entity (ชื่อตารางพร้อม schema) และ entity_id (ว่างทั้งคู่ = ไม่เกี่ยวกับแถวใด), before และ after, other_columns (ชื่อช่องอื่นที่เปลี่ยน ไม่มีค่า), created_at (เวลาที่เซิร์ฟเวอร์เริ่มธุรกรรม **ไม่ใช่เวลาที่ทำบนเครื่องที่ออฟไลน์** เวลานั้นให้งานซิงก์ออกแบบ)
- **idempotency_key**: shop_id, key, operation, request_sha256, result_id, created_at · กันงานออนไลน์ที่สร้างเอกสารถูกบันทึกซ้ำ

## การจ้างและค่าแรง
ตาม [ADR 0029](../adr/0029-small-shop-payroll.md) · ยังไม่มีโค้ด · ทุกตารางในหัวข้อนี้ที่เป็นของ `payroll` มี `legal_entity_id` ยกเว้น `payroll_rule` และอ้างกันด้วยคีย์ที่มี `legal_entity_id` อยู่ด้วย · อ้างสาขาด้วย (legal_entity_id, shop_id) จึงลงเวลาหรือต้นทุนให้สาขาของบริษัทอื่นไม่ได้
- **time_clock** (เพิ่มอย่างเดียว): staff_id, shop_id, device_id, kind (เข้า/ออก/เริ่มพัก/จบพัก), at, event_id, received_at, offline, clock_offset (ต่างจากเซิร์ฟเวอร์เท่าไรตอนติดต่อล่าสุด, null = ไม่ทราบ), pin_result (ผลตรวจที่เซิร์ฟเวอร์) · **roster**: staff_id, shop_id, date, start_at, end_at
- **payroll_setting**: start_date (วันเริ่มใช้ค่าแรง), cutoff_day (วันตัดรอบ)
- **employment**: staff_id, legal_entity_id (นายจ้าง), home_shop_id, start_date, end_date, end_reason, tax_category (40(1)/40(2)), sso_applies, id_encrypted, id_last4 · คนเดียวมีได้หลายแถวเมื่อทำหลายนิติบุคคล
- **pay_rate** (เพิ่มอย่างเดียว): employment_id, basis (เดือน/วัน/ชั่วโมง), amount, hours_per_day, effective_from
- **holiday**: legal_entity_id, date, name · **leave_entry** (เพิ่มอย่างเดียว): employment_id, type, start_at, end_at, minutes, paid, reason (บัญชีไม่เห็น), file_object_id, status, decided_by/at, replaces_id
- **work_day** (เวลาที่ยืนยันแล้ว เพิ่มอย่างเดียว): employment_id, shop_id, date, day_kind (วันทำงาน/วันหยุดประจำสัปดาห์/วันหยุดตามประเพณี), regular_minutes, ot_minutes, reason, confirmed_by/at, replaces_id
- **pay_item_type**: legal_entity_id, name, direction (เพิ่ม/หัก), counts_for_sso, counts_for_ot, legal_ground (ข้อของมาตรา 76 เมื่อเป็นรายการหัก), consent_required, effective_from · **pay_item** (เพิ่มอย่างเดียว): employment_id, pay_item_type_id, period, amount, reason, file_object_id (หนังสือยินยอม), adjusts_payslip_line_id, created_by/at, replaces_id
- **payroll_rule** (อัตรากลาง มากับรุ่นโปรแกรม แก้ในร้านไม่ได้): key (อัตราและฐานประกันสังคม ตัวคูณ OT ขั้นภาษี ลดหย่อนพื้นฐาน), value, effective_from, effective_to, source_url · **minimum_wage** (ร้านใส่เอง เพิ่มอย่างเดียว): province, amount_per_day, effective_from, created_by/at
- **payroll_run**: legal_entity_id, kind (รายเดือน/ออกจากงาน/ปรับหลังออก), period_start, period_end, pay_date, status (ร่าง/ปิดแล้ว), closed_by/at
- **payslip**: payroll_run_id, employment_id, kind, period_start, period_end (สำเนาจากงวด), gross, sso_employee, sso_employer, tax_draft, tax_withheld, tax_reason, tax_edited_by/at, net · **payslip_line**: pay_item_id?, label, qty, rate, amount, counts_for_sso, counts_for_ot, source · **payslip_shop_cost**: payslip_id, shop_id, minutes, amount
- **payroll_settlement** (เพิ่มอย่างเดียว บอกว่ารายการใดใช้ในสลิปใด): payslip_id, (shop_id, commission_entry_id) หรือ payroll_payment_id (เงินเบิกล่วงหน้า) อย่างใดอย่างหนึ่ง, amount · **payroll_exception**: payslip_id, gate, reason, created_by/at
- **payroll_payment** (เพิ่มอย่างเดียว): kind (พนักงาน/เบิกล่วงหน้า/ประกันสังคม/ภาษี), payroll_run_id? (ว่าง = เบิกล่วงหน้า), employment_id?, amount, paid_at, method, ref, file_object_id, reason, created_by/at, replaces_id · ผูกกับสลิปใน `payroll_settlement` ได้เฉพาะแถวล่าสุด ผูกแล้วแทนไม่ได้

## ไฟล์แนบ
- **file_object**: organization_id, legal_entity_id (ต้องมีเมื่อเป็นไฟล์ของลูกค้าหรือพนักงาน), shop_id (ว่าง = ไม่ผูกกับสาขา), kind (รูปสินค้า/ใบสั่งยา/ใบอนุญาต/ใบเสร็จ/โลโก้/คำตอบของหน่วยงาน/เอกสารการจ้าง/ใบรับรองแพทย์ของพนักงาน), storage_key, sha256, mime, size, is_health_data (ใบรับรองแพทย์ = จริงเสมอ), encrypted, deleted_at · ว่างทั้ง legal_entity_id และ shop_id = ของทั้งเครือ โปรแกรมไม่มีสิทธิ์กับตารางนี้ตรง ๆ ([12](12-api-design.md) ข้อ 9)
- ตารางที่มีรูปหรือไฟล์อ้าง `file_object_id` ไม่เก็บตัวไฟล์ในฐานข้อมูล ([08](08-tech-stack.md) ข้อ 11) · กุญแจของไฟล์ที่เข้ารหัสอยู่ในฐานข้อมูล ([ADR 0017](../adr/0017-file-storage.md))

## กติกาที่ต้องบังคับในฐานข้อมูลหรือเซิร์ฟเวอร์
0. ตรวจ `organization_id`, `legal_entity_id` และ `shop_id` ทุกคำขอ พนักงานเข้าถึงได้เฉพาะสาขาที่มีสิทธิ์ และเปิดสิทธิ์รายแถวของ PostgreSQL เป็นด่านที่สอง โปรแกรมต้องใช้บัญชีที่ไม่ใช่เจ้าของตาราง เพราะ PostgreSQL ข้ามสิทธิ์รายแถวให้เจ้าของ · foreign key ระหว่างตารางของสาขามี `shop_id` ด้วย เพราะ foreign key ไม่ผ่านสิทธิ์รายแถว · เอกสารที่อ้างลูกค้ามี `legal_entity_id` และอ้าง `customer_access` ไม่ใช่ `customer` ตรง ๆ ฐานข้อมูลจึงปฏิเสธบิลที่อ้างลูกค้าของนิติบุคคลอื่น
1. ผลรวม `stock_movement` ต่อล็อตและสถานะ = `stock_balance.qty` และไม่ติดลบ
2. ขาย/รับ/คืนทำในธุรกรรมเดียว ล็อกต่อสินค้าต่อร้านก่อน (เรียงตามเลขสินค้า) เพราะตอนของหมดไม่มีแถวล็อตให้ล็อก แล้วล็อกแถวล็อตด้วย `SELECT … FOR UPDATE` เรียงตาม id เสมอเพื่อกันล็อกไขว้ และมี idempotency key กันบันทึกซ้ำ
3. เลขเอกสารไม่ซ้ำและไม่ใช้ใหม่ มีรหัสเครื่องในเลข เครื่องออกเลขของตัวเองได้ เซิร์ฟเวอร์ตรวจ unique (shop, device, prefix, period, no) และขึ้นงานค้างเมื่อ `device_seq` หรือเลขบิลของเครื่องขาดช่วง
4. `unit_cost` null ต้องไหลไปเป็น "ไม่ทราบต้นทุน" ห้ามแทนด้วย 0
5. เอกสารที่บันทึกแล้วแก้ด้วยเอกสารใหม่ + audit log ([ADR 0018](../adr/0018-append-only-records.md)) · เปลี่ยนในแถวเดิมได้เฉพาะช่องต่อไปนี้ และเก็บค่าเดิมทุกครั้ง ที่เก็บอยู่ในกติกา 15
   - `status` ของเอกสาร ตามขั้นตอนของเอกสารนั้น และ `void_reason` ของใบรับ
   - ช่องที่ว่างไว้รอขั้นถัดไป เช่น จำนวนที่รับในใบโอน ผลนับเงินของรอบขาย และผู้ยืนยันการชำระ เติมเมื่อถึงขั้นนั้น
   - ชื่อผู้ซื้อในบิล (BIL-05) ค่าเดิมอยู่ใน `buyer_name_change`
   - เลขล็อต วันผลิต และวันหมดอายุ ใน `lot` และ `goods_receipt_line` (STK-11)
   - ทุนใน `lot` และ `sale_line_lot` เมื่อแก้ใบรับ (BUY-05)
   - `paid_at` และ `reversed_by_id` ของค่าใช้จ่าย (กติกา 14)
   - `locked_at` และ `result` ของ `staff_unlock` กับ `result` ของ `dispense_approval` เติมเมื่อล็อกจอหรือตรวจแล้ว · `approved_hash`, `used_at` และ `cancelled_at` ของ `approval_ticket` · `revoked_at` และ `revoked_by` ของ `single_pin_consent`
   - PIN ที่เข้ารหัสใน `sync_event.payload` ลบเมื่อตรวจแล้ว ข้อนี้ข้อเดียวที่**ไม่เก็บค่าเดิม**
   - ค่าใน `temp_reading` (LAW-04) ค่าเดิมอยู่ใน `history`
6. API ตัดช่องทุน/กำไร/คงเหลือออกตามสิทธิ์ ไม่ใช่แค่ซ่อนที่หน้าจอ
7. เลขบัตรผู้ซื้อทรามาดอลเข้ารหัส API ส่งแค่ 4 ตัวท้าย เลขเต็มออกได้ทางเดียวคือไฟล์ที่เภสัชกรสร้าง และไม่ลง audit_log · เลขบัตรพนักงานใช้กติกาเดียวกัน เลขเต็มออกได้เฉพาะไฟล์นำส่งประกันสังคมและภาษีที่เจ้าของหรือบัญชีสร้าง และบันทึกว่าใครสร้าง
8. เซิร์ฟเวอร์อ่าน `shop_option` เองทุกครั้งที่ตรวจบิล ไม่เชื่อค่าจากเครื่อง และตรวจสิทธิ์ผู้เปิดตามเรื่อง · เขียน `customer_allergy`, `customer_health`, `customer_condition`, `lab_result` และ `warfarin_event` ได้เมื่อมี `consent` เรื่องสุขภาพที่ยังไม่ถอนและยังไม่สิ้นสุด และมี `health_record_policy` เซิร์ฟเวอร์ตรวจเอง ([04](04-legal.md) ข้อ 5) · ตารางหรือช่องอื่นที่เก็บข้อมูลสุขภาพผูกกับลูกค้า เช่น `counselling_note` และ `customer.note` ใช้กติกาเดียวกัน เว้นที่กฎหมายบังคับ · การลบทำได้แม้ถอนความยินยอมแล้ว · ถอนแล้วข้อมูลสุขภาพของลูกค้าคนนั้นอ่านไม่ได้ทันที เว้นผลที่ตรวจพบแล้วในบิลที่เปิดอยู่ และลบเมื่อเภสัชกรรับทราบหรือครบ 7 วัน · API ส่งชื่อลูกค้าหรือ `buyer_name` คู่กับสินค้าของบิลขายปลีก (`sale.channel`) ได้เมื่อมีความยินยอมแบบเดียวกัน และเฉพาะบิลตั้งแต่วันที่ยินยอม · เว้นด่าน 22 และงานที่ [04](04-legal.md) ข้อ 5 ยอมให้ ซึ่งตรวจสิทธิ์ของงานนั้นและลง `health_access_log` · รวมแฟ้มที่มี `health_expired_at` กับแฟ้มที่ไม่มี แฟ้มที่ได้ไม่มีค่านี้ แต่ความยินยอมที่สิ้นสุดแล้วยังถือว่าสิ้นสุด ไม่นำมาใช้ · ข้อยกเว้นเดียวคือ `customer_allergy` ที่มาจากการนำเข้าของ OFF-06 ซึ่งต้องมี `health_record_policy` แต่ยังไม่ต้องมี `consent` เฉพาะลูกค้าที่ไม่เคยตอบหรือถอนและไม่มี `health_expired_at` ใช้ได้จนลูกค้าตอบหรือครบระยะเวลาเก็บ เพิ่มหรือแก้แพ้ยาของลูกค้าคนนั้นต้องได้ความยินยอมก่อน แต่จับคู่ข้อความที่ย้ายมากับตัวยาทำได้
9. ข้อความผิดพลาดและผลค้นหาต้องไม่บอกว่านิติบุคคลอื่นมีแฟ้มของลูกค้าคนนี้ · งานออนไลน์ที่สร้างเอกสารใหม่ เช่น ใบเสนอราคา ปฏิเสธถ้า `customer_access` ถูกถอนแล้ว ซึ่งต้องตรวจเองเพราะ foreign key ไม่ดูช่อง revoked_at · บิลจากคิวของเครื่องขายคือขายไปแล้ว บันทึกเสมอ
10. ใบโอนใช้ได้เฉพาะสองสาขาของนิติบุคคลเดียวกัน และไม่ออกใบกำกับภาษีจากใบโอนทุกกรณี · โอนสินค้าที่มี `tramadol_type` ไม่ได้
11. ทุกตารางของ `payroll` ยกเว้น `payroll_rule` เปิดสิทธิ์รายแถวตามนิติบุคคลที่เป็นนายจ้าง และเซิร์ฟเวอร์ตรวจว่าเป็นเจ้าของ บัญชี หรือเจ้าของสลิป · คนที่ไม่ใช่เจ้าของลงเวลาและขอลาของตัวเองได้ แต่ยืนยัน อนุมัติ หรือสร้างแถวอื่นที่เปลี่ยนค่าแรงของตัวเองไม่ได้ · `audit_log` บอกว่าใครแก้แถวใด แต่ไม่ใส่จำนวนเงินค่าจ้างหรือเลขบัตร ยอดเดิมดูได้จากแถวที่ถูกแทน · เปิดใบรับรองแพทย์และเหตุผลการลาได้เฉพาะเจ้าของกับคนที่ลา และเปิดใบรับรองแพทย์ลง `audit_log` ทุกครั้ง
12. งวดที่ปิดแล้ว สลิป และแถวลูกของสลิป ฐานข้อมูลปฏิเสธการเพิ่ม แก้ ลบ และย้ายไปงวดอื่นด้วย trigger ที่ตรวจทั้งแถวเดิมและแถวใหม่ · การจ้างหนึ่งแถวไม่มีสองสลิปที่ช่วงวันทับกัน (exclusion constraint) ยกเว้นงวดปรับ · `work_day` มีแถวแรกได้แถวเดียวต่อการจ้างต่อสาขาต่อวัน และทุกตารางที่มี `replaces_id` แทนแถวเดิมได้ครั้งเดียว · ผลรวม `payslip_shop_cost` = gross + sso_employer = ผลรวม `expense` ของงวดนั้น · ค่าแรงของสาขาเดียวกันที่ช่วงวันทับกันมาจากยอดรวมหรือจากงวดได้อย่างเดียว (exclusion constraint เฉพาะแถวที่มีช่วงวันและยังไม่ถูกกลับรายการ)
13. `commission_entry` ของหนึ่งบรรทัดขายหรือคืนมีได้แถวเดียวต่อคน ส่งบิลซ้ำจึงไม่ได้ค่าคอมซ้ำ · `payroll_settlement` มีแต่ละค่าคอมและแต่ละเงินเบิกล่วงหน้าได้แถวเดียว จึงจ่ายหรือหักซ้ำไม่ได้
14. รายการกลับยอดค่าใช้จ่ายต้องอยู่สาขาเดียวกัน ยอดตรงข้ามกันพอดี ช่วงวันเดียวกัน และกลับได้ครั้งเดียว · กลับรายการของงวดค่าแรงหรือกลับรายการที่เป็นการกลับยอดอยู่แล้วไม่ได้ · ฐานข้อมูลตรวจด้วย trigger และ UNIQUE โปรแกรมเขียนช่อง reversed_by_id เองไม่ได้ · ค่าใช้จ่ายที่บันทึกแล้วแก้ได้ช่องเดียวคือ paid_at เพื่อบันทึกว่าจ่ายแล้ว
15. **ฐานข้อมูลเขียนร่องรอยเอง** จากแถวเดิมและแถวใหม่ด้วย trigger `platform.trace` คำสั่งบอกแค่ว่าทำอะไรและเหตุผล (ไม่เกิน 500 ตัวอักษร) ครั้งเดียวต่อธุรกรรม ไม่บอกแล้วบันทึกไม่ได้ · บัญชีของโปรแกรมอ่าน เพิ่ม แก้ หรือลบ `audit_log` ไม่ได้ · สร้างแล้ว ([scenario](../../test/scenarios/SYS-06.md)) ยกเว้นส่วนที่บอกว่ายังไม่ได้สร้าง
   - **ตารางที่ต้องมี trigger**: ทุกตาราง และตารางนั้นต้องมี `id` กับช่องสาขา นิติบุคคล หรือเครือ · ยกเว้นที่เขียนชื่อกับเหตุผลไว้ในรายการของการทดสอบ ได้แก่ การเพิ่มเอกสารที่ในแถวหรือในเอกสารแม่มีผู้ทำและเวลาอยู่แล้ว ตารางที่อีกตารางเก็บทุกการเปลี่ยนให้ และตารางของระบบที่ไม่ใช่ข้อมูลร้าน เช่น ของ River และ `idempotency_key`
   - **ค่าที่เก็บ**: ค่าก่อนและหลังมีเฉพาะช่องที่ migration ระบุและอยู่ในรายชื่อช่องที่ลงค่าได้ของการทดสอบ ช่องอื่นที่แก้มีแต่ชื่อช่อง และต้องอยู่ในรายชื่อช่องที่ตั้งใจไม่ลงค่าพร้อมเหตุผล · ห้ามลงค่าของกุญแจ PIN รหัสผ่าน เลขบัตร (รวม `tax_id` เพราะของบุคคลธรรมดาคือเลขบัตรประชาชน) ชื่อและที่อยู่ของคน และข้อมูลสุขภาพ
   - **ช่องของเอกสารที่กติกา 5 ให้แก้ในแถวเดิมเก็บค่าเดิมเสมอ**: ไม่ใช่ข้อมูลส่วนตัวให้ระบุใน trigger เป็นข้อมูลส่วนตัวให้ส่วนนั้นเก็บในตารางของตัวเอง เหมือน `buyer_name_change` และลบได้เฉพาะที่กฎหมายไม่ได้ให้เก็บ ([ADR 0018](../adr/0018-append-only-records.md))
   - **`customer`, `care` และ `payroll` ไม่ลงค่าใดในร่องรอย** ร่องรอยบอกแค่ว่าใครแก้ช่องใด เมื่อไร เพราะอะไร ค่าเดิมอยู่ในตารางของส่วนนั้นเองตามสิทธิ์ของส่วนนั้น (เจ้าของโครงการตัดสิน 25 ธ.ค. 2569 ใน [ADR 0018](../adr/0018-append-only-records.md)) จึงลบได้เมื่อลูกค้าขอลบ **เฉพาะที่กฎหมายไม่ได้ให้เก็บ** ([04](04-legal.md) ข้อ 5 · ค่าแรงดูข้อ 9 ซึ่งยังไม่ลบเองจนกว่าที่ปรึกษากฎหมายตอบ) · งานที่สร้างหน้าจออ่านร่องรอยต้องกำหนดว่าใครดูได้ ไม่กว้างกว่าที่ [12](12-api-design.md) ข้อ 9 กำหนด · เหตุผลเป็นข้อความที่คนพิมพ์ หน้าจอของสามส่วนนี้ให้เลือกเหตุผลแทนการพิมพ์
   - **ชื่อที่บอกเรื่องสุขภาพ** (**ข้อเสนอของ AI ที่คุมงาน เจ้าของยังไม่ได้ตัดสิน** ต้องได้คำตอบก่อนสร้างตารางสุขภาพ): ร่องรอยเก็บชื่อช่อง ชื่อตาราง และชื่อการกระทำ และลบภายหลังไม่ได้ ชื่อเองจึงบอกเรื่องสุขภาพของลูกค้าได้ แม้ไม่มีค่า เช่น ช่อง `pregnant` ตาราง `warfarin_event` หรือการกระทำ `allergy.added` · เสนอให้งานที่สร้างตารางสุขภาพออกแบบให้ทั้งสามชื่อที่ลงร่องรอยไม่บอกโรค ภาวะ หรือยาที่ใช้ ถ้าทำไม่ได้ให้ถามเจ้าของ
   - **แก้แถว**: เปลี่ยน `id` หรือย้ายแถวไปสาขา นิติบุคคล หรือเครืออื่นไม่ได้ · ลบสาขา นิติบุคคล หรือเครือไม่ได้ ใช้การปิดแทน · การบันทึกที่เปลี่ยนแค่ `updated_at`, `updated_by` และ `version` ไม่มีร่องรอย จึงห้ามใช้สามชื่อนี้เก็บเรื่องอื่น และห้ามระบุใน trigger · ชนิดคือ `timestamptz`, `bigint` และ `integer` หรือ `bigint` การทดสอบตรวจให้
   - **ร่องรอยของ `payroll` เป็นของนิติบุคคล** แม้แถวมี `shop_id` เพื่อไม่ให้คนของสาขาเห็นรายการค่าแรง · ยังไม่ได้สร้าง งานที่สร้างตารางแรกของ `payroll` ต้องแก้ทั้ง `platform.trace` (แถวที่เปลี่ยน) และ `platform.trace_event` (เรื่องที่ไม่เปลี่ยนแถว เช่น เปิดใบรับรองแพทย์) ด้วย migration ใหม่ ก่อนนั้นการทดสอบ (SYS-06/S16) ไม่ผ่าน
   - **บัญชี**: ไม่ต้องบอกว่าทำอะไรเฉพาะ migration ที่รันด้วยบัญชีเจ้าของตาราง งานที่เปิดผ่าน `db.Write` ต้องบอกเสมอ · การกู้บัญชีเจ้าของร้าน (OPS-07 ยังไม่ได้สร้าง) ใช้บัญชี `pharmaflow_app` ผ่าน `db.Write` ในชื่องานของระบบ · ร่องรอยบอกผู้ทำได้ถูกเท่าที่เซิร์ฟเวอร์ถูก คนที่รัน SQL ด้วยบัญชี `pharmaflow_app` ได้เองใส่ชื่อคนอื่นเป็นผู้ทำได้
16. **ตารางของคิวงานเป็นของไลบรารี River** อยู่ใน schema `platform` ชื่อขึ้นต้นด้วย `river_` ไม่มีช่องสาขา สิทธิ์รายแถว หรือร่องรอย เพราะเรากำหนดรูปตารางเองไม่ได้ และโปรแกรมต้องเห็นงานของทุกสาขาจึงจะทำได้
   - **กันข้อมูลร้านด้วยการไม่ให้มี**: หนึ่งงานเก็บแค่ชนิดงาน เลขสาขา และเลขของแถว `platform/jobs` ไม่มีช่องให้ใส่อย่างอื่น ไม่เก็บข้อความของข้อผิดพลาด และช่อง `metadata` มีแค่ตัวเลขว่า log บอกเรื่องงานที่จบโดยไม่สำเร็จไปแล้วเมื่อไร การทดสอบตรวจทั้งสองข้อ · ผู้ทำงานเปิดธุรกรรมในสาขานั้น สิทธิ์รายแถวของข้อมูลจริงจึงยังกันอยู่
   - บัญชี `pharmaflow_app` อ่าน เพิ่ม แก้ และลบแถวได้ แก้โครงไม่ได้
   - **อัปเดต River แล้วตารางต้องเปลี่ยน**: การทดสอบไม่ผ่านและบอกเอง ให้เพิ่ม migration ใหม่ใน `internal/platform/jobs/schema` และ `internal/platform/db` ที่เรียกรุ่นถัดไป กับ migration ที่ให้สิทธิ์ถ้ามีตารางใหม่ · ห้ามแก้ migration 7 และห้ามคัดลอก SQL ของ River มา ([ADR 0011](../adr/0011-no-extra-services.md))

## ย้ายข้อมูลและฐานยา
- **legacy_sale**: ประวัติขายจากโปรแกรมเดิม อ่านอย่างเดียว · มีแค่สินค้า จำนวน ราคา และวันที่ ไม่มีช่องที่บอกตัวลูกค้า ([04](04-legal.md) ข้อ 5) · ไม่นำ PIN หรือรหัสผ่านเดิมเข้า
- **content_acceptance**: legal_entity_id, content_type (ฉลาก/คำเตือน/ยาตีกัน/ประเภทยา/สมบัติของตัวยา), content_id, base_version, **base_content** (ฉบับโครงการที่เภสัชกรเห็น เก็บทั้งฉบับ), decision (ยอมรับ/แก้แล้วยอมรับ/ไม่ใช้), edited_content, reason, pharmacist_id, license_no, accepted_at_shop_id (สาขาที่ตรวจ ไม่ใช้ชื่อ `shop_id` เพราะชื่อนั้นแปลว่าแถวเป็นของสาขา แต่การยอมรับใช้ได้ทุกสาขาของนิติบุคคล), accepted_at, revoked_at
- ฐานยาอยู่ใน schema `drugref` ส่วนอื่นอ่านผ่านส่วน `drugref` เท่านั้น ตารางเนื้อหาแยกจากตารางการยอมรับของร้าน มีสองส่วนและรุ่นแยกกัน คือเนื้อหาของโครงการซึ่งอ้างด้วยเลขตัวยา ([ADR 0025](../adr/0025-ingredient-is-the-link.md)) กับรายการ TMT ที่ร้านนำเข้าเอง ผลจับคู่สร้างในเซิร์ฟเวอร์ของร้าน ([ADR 0019](../adr/0019-shop-imports-tmt.md)) สินค้าอ้างด้วย `tmt_tpu_id` การอัปเดตจึงไม่ทับราคา หมวด บาร์โค้ด หรือฉลากของร้าน
- หนึ่งข้อที่ยอมรับ = ข้อความฉลากหนึ่งชุด หรือกติกาหนึ่งข้อพร้อมคู่ยาและตัวยาในนั้น · การเตือนใช้เนื้อหาใน `content_acceptance` ไม่ใช่ฉบับล่าสุดในฐานยา
- ตารางเนื้อหาใน `drugref` เก็บรุ่นปัจจุบันกับรุ่นก่อนหน้า นำเข้าด้วยแพ็กเกจ ไม่ใช่ migration ([ADR 0024](../adr/0024-drug-content-packs.md))
- **สิ่งที่ฐานของร้านต้องเก็บจากแพ็กเกจที่ติดตั้ง** เพื่อให้ตัวอ่านและตัวเทียบใน `internal/modules/drugref` ทำงานได้ · **ยังไม่ได้สร้าง** เป็นข้อเสนอ ยังไม่ได้ตัดสินว่าเก็บเป็นตาราง ช่องใหม่ หรือเก็บ zip ที่ติดตั้งไว้
  - เลขรุ่น และ SHA-256 ของไฟล์ zip ใช้รู้ว่าไฟล์เก่ากว่า หรือรุ่นเดียวกันแต่เป็นคนละไฟล์
  - ตัวยาทุกเลขของโครงการ: เลข `ING-…` ชื่ออังกฤษ ชื่อไทย ตามที่เขียนในแพ็กเกจ และเลขหลักถ้าถูกรวม ไม่ปนกับตัวยาที่ร้านเพิ่มเอง
  - ชื่อเรียกอื่นทุกชื่อของโครงการ: เลข `ALI-…` เลขตัวยา และชื่อ · `ingredient_alias` ข้างบนยังไม่มีเลขนี้
  - รายการเปลี่ยนทั้งหมดตั้งแต่รุ่นแรก: รุ่น เลข ชนิด และเหตุผล ห้ามแก้หรือตัดของเก่า ใช้ทั้งตอนรับรุ่นใหม่และตอนบอกว่าข้อใดเร่งด่วนหรือถูกถอน
  - ต่อข้อที่เภสัชกรตัดสิน: เลขของข้อ รุ่นที่เห็น ฉบับโครงการทั้งฉบับ และฉบับที่ร้านใช้ ซึ่ง `content_acceptance` มีที่เก็บแล้ว
- ค่าที่ร้านยืนยัน (ประเภทยา บาร์โค้ด ฉลาก) ชนะค่าจากฐานยา · ยาที่เลิกใช้ไม่ถูกลบ แต่ขึ้นรายการให้ตรวจพร้อมรหัสแทน
