\o /dev/null
insert into org.organization (name) values ('เครือสมมติ');
insert into org.legal_entity (organization_id, name) values (1, 'บริษัท ก สมมติ'), (1, 'บริษัท ข สมมติ');
insert into org.shop (legal_entity_id, name) values (1, 'สาขา 1'), (2, 'สาขา 2');

-- ---------------------------------------------------------------- central items
insert into drugref.release (version) values (1);
insert into drugref.dosage_form values ('tablet', 'เม็ด', 'oral', 'systemic'), ('syrup', 'น้ำเชื่อม', 'oral', 'systemic'), ('cream', 'ครีม', 'topical', 'local');
insert into drugref.warning_topic values ('driving', 'ขับรถ', 'general'), ('child', 'เด็ก', 'age');
insert into drugref.legal_class values ('dangerous', 'ยาอันตราย', 3);
insert into drugref.strength_unit values ('mg'), ('g'), ('mcg'), ('mL');
insert into drugref.ingredient (code, name_en) values ('ING-00001', 'Zorbelin'), ('ING-00002', 'Mitraquo'), ('ING-00003', 'Pandulex');
update drugref.ingredient set warning_sources = 1;
select t.put(1, 'added', 'ZORBA (สมมติ)', 'tablet', '[[1, 10, "mg"]]'), t.put(2, 'added', 'ZORMI (สมมติ)', 'tablet', '[[2, 5, "mg"], [1, 10.0, "mg"]]'),
  t.put(3, 'added', 'PANDU (สมมติ)', 'syrup', '[[3, 125, "mg", 5, "mL"]]'), t.put(4, 'added', 'ZORBA-X (สมมติ)', 'tablet', '[[1, "0.010", "g"]]'),
  t.put(5, 'added', 'GUM (สมมติ)', 'tablet', '[[1, 10, "mg"]]', false), t.put(6, 'added', 'HARD (สมมติ)', 'tablet', '[]', false),
  t.put(7, 'added', 'ชุดรวม (สมมติ)', 'tablet', '[[1, 10, "mg"], [3, 5, "mg"]]', true, true), t.put(8, 'added', 'ผ้าก๊อซสมมติ', null, '[]', true, false, 'medical_supply');
insert into drugref.unit_name (name) values ('เม็ด'), ('แผง'), ('กล่อง'), ('ซอง');
insert into drugref.item_unit (item_id, name, factor, is_base) select id, 'เม็ด', 1, true from drugref.item order by id;
insert into drugref.item_unit (item_id, name, factor) values (1, 'แผง', 10), (1, 'กล่อง', 100), (3, 'กล่อง', 1);
insert into drugref.item_barcode (item_unit_id, barcode, source) values (9, '200000000011', 'สมมติ'), (10, '200000000028', 'สมมติ');
create function t.formula(n int) returns text language sql return (select f.formula from drugref.item_formula f join drugref.item i on i.current_revision_id = f.item_revision_id where i.id = t.item(n));
select t.ok('สองยี่ห้อสูตรเดียวกัน แม้เขียน 10 mg กับ 0.01 g', t.formula(1) = 'tablet|oral|ING-00001:10mg' and t.formula(4) = t.formula(1));
select t.ok('ยาสูตรผสมไม่ใช้สูตรของยาเดี่ยว', t.formula(2) = 'tablet|oral|ING-00001:10mg+ING-00002:5mg');
select t.ok('รู้ตัวยาไม่ครบ ไม่มีสูตร', t.formula(5) is null);
select t.ok('ไม่ทราบตัวยา กับไม่มีตัวยา เป็นคนละค่า', (select has_ingredient is null from drugref.item_revision where item_id = 6) and (select has_ingredient = false from drugref.item_revision where item_id = 8));
select t.ok('ยาชุดไม่มีสูตร', t.formula(7) is null);
select t.ok('รู้ความเข้มข้นครึ่งเดียว ไม่มีสูตร', drugref.formula('syrup', 'oral', true, false, '[["ING-00003", 125, "mg", 5, null]]') is null and drugref.formula('tablet', 'oral', true, false, '[["ING-00001", null, null]]') is null);
select t.ok('ไม่รู้ทางที่ใช้ หรือเป็นทางอื่น ไม่มีสูตร', num_nonnulls(drugref.formula('tablet', null, true, false, '[["ING-00001", 10, "mg", null, null]]'), drugref.formula('tablet', 'other', true, false, '[["ING-00001", 10, "mg", null, null]]')) = 0);
select t.ok('5 mg ใน 5 mL กับ 1 mg ใน 1 mL เป็นสูตรเดียวกัน และไม่ใช่สูตรของ 1 mg ที่ไม่มีปริมาตร', drugref.formula('syrup', 'oral', true, false, '[["ING-00003", 5, "mg", 5, "mL"]]') = 'syrup|oral|ING-00003:1mg/mL' and drugref.formula('syrup', 'oral', true, false, '[["ING-00003", 1, "mg", 1, "mL"]]') = 'syrup|oral|ING-00003:1mg/mL' and drugref.formula('syrup', 'oral', true, false, '[["ING-00003", 1, "mg", null, null]]') = 'syrup|oral|ING-00003:1mg');
select t.refused('หน่วยความแรงที่ไม่อยู่ในรายการ', $$insert into drugref.item_ingredient values (6, 1, 3, 125, 'MG', null, null)$$, 'foreign key');
select t.refused('ข้อความข้างกล่องบนยาในฐานกลาง', $$update drugref.item_revision set pack_use_text = 'สมมติ' where item_id = 1$$, 'check constraint');
select t.refused('ของใช้ในบ้านที่มีทะเบียนยาในฐานกลาง', $$update drugref.item_revision set registration_kind = 'drug', registration_no = 'สมมติ' where item_id = 8$$, 'check constraint');
insert into drugref.ingredient_alias (ingredient_id, name) values (1, 'Zorbe');
select t.refused('ชื่อหลักของตัวยาหนึ่งเป็นชื่อเรียกอื่นของอีกตัว', $$insert into drugref.ingredient_alias (ingredient_id, name) values (1, 'mitraquo')$$, 'name of another');
select t.refused('ตัวยาใหม่ที่ชื่อเป็นชื่อเรียกอื่นของตัวเดิม', $$insert into drugref.ingredient (code, name_en) values ('ING-00099', 'ZORBE')$$, 'alias of another');
select t.refused('ความเข้มข้นที่บอกครึ่งเดียว', $$insert into drugref.item_ingredient values (6, 1, 3, 125, 'mg', 5, null)$$, 'check constraint');
select t.refused('บอกว่าตัวยาครบทั้งที่ไม่ทราบว่ามีหรือไม่', $$update drugref.item_revision set ingredients_complete = true where item_id = 6$$, 'check constraint');
select t.refused('หน่วยฐานสองหน่วย', $$insert into drugref.item_unit (item_id, name, factor, is_base) values (1, 'ซอง', 1, true)$$, 'unique');
select t.refused('บาร์โค้ดที่หลักตรวจสอบผิด', $$insert into drugref.item_barcode (item_unit_id, barcode, source) values (9, '200000000012', 'x')$$, 'check constraint');
select t.refused('บาร์โค้ดเดียวใช้อยู่สองหน่วย', $$insert into drugref.item_barcode (item_unit_id, barcode, source) values (2, '200000000011', 'x')$$, 'item_barcode_one_unit');

-- ---------------------------------------------------------------- products of the shop
select t.copy(1, 'P1'), t.copy(2, 'P2'), t.copy(3, 'P3');
create function t.pf(p bigint) returns text language sql return (select formula from catalog.product_formula where product_id = p);
select t.ok('คัดลอกชื่อ ตัวยา หน่วยครบ และได้สูตรเดียวกัน', (select trade_name = 'ZORBA (สมมติ)' from catalog.product where id = 1) and t.pf(1) = t.formula(1) and (select count(*) = 3 from catalog.product_unit where product_id = 1));
select t.ok('บาร์โค้ดที่คัดลอกอยู่ถูกหน่วย และรอยิงยืนยัน', (select count(*) = 2 and bool_and(b.confirmed_at is null) and bool_and(u.factor = case b.barcode when '200000000011' then 10 else 100 end) from catalog.product_barcode b join catalog.product_unit u on u.id = b.product_unit_id));
create table t.centre as select (select count(*) from drugref.item) items, (select count(*) from drugref.item_unit) units, (select count(*) from drugref.item_barcode) barcodes;
insert into catalog.product (organization_id, code, kind, kind_by, kind_at, trade_name, dosage_form, route, has_ingredient, tax_type) values (1, 'S1', 'drug', 7, now(), 'ยาพิมพ์เอง (สมมติ)', 'tablet', 'oral', true, 'vat'), (1, 'S2', 'drug', 7, now(), 'ZORBA ซื้อเอง (สมมติ)', 'tablet', 'oral', true, 'vat');
insert into catalog.product (organization_id, code, kind, kind_by, kind_at, trade_name, size_text, has_ingredient, tax_type) values (1, 'S3', 'medical_supply', 7, now(), 'ผ้าก๊อซสมมติ', '5 x 5 cm', false, 'vat');
insert into catalog.product_ingredient (product_id, position, substance_name, ingredient_id, strength, strength_unit) values (4, 1, 'Zorbelin', 1, 10, 'mg'), (4, 2, 'สารนอกทะเบียน', null, 5, 'mg'), (5, 1, 'Zorbelin', 1, 10, 'mg');
create function t.state(p bigint) returns text language sql return (select check_state || coalesce(' ' || no_formula, '') from catalog.product_formula where product_id = p);
select t.ok('พิมพ์ตัวยาแล้วแต่ยังไม่มีใครยืนยันว่าครบ ไม่มีสูตร', t.pf(5) is null and t.state(5) = 'partly ingredients_not_confirmed');
select t.confirm(4), t.confirm(5);
insert into catalog.product_unit (product_id, name, factor, is_base) values (6, 'ชิ้น', 1, true);
insert into catalog.product_barcode (organization_id, product_unit_id, barcode, in_shop, confirmed_by, confirmed_at) select 1, id, 'SHOP-0001', true, 7, now() from catalog.product_unit where product_id = 6;
select t.ok('ร้านเพิ่มสินค้าเอง ฐานกลางไม่เปลี่ยน', (select (items, units, barcodes) = ((select count(*) from drugref.item), (select count(*) from drugref.item_unit), (select count(*) from drugref.item_barcode)) from t.centre));
select t.ok('ร้านใส่ตัวยานอกทะเบียน ไม่มีสูตร', t.pf(4) is null and t.state(4) = 'partly ingredient_not_in_register' and t.pf(5) = t.formula(1));
select t.refused('ยืนยันว่าตัวยาครบโดยไม่บอกว่ารายการใด', $$update catalog.product set ingredients_complete = true where code = 'S3'$$, 'check constraint');
select t.refused('บาร์โค้ดที่ร้านเพิ่มเองโดยไม่ได้ยิงกล่อง', $$insert into catalog.product_barcode (organization_id, product_unit_id, barcode) values (1, 1, '200000000035')$$, 'check constraint');
update catalog.product_barcode set confirmed_by = 7, confirmed_at = now() where barcode = '200000000011';
select t.refused('บาร์โค้ดที่ยืนยันแล้วอยู่สองหน่วยในร้าน', $$insert into catalog.product_barcode (organization_id, product_unit_id, barcode, confirmed_by, confirmed_at) values (1, 1, '200000000011', 7, now())$$, 'product_barcode_one_unit');
select t.refused('สินค้าอ้างฉบับของรายการอื่น', $$update catalog.product set item_id = 2 where id = 1$$, 'foreign key');
insert into catalog.product_price (shop_id, product_unit_id, price_type, price_satang, starts_at, created_by) values (1, 3, 'retail', 12000, '2026-01-01', 7), (1, 3, 'retail', 13000, '2026-02-01', 7), (1, 3, 'retail', 99900, now() + interval '1 day', 7);
insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, is_total, created_by) values (1, 3, 'retail', 3, 10000, true, 7);
select t.ok('ราคาปัจจุบันคือแถวล่าสุดที่เริ่มแล้ว', (select price_satang = 13000 from catalog.product_price where product_unit_id = 3 and min_qty = 1 and starts_at <= now() order by starts_at desc limit 1));
select t.ok('ราคา 3 ชิ้น 100 บาทเก็บได้ไม่ต้องหาร', (select price_satang = 10000 and is_total from catalog.product_price where min_qty = 3));
insert into stock.lot (shop_id, product_id) values (1, 1);
select t.ok('ล็อตที่ไม่รู้ทุนและวันหมดอายุเป็น null', (select num_nulls(unit_cost, exp_date, lot_no) = 3 from stock.lot));
select t.refused('สาขา 2 อ้างล็อตของสาขา 1', $$insert into stock.stock_balance values (2, 1, 'sellable', 5)$$, 'foreign key');

-- Goods that are not drugs
insert into catalog.product_group (organization_id, name) values (1, 'ที่พยุงเข่าสมมติ');
insert into catalog.product (organization_id, code, kind, kind_by, kind_at, trade_name, size_text, group_id, has_ingredient, has_expiry, tax_type) values (1, 'G1', 'medical_supply', 7, now(), 'ที่พยุงเข่าสมมติ', 'M', 1, false, false, 'vat'), (1, 'G2', 'medical_supply', 7, now(), 'ที่พยุงเข่าสมมติ', 'L', 1, false, false, 'vat');
insert into catalog.product (organization_id, code, kind, kind_by, kind_at, trade_name, has_ingredient, has_expiry, has_serial, tax_type) values (1, 'G3', 'food', 7, now(), 'เครื่องดื่มสมมติ', false, true, false, 'vat'), (1, 'G4', 'other', 7, now(), 'พวงกุญแจสมมติ', false, false, false, 'vat'), (1, 'G5', 'medical_supply', 7, now(), 'เครื่องวัดสมมติ', false, false, true, 'vat');
select t.ok('ของที่ไม่ใช่ยาไม่มีสูตร ไม่เชื่อมฉลากหรือคำเตือน', (select count(*) = 5 and count(formula) = 0 from catalog.product_formula f join catalog.product p on p.id = f.product_id where p.code like 'G_'));
select t.ok('หลายไซซ์แยกสต็อกแต่รู้ว่าเป็นของกลุ่มเดียวกัน', (select count(*) = 2 from catalog.product where group_id = 1));
insert into stock.lot (shop_id, product_id, supplier_id, consigned) select 1, id, 5, true from catalog.product where code = 'G4';
insert into stock.lot (shop_id, product_id, supplier_id, unit_cost) select 1, id, 5, 4000 from catalog.product where code = 'G4';
select t.ok('สินค้าเดียวกันมีทั้งของฝากขายและของร้านได้ แยกด้วยล็อต', (select count(*) filter (where consigned) = 1 and count(*) = 2 from stock.lot l join catalog.product p on p.id = l.product_id where p.code = 'G4'));
select t.refused('ของฝากขายที่ไม่รู้ว่าของใคร', $$insert into stock.lot (shop_id, product_id, consigned) values (1, 1, true)$$, 'check constraint');
select t.refused('ส่วนแบ่งฝากขายทั้งสองแบบพร้อมกัน', $$insert into purchase.consignment_term (shop_id, supplier_id, product_id, pay_satang, shop_share, starts_on) values (1, 5, 1, 100, 30, '2027-01-01')$$, 'check constraint');
insert into stock.serial (shop_id, lot_id, serial_no, status) values (1, 1, 'SN-1', 'in_stock');
select t.refused('เลขเครื่องซ้ำในล็อต', $$insert into stock.serial (shop_id, lot_id, serial_no, status) values (1, 1, 'SN-1', 'in_stock')$$, 'unique');

select t.refused('ชื่อหน่วยกลางที่สะกดผิด', $$insert into drugref.item_unit (item_id, name, factor) values (2, 'ก่ลอง', 12)$$, 'foreign key');
insert into drugref.item_category (kind, code, name_th) values ('cosmetic', 'cosmetic-test', 'หมวดสมมติ');
select t.refused('หมวดของเครื่องสำอางบนยา', $$update catalog.product set category_id = 1 where id = 1$$, 'foreign key');
select t.refused('ข้อความข้างกล่องบนยา', $$update catalog.product set pack_use_text = 'สมมติ' where id = 1$$, 'check constraint');
update catalog.product set pack_use_text = 'สมมติ' where code = 'G3';
select t.ok('ข้อความข้างกล่องของที่ไม่ใช่ยา', (select pack_use_text = 'สมมติ' from catalog.product where code = 'G3'));
select t.refused('บาร์โค้ดเดิมที่เติมศูนย์ข้างหน้า', $$insert into catalog.product_barcode (organization_id, product_unit_id, barcode, confirmed_by, confirmed_at) values (1, 1, '0200000000011', 7, now())$$, 'product_barcode_one_unit');

-- Who says what kind of goods it is
create function t.kind_waits(c text) returns boolean language sql return exists (select from catalog.kind_to_review k join catalog.product p on p.id = k.product_id where p.code = c);
insert into catalog.product (organization_id, code, trade_name, tax_type) values (1, 'N1', 'ของไม่รู้จัก (สมมติ)', 'vat');
select t.ok('ยังไม่ระบุชนิดก็บันทึกได้ เป็นค่าว่าง และเป็นงานค้าง', (select kind is null from catalog.product where code = 'N1') and t.kind_waits('N1') and (select t.state(id) = 'cannot ingredients_not_confirmed' from catalog.product where code = 'N1'));
select t.refused('ระบุชนิดโดยไม่บอกว่าใคร', $$update catalog.product set kind = 'other' where code = 'N1'$$, 'who changed the kind');
update catalog.product set kind = 'other', kind_by = 9, kind_at = now() where code = 'N1';
select t.ok('มีคนบอกว่าไม่ใช่ยา ยังเป็นงานค้างให้เภสัชกร', t.kind_waits('N1'));
update catalog.product set kind_checked_by = 7, kind_checked_at = now() where code = 'N1';
select t.ok('เภสัชกรดูแล้ว งานค้างหายไป', not t.kind_waits('N1'));
select t.refused('ของใช้ในบ้านที่มีทะเบียนยา', $$update catalog.product set registration_kind = 'drug', registration_no = 'สมมติ' where code = 'N1'$$, 'check constraint');
update catalog.product set kind = 'household', kind_by = 9, kind_at = now() + interval '1 s' where code = 'N1';
select t.ok('เปลี่ยนชนิดแล้วเภสัชกรต้องดูใหม่', t.kind_waits('N1'));

-- Everything of an item is copied, and what is not is named here
insert into drugref.item_group (code, name) values ('GRP-00001', 'กลุ่มสมมติ');
select t.put(9, 'added', 'เสื้อพยุงสมมติ', null, '[]', true, false, 'medical_supply');
update drugref.item_revision set group_id = 1, size_text = 'M', color_text = 'ดำ', brand = 'ยี่ห้อสมมติ', model = 'ก', has_expiry = false, has_serial = true, warranty_months = 12, content_amount = 1, content_unit = 'piece', infant_formula = false, tramadol_type = 'none', manufacturer = 'ผู้ผลิตสมมติ', importer = 'ผู้นำเข้าสมมติ', country = 'TH', pack_use_text = 'สมมติ', pack_caution_text = 'สมมติ', tablets_per_base = 1, bottles_per_base = 1 where item_id = t.item(9);
select t.copy(t.item(9), 'P9');
select t.ok('คัดลอกครบทุกช่องของรายการกลาง รวมกลุ่มไซซ์', (select (to_jsonb(r) - '{id,item_id,no,release_id,source,group_id,ingredients_complete}'::text[]) <@ to_jsonb(p) and g.item_group_id = r.group_id
  from catalog.product p join drugref.item_revision r on r.id = p.item_revision_id join catalog.product_group g on g.id = p.group_id where p.code = 'P9'));

-- ---------------------------------------------------------------- labels, warnings, interactions
create function t.half() returns bigint language plpgsql as $$ declare x bigint; begin x := t.content('PHR-00003', 'phrase'); insert into drugref.phrase (revision_id, part, text_th) values (x, 'usage', 'สมมติ ½'); return x; end $$;
insert into drugref.language values ('en', 'อังกฤษ', 'English', 'ltr'), ('ar', 'อาหรับ', 'العربية', 'rtl'), ('ja', 'ญี่ปุ่น', '日本語', 'ltr');
insert into drugref.phrase (revision_id, part, text_th) values (t.content('PHR-00001', 'phrase'), 'usage', 'ข้อความสมมติ {n} หน่วย วันละ {times} ครั้ง'), (t.content('PHR-00002', 'phrase'), 'warning', 'คำเตือนสมมติ ๓๐ นาที');
select t.label(t.content('LBL-00001', 'label'), 'tablet|oral|ING-00001:10mg');
create function t.rev(c text) returns bigint language sql return (select current_revision_id from drugref.content where code = c);
insert into drugref.label_line (revision_id, position, field, phrase_revision_id, numbers) values (t.rev('LBL-00001'), 1, 'dose', t.rev('PHR-00001'), '{"n": "½", "times": "3"}'), (t.rev('LBL-00001'), 2, 'dose', t.rev('PHR-00002'), '{}');
create function t.line(numbers text) returns text language sql return format('insert into drugref.label_line values (%s, 3, ''dose'', %s, %L)', t.rev('LBL-00001'), t.rev('PHR-00001'), numbers);
select t.refused('ฉลากที่ตัวเลขเป็นค่าว่าง', t.line('{"n": "", "times": "3"}'), 'check constraint');
select t.refused('ฉลากที่ตัวเลขเป็น null', t.line('{"n": null, "times": "3"}'), 'check constraint');
select t.refused('ฉลากที่ตัวเลขเป็นช่องว่าง', t.line('{"n": " ", "times": "3"}'), 'check constraint');
select t.refused('ฉลากที่ตัวเลขขาดช่อง', t.line('{"n": "1"}'), 'do not fit');
select t.refused('ฉลากที่ตัวเลขเกินช่อง', t.line('{"n": "1", "times": "3", "x": "2"}'), 'do not fit');
select t.ok('ตัวเลขแบบครึ่ง ทศนิยม และช่วง ใช้ได้', drugref.values_ok('{"a": "½", "b": "1.5", "c": "1-2", "d": "1/2"}'));
select t.ok('วลีที่ใช้ช่องเดียวกันสองครั้ง นับเป็นช่องเดียว', drugref.marks('{n} สมมติ {n}') = '{n}');
select t.warning(t.content('WRN-00001', 'warning'), 'caution', 144);
select t.about(t.rev('WRN-00001'), 1);
select t.interaction(t.content('INT-00001', 'interaction'));
select t.pair(t.rev('INT-00001'), 1, 3);
create function t.links(n int) returns text language sql return (select string_agg(distinct kind, ',' order by kind) from drugref.item_content where item_id = t.item(n));
select t.ok('รายการกลางเชื่อมไปฉลาก คำเตือน และยาตีกัน', t.links(1) = 'interaction,label,warning' and t.links(4) = t.links(1));
select t.ok('ยาสูตรผสมได้คำเตือนของตัวยา แต่ไม่ได้ฉลากของยาเดี่ยว', t.links(2) = 'interaction,warning');
select t.ok('รู้ตัวยาไม่ครบ ยังได้คำเตือนของตัวที่รู้', t.links(5) = 'interaction,warning');
select t.ok('เวชภัณฑ์ไม่มีอะไรเชื่อม', t.links(8) is null);
insert into drugref.phrase_translation (revision_id, lang, translated, release_id) values (t.rev('PHR-00001'), 'en', 'Sample {times} times, {n} units', 1), (t.rev('PHR-00002'), 'ar', 'نص تجريبي ٣٠', 1);
select t.refused('คำแปลที่ช่องตัวเลขหาย', $$update drugref.phrase_translation set translated = 'Sample {times}' where lang = 'en'$$, 'same numbers');
select t.refused('คำแปลที่มีตัวเลขไม่ตรงกับไทย', $$update drugref.phrase_translation set translated = 'Sample 45 min' where lang = 'ar'$$, 'same numbers');
select t.refused('ช่องตัวเลขที่เขียนผิดแบบ', $$update drugref.phrase set text_th = 'สมมติ {N}' where revision_id = 1$$, 'check constraint');

select t.refused('คำแปลที่เปลี่ยนครึ่งเป็นเศษหนึ่งส่วนสี่', format('insert into drugref.phrase_translation (revision_id, lang, translated, release_id) values (%s, ''en'', ''Sample ¼'', 1)', (select t.half())), 'same numbers');
select t.ok('ทศนิยมแบบจุลภาคเท่ากับแบบจุด', drugref.numbers('1,5') = drugref.numbers('1.5') and drugref.numbers('½') <> drugref.numbers(''));
insert into drugref.phrase_translation (revision_id, lang, translated, legal_entity_id) values (t.rev('PHR-00001'), 'en', 'Shop {n} {times}', 1);
select t.ok('ใช้คำแปลของบริษัทตัวเองก่อน และไม่เห็นของบริษัทอื่น', (select txt = 'Shop {n} {times}' from drugref.translation(1, t.rev('PHR-00001'), 'en')) and (select txt = 'Sample {times} times, {n} units' and not checked from drugref.translation(2, t.rev('PHR-00001'), 'en')));

create function t.printable(p bigint, entity bigint default 1) returns boolean language sql return exists (select from label.label_for_product where product_id = p and legal_entity_id = entity);
create function t.checked(p bigint, entity bigint default 1) returns boolean language sql return (select bool_and(checked) from label.label_for_product where product_id = p and legal_entity_id = entity);
select t.ok('ตัวยาที่มีข้อมูลให้ตรวจครบ จึงบอกว่าตรวจได้ครบ', t.state(5) = 'complete');
insert into drugref.warning_gap (ingredient_id, topic) select ingredient_id, 'driving' from catalog.product_ingredient where product_id = 5;
select t.ok('มีหัวข้อที่ค้นแล้วไม่พบข้อมูล ห้ามบอกว่าตรวจได้ครบ', t.state(5) = 'partly');
delete from drugref.warning_gap;
insert into drugref.interaction_gap (ingredient_id, said_th) select ingredient_id, 'ห้ามใช้ร่วมกับยากลุ่มสมมติ' from catalog.product_ingredient where product_id = 5;
select t.ok('ฉลากห้ามใช้ร่วมกับกลุ่มยาที่ยังไม่เป็นคู่ ห้ามบอกว่าตรวจได้ครบ', t.state(5) = 'partly');
delete from drugref.interaction_gap;
select t.ok('ยังไม่มีใครตรวจ พิมพ์ได้ และบอกว่ายังไม่ตรวจ', t.printable(1) and not t.checked(1));
select t.decide('LBL-00001', 1, 'not_used');
select t.ok('เภสัชกรเลือกไม่ใช้ จึงพิมพ์ไม่ได้ และไม่กระทบบริษัท ข', not t.printable(1) and t.printable(1, 2));
select t.decide('LBL-00001', 1, 'taken_back');
select t.ok('ถอนการตัดสินแล้ว กลับเป็นยังไม่ตรวจ', t.printable(1) and not t.checked(1));
select t.decide('LBL-00001');
select t.ok('ยอมรับฉลากทั้งดวงแล้ว ขึ้นว่าตรวจแล้ว ทั้งของที่คัดลอกและที่ร้านเพิ่มเองสูตรเดียวกัน', t.checked(1) and t.checked(5));
update catalog.product set route = 'vaginal' where id = 5;
select t.ok('ฉลากยากินไม่ขึ้นกับยาสอด แม้รูปแบบ ตัวยา และความแรงเท่ากัน', not t.printable(5));
update catalog.product set route = 'oral' where id = 5;
delete from catalog.product_ingredient where product_id = 2 and ingredient_id = 2;
select t.ok('ลบตัวยาออกจากยาสูตรผสม ต้องยืนยันใหม่ก่อน ไม่ได้ฉลากของยาเดี่ยว', not t.printable(2) and t.state(2) = 'partly ingredients_not_confirmed');
insert into catalog.product_ingredient (product_id, position, substance_name, ingredient_id, strength, strength_unit) values (2, 1, 'Mitraquo', 2, 5, 'mg');
select t.ok('บริษัท ก ตรวจแล้ว บริษัท ข ยังขึ้นว่ายังไม่ตรวจ', t.printable(1, 2) and not t.checked(1, 2));
select t.ok('ยาสูตรผสม และยาที่มีตัวยานอกทะเบียน ไม่ได้ฉลากนี้', not t.printable(2) and not t.printable(4));
insert into label.product_label (legal_entity_id, product_id, label_id, drug_key, audience, is_default, chosen_by) select 1, 4, t.cid('LBL-00001'), drug_key, 'adult', true, 7 from catalog.product_formula where product_id = 4;
select t.ok('ยาที่ไม่มีสูตร เภสัชกรเลือกฉลากเองได้ และรู้ว่าเป็นของผู้ใหญ่', t.printable(4) and (select audience = 'adult' and is_default from label.label_for_product where product_id = 4 and legal_entity_id = 1));
select t.ok('บอกหน้าจอว่าขนาดเป็นของอายุใด มีขนาดหรือไม่ และมีข้อความที่ไม่มีเอกสาร', (select min_age_months = 144 and max_age_months is null and has_dose and has_unsourced from label.label_for_product where product_id = 4 and legal_entity_id = 1));
update drugref.label set audience = 'any' where revision_id = (select revision_id from label.label_for_product where product_id = 4 and legal_entity_id = 1);
update label.product_label set audience = 'any' where product_id = 4;
select t.ok('ฉลากที่ไม่แยกผู้ใหญ่กับเด็ก เป็นฉลากเริ่มต้นได้', (select audience = 'any' and is_default from label.label_for_product where product_id = 4 and legal_entity_id = 1));
update drugref.label set audience = 'adult' where revision_id = (select revision_id from label.label_for_product where product_id = 4 and legal_entity_id = 1);
update label.product_label set audience = 'adult' where product_id = 4;
select t.refused('ฉลากเริ่มต้นสองดวงของผู้ใหญ่', $$insert into label.product_label (legal_entity_id, product_id, label_id, drug_key, audience, is_default, chosen_by) values (1, 4, t.cid('LBL-00001'), 'x', 'adult', true, 7)$$, 'one_default|unique');
update catalog.product_ingredient set strength = 20 where product_id in (4, 5) and position = 1;
select t.ok('ร้านแก้ความแรง ฉลากเดิมใช้ไม่ได้ทันที', not t.printable(4) and not t.printable(5));
update catalog.product_ingredient set strength = 10 where product_id in (4, 5) and position = 1;

create function t.hits(entity bigint, a bigint, b bigint) returns bigint language sql return (
  select count(distinct p.revision_id) from catalog.product_ingredient x join catalog.product_ingredient y on x.product_id in (a, b) and y.product_id in (a, b) and x.product_id <> y.product_id
    join drugref.interaction_pair p on (p.ingredient_a_id, p.ingredient_b_id) = (x.ingredient_id, y.ingredient_id) join drugref.content_in_use u on u.revision_id = p.revision_id and u.legal_entity_id = entity);
create function t.unchecked(entity bigint, c text) returns boolean language sql return (select not checked from drugref.content_in_use where legal_entity_id = entity and content_id = t.cid(c));
select t.ok('ยาตีกันที่ยังไม่ตรวจ เตือน และบอกว่ายังไม่ตรวจ', t.hits(1, 1, 3) = 1 and t.unchecked(1, 'INT-00001'));
select t.decide('INT-00001'), t.decide('WRN-00001');
select t.ok('ตรวจแล้วขึ้นว่าตรวจแล้ว และเตือนแม้สินค้ารู้ตัวยาไม่ครบ', not t.unchecked(1, 'INT-00001') and t.hits(1, 1, 3) = 1 and t.hits(1, 4, 3) = 1);
select t.refused('ตัดสินโดยไม่บอกว่าดูถึงรุ่นใด', $$insert into drugref.content_acceptance (legal_entity_id, content_id, revision_id, decision, pharmacist_id, license_no, accepted_at_shop_id) values (1, 1, 1, 'accepted', 7, 'ภ.0', 1)$$, 'null value');

-- ---------------------------------------------------------------- the centre changes
create function t.waits(c text, entity bigint default 1) returns text[] language sql return (select urgent_reasons from catalog.content_to_review where content_id = t.cid(c) and legal_entity_id = entity);
select t.refused('ช่วงอายุที่กลับหัว', $$update drugref.warning set min_age_months = 240 where topic = 'child'$$, 'check constraint');
select t.ok('ตัดสินครบแล้วไม่มีงานค้าง ส่วนบริษัท ข ยังมี', not exists (select from catalog.content_to_review where legal_entity_id = 1) and t.waits('LBL-00001', 2) is not null);
create view t.shop as select (select string_agg(p::text, '' order by id) from catalog.product p) || (select string_agg(p::text, '' order by p::text) from catalog.product_ingredient p) || (select string_agg(p::text, '' order by id) from catalog.product_unit p) || (select string_agg(p::text, '' order by id) from catalog.product_barcode p) as everything;
create table t.before as select * from t.shop;
insert into drugref.release (version) values (2);
select t.put(1, 'drug', 'ZORBA (สมมติ)', 'tablet', '[[1, 20, "mg"]]');
update drugref.item_barcode set withdrawn_reason = 'ผิดกล่อง (สมมติ)', withdrawn_release_id = 2 where barcode = '200000000011';
insert into drugref.item_barcode (item_unit_id, barcode, source) values (2, '200000000011', 'สมมติ');
update drugref.item_unit set withdrawn_reason = 'กล่องละ 30 ไม่ใช่ 100 (สมมติ)', withdrawn_release_id = 2 where item_id = 1 and name = 'กล่อง';
update drugref.item set status = 'discontinued', replaced_by_id = 4 where id = 2;
insert into drugref.item_change values (2, 2, 'ended');
insert into drugref.phrase (revision_id, part, text_th) values (t.content('PHR-00001', 'phrase', 'text', 'ขนาดผิด (สมมติ)'), 'usage', 'ข้อความใหม่ {n} หน่วย');
insert into drugref.content_change values (t.cid('PHR-00002'), 2, 'translation', 'แปลผิด (สมมติ)'), (t.cid('WRN-00001'), 2, 'source', null);
insert into drugref.release (version) values (3);
select t.put(1, 'text', 'ZORBA ใหม่ (สมมติ)', 'tablet', '[[1, 20, "mg"]]');
insert into drugref.phrase (revision_id, part, text_th) values (t.content('PHR-00001', 'phrase', 'text'), 'usage', 'ข้อความใหม่กว่า {n} หน่วย');
update drugref.content set withdrawn_at = now(), withdrawn_reason = 'ข้อมูลผิด (สมมติ)' where code = 'INT-00001';
insert into drugref.content_change values (t.cid('INT-00001'), 3, 'withdrawn', 'อันตราย (สมมติ)');
select t.ok('ฐานกลางเปลี่ยนสองรุ่น สินค้าของร้านไม่เปลี่ยนแม้แต่ช่องเดียว', (select b.everything = s.everything from t.before b, t.shop s));
select t.ok('ข้ามรุ่นแล้วยังรู้ว่าตัวยาเปลี่ยน แม้รุ่นล่าสุดเปลี่ยนแค่ชื่อ', (select drug_changed and changes = '{drug,text}' from catalog.product_to_review where product_id = 1));
select t.ok('รู้ว่ารายการเลิกใช้และมีรายการแทน', (select status = 'discontinued' and replaced_by_id = 4 from catalog.product_to_review where product_id = 2));
update catalog.product set seen_release_id = 3 where id = 2;
select t.ok('ร้านดูแล้วขายต่อ งานค้างหายไป', not exists (select from catalog.product_to_review where product_id = 2));
select t.ok('บาร์โค้ดที่ผูกผิดย้ายไปรายการที่ถูกได้ และร้านที่คัดลอกไปรู้', (select array_agg(barcode) = '{200000000011}' from catalog.barcode_to_review) and (select item_unit_id = 2 from drugref.item_barcode where barcode = '200000000011' and withdrawn_reason is null));
select t.copy(1, 'P1B');
select t.ok('หน่วยกลางที่ตัวคูณผิดถอนได้ ร้านที่คัดลอกไปรู้ และร้านใหม่ไม่ได้ไป', (select array_agg(name) = '{กล่อง}' from catalog.unit_to_review where product_id = 1) and (select count(*) = 2 from catalog.product_unit u join catalog.product p on p.id = u.product_id where p.code = 'P1B'));
select t.ok('ข้ามรุ่นแล้วเหตุผลเร่งด่วนของวลีไม่หาย ขึ้นที่ฉลากที่ใช้วลีนั้น', t.waits('LBL-00001') @> '{ขนาดผิด (สมมติ),แปลผิด (สมมติ)}');
select t.ok('ถอนแบบเร่งด่วน ขึ้นงานค้าง', t.waits('INT-00001') = '{อันตราย (สมมติ)}');
select t.ok('เปลี่ยนแค่แหล่งอ้างอิง ไม่ถาม', t.waits('WRN-00001') is null);
select t.ok('โครงการถอนแล้ว ร้านที่ยังไม่ตรวจเลิกใช้ทันที', t.hits(2, 1, 3) = 0);
select t.ok('ถอนแล้วร้านที่ตรวจไว้ใช้ต่อได้และเห็นเหตุผล', t.hits(1, 1, 3) = 1 and (select withdrawn_reason = 'ข้อมูลผิด (สมมติ)' from drugref.content_withdrawn where legal_entity_id = 1));
create function t.words(p bigint, entity bigint default 1) returns text language sql return (select string_agg(h.text_th, ' / ' order by n.position) from label.label_for_product l join drugref.label_line n on n.revision_id = l.revision_id join drugref.phrase h on h.revision_id = n.phrase_revision_id where l.product_id = p and l.legal_entity_id = entity);
select t.ok('วลีเปลี่ยนแล้ว ฉลากที่ยอมรับไว้ยังพิมพ์คำเดิม', t.words(5) = 'ข้อความสมมติ {n} หน่วย วันละ {times} ครั้ง / คำเตือนสมมติ ๓๐ นาที');
select t.label(t.content('LBL-00001', 'label', 'text'), 'tablet|oral|ING-00001:10mg');
insert into drugref.label_line (revision_id, position, field, phrase_revision_id, numbers) values (t.rev('LBL-00001'), 1, 'dose', t.rev('PHR-00001'), '{"n": "1"}');
select t.ok('ฉลากฉบับใหม่ออกแล้ว ร้านที่ตรวจไว้พิมพ์ฉบับเดิม ร้านที่ยังไม่ตรวจได้ฉบับใหม่', t.words(5) like 'ข้อความสมมติ%' and t.words(5, 2) = 'ข้อความใหม่กว่า {n} หน่วย');
select t.decide('LBL-00001', 1, 'accepted', (select min(id) from drugref.content_revision where content_id = t.cid('LBL-00001')));
select t.ok('ดูฉบับใหม่แล้วใช้ฉบับเดิมต่อ งานค้างหายไปและยังพิมพ์ได้', t.waits('LBL-00001') is null and t.words(5) like 'ข้อความสมมติ%');
select t.decide('LBL-00001');
select t.ok('ยอมรับฉบับใหม่แล้วจึงพิมพ์คำใหม่', t.words(5) = 'ข้อความใหม่กว่า {n} หน่วย');

-- The shop writes its own version of a phrase, and of the label that uses it
create function t.own(c text) returns bigint language sql as $$insert into drugref.content_revision (content_id, kind, legal_entity_id, base_revision_id, source, created_by) select id, kind, 1, current_revision_id, 'ร้าน', 7 from drugref.content where code = c returning id$$;
create table t.mine as select t.own('PHR-00001') as phrase, t.own('LBL-00001') as label, t.own('WRN-00001') as warning;
insert into drugref.phrase (revision_id, part, text_th) select phrase, 'usage', 'คำของร้าน {n} หน่วย วันละ {times} ครั้ง' from t.mine;
select t.label(label, 'tablet|oral|ING-00001:10mg') from t.mine;
insert into drugref.label_line (revision_id, position, field, phrase_revision_id, numbers) select label, 1, 'dose', phrase, '{"n": "1", "times": "2"}' from t.mine;
select t.refused('ฉลากของโครงการใช้วลีของร้าน', format('insert into drugref.label_line values (%s, 9, ''dose'', %s, ''{"n": "1", "times": "2"}'')', t.rev('LBL-00001'), phrase), 'another legal entity') from t.mine;
select t.ok('ฉบับที่บริษัท ก เขียน ไม่ไปถึงบริษัท ข', t.words(5, 2) = 'ข้อความใหม่กว่า {n} หน่วย');
select t.refused('บริษัท ข ใช้ฉบับที่บริษัท ก เขียน', $$select t.decide('LBL-00001', 2, 'accepted', (select label from t.mine))$$, 'another legal entity');
select t.decide('LBL-00001', 1, 'accepted', (select label from t.mine));
select t.ok('ร้านแก้เองแล้วยอมรับ พิมพ์คำของร้านและไม่ถามซ้ำ', t.words(5) like 'คำของร้าน%' and t.waits('LBL-00001') is null);
select t.ok('ไทยเปลี่ยน คำแปลเดิมไม่ตามมา', not exists (select from t.mine m, drugref.translation(1, m.phrase, 'en')));
select t.warning(warning, 'inform', 144) from t.mine;
select t.refused('ร้านลดระดับคำเตือนโดยไม่บอกเหตุผล', format('insert into drugref.content_acceptance (legal_entity_id, content_id, revision_id, seen_release_id, decision, pharmacist_id, license_no, accepted_at_shop_id) values (1, %s, %s, 3, ''accepted'', 7, ''ภ.0'', 1)', t.cid('WRN-00001'), warning), 'severity is lower') from t.mine;

-- The same with row security, which hides the revisions of others from the trigger too
alter table drugref.content_revision enable row level security;
create policy own on drugref.content_revision using (legal_entity_id is null or legal_entity_id = current_setting('t.entity')::bigint);
grant usage on schema drugref, org to pharmaflow_app;
grant select, insert on all tables in schema drugref, org to pharmaflow_app;
create function t.as_shop(entity int, rev bigint) returns text language sql return format('set local t.entity = %L; set local role pharmaflow_app; insert into drugref.content_acceptance (legal_entity_id, content_id, revision_id, seen_release_id, decision, reason, pharmacist_id, license_no, accepted_at_shop_id) values (%s, %s, %s, 3, ''accepted'', ''สมมติ'', 7, ''ภ.0'', %s)', entity, entity, t.cid('LBL-00001'), rev, entity);
select t.refused('เปิดสิทธิ์รายแถวแล้ว บริษัท ข ยังใช้ฉบับของบริษัท ก ไม่ได้', t.as_shop(2, label), 'another legal entity') from t.mine;
select t.refused('ส่วนบริษัท ก ใช้ของตัวเองได้', t.as_shop(1, label) || '; reset role; do $x$ begin raise exception ''it went through''; end $x$', 'it went through') from t.mine;
alter table drugref.content_revision disable row level security;
insert into drugref.release (version) values (4);
select t.warning(t.content('WRN-00002', 'warning'), 'inform');
select t.about(t.rev('WRN-00002'), 1);
insert into drugref.ingredient (code, name_en) values ('ING-00004', 'Quillofen');
select t.warning(t.content('WRN-00003', 'warning'), 'inform');
select t.about(t.rev('WRN-00003'), t.ing('ING-00004'));
create function t.warned(f text) returns boolean language plpgsql as $$ begin update catalog.product set dosage_form = f where id = 1; return exists (select from catalog.product_content where product_id = 1 and revision_id = t.rev('WRN-00002')); end $$;
select t.ok('คำเตือนของยาที่เข้าสู่ร่างกายไม่ขึ้นกับครีม', not t.warned('cream'));
select t.ok('คำเตือนของยาที่เข้าสู่ร่างกายขึ้นกับยาเม็ด', t.warned('tablet'));
select t.ok('ไม่รู้รูปแบบ ยังเตือน', t.warned(null) and t.warned('tablet'));
select t.copy(7, 'P7');
update catalog.product set dosage_form = 'cream' where code = 'P7';
select t.ok('ยาชุดได้คำเตือนของทุกทางที่ใช้', exists (select from catalog.product_content c join catalog.product p on p.id = c.product_id where p.code = 'P7' and c.revision_id = t.rev('WRN-00002')));
select t.ok('งานค้างขึ้นเฉพาะยาที่ร้านมี', t.waits('WRN-00002') is not null and t.waits('WRN-00003') is null);

-- Two entries of the register turn out to be one ingredient
insert into drugref.ingredient (code, name_en) values ('ING-00005', 'Zorbelinum');
select t.warning(t.content('WRN-00005', 'warning'), 'stop');
select t.about(t.rev('WRN-00005'), t.ing('ING-00005'));
select t.interaction(t.content('INT-00005', 'interaction'));
select t.pair(t.rev('INT-00005'), 3, t.ing('ING-00005'));
select t.label(t.content('LBL-00005', 'label'), 'tablet|oral|ING-00002:5mg+ING-00005:10mg');
insert into drugref.label_line (revision_id, position, field, phrase_revision_id) values (t.rev('LBL-00005'), 1, 'dose', t.rev('PHR-00002'));
select t.decide('LBL-00005');
insert into catalog.product (organization_id, code, kind, kind_by, kind_at, trade_name, dosage_form, route, has_ingredient, tax_type) values (1, 'M1', 'drug', 7, now(), 'ชื่อเก่า (สมมติ)', 'tablet', 'oral', true, 'vat');
insert into catalog.product_ingredient (product_id, position, substance_name, ingredient_id, strength, strength_unit) select id, 1, 'Zorbelinum', t.ing('ING-00005'), 10, 'mg' from catalog.product where code = 'M1';
select t.confirm(id) from catalog.product where code = 'M1';
create function t.has(p text, c text) returns boolean language sql return exists (select from catalog.product_content x join catalog.product p on p.id = x.product_id where p.code = $1 and x.content_id = t.cid($2));
select t.ok('ก่อนรวม คำเตือนของสองเลขแยกกัน', not t.has('M1', 'WRN-00001') and not t.has('S2', 'WRN-00005') and not t.printable(2));
insert into drugref.release (version) values (5);
update drugref.ingredient set merged_into_id = 1, merged_release_id = t.now() where code = 'ING-00005';
select t.ok('รวมตัวยาแล้ว สินค้าที่ใช้เลขเดิมได้คำเตือนของเลขหลัก', t.has('M1', 'WRN-00001') and t.has('M1', 'INT-00001'));
select t.ok('รวมตัวยาแล้ว คำเตือนและยาตีกันของเลขเดิมถึงสินค้าที่ใช้เลขหลัก', t.has('S2', 'WRN-00005') and t.has('S2', 'INT-00005') and t.has('P1', 'WRN-00005'));
select t.ok('รวมตัวยาแล้ว รายการกลางก็ได้ครบ', t.links(4) like '%warning%' and exists (select from drugref.item_content where item_id = t.item(4) and content_id = t.cid('WRN-00005')));
select t.ok('รวมตัวยาแล้ว ฉลากที่เขียนด้วยเลขเดิมยังพบ และสินค้าเลขเดิมได้ฉลากของเลขหลัก', t.printable(2) and (select t.printable(id) from catalog.product where code = 'M1'));

-- The register gets an ingredient that a shop had typed
insert into drugref.ingredient (code, name_en) values ('ING-00006', 'สารนอกทะเบียน');
select t.ok('ตัวยาที่ร้านพิมพ์เองมีในทะเบียนแล้ว ขึ้นให้จับคู่', (select product_id = 4 and ingredient_id = t.ing('ING-00006') from catalog.ingredient_to_match));
insert into drugref.ingredient (code, organization_id, name_en) values ('SHOP-1-1', 1, 'สารของร้านสมมติ');
select t.refused('ร้านใช้เลขชุดของโครงการ', $$insert into drugref.ingredient (code, organization_id, name_en) values ('ING-00077', 1, 'สารสมมติ')$$, 'check constraint');
select t.refused('เนื้อหาของร้านใช้เลขชุดของโครงการ', $$insert into drugref.content (code, kind, legal_entity_id) values ('PHR-00077', 'phrase', 1)$$, 'check constraint');

-- ---------------------------------------------------------------- what the third review found
-- Merging two numbers: nobody may be told that a label is checked for a product that the pharmacist never saw
select t.ok('รวมตัวยาแล้ว ฉลากที่เคยตรวจกลับเป็นยังไม่ตรวจ และขึ้นงานค้าง', not t.checked(2) and t.waits('LBL-00005') is not null);
select t.decide('LBL-00005');
select t.ok('ดูใหม่แล้วขึ้นว่าตรวจแล้ว งานค้างหายไป', t.checked(2) and t.waits('LBL-00005') is null);
insert into drugref.ingredient (code, name_en) values ('ING-00010', 'Alphaq'), ('ING-00011', 'Betaq'), ('ING-00012', 'Gammaq');
select t.refused('รวมเข้ากับตัวยาที่ถูกรวมไปแล้ว', $$update drugref.ingredient set merged_into_id = t.ing('ING-00005'), merged_release_id = t.now() where code = 'ING-00012'$$, 'main ingredient');
update drugref.ingredient set merged_into_id = t.ing('ING-00011'), merged_release_id = t.now() where code = 'ING-00012';
update drugref.ingredient set merged_into_id = t.ing('ING-00010'), merged_release_id = t.now() where code = 'ING-00011';
select t.ok('รวมต่อกันสองทอด ตัวแรกย้ายตามไปตัวหลัก', (select count(*) = 2 from drugref.ingredient where merged_into_id = t.ing('ING-00010')));
select t.refused('ฉลากที่มีตัวยาไม่อยู่ในทะเบียน', $$select t.label(t.content('LBL-00090', 'label'), 'tablet|oral|ING-00001:10mg+ING-99999:5mg')$$, 'not a formula');
select t.refused('ฉลากที่เรียงตัวยาผิด จึงไม่มีวันพบ', $$select t.label(t.content('LBL-00090', 'label'), 'tablet|oral|ING-00002:5mg+ING-00001:10mg')$$, 'not a formula');
select t.ok('สูตรที่มีเลขไม่รู้จัก ไม่กลายเป็นสูตรของยาที่เหลือ', drugref.main_formula('tablet|oral|ING-00001:10mg+ING-99999:5mg') is null);
-- Kind
insert into catalog.product (organization_id, code, kind, kind_by, kind_at, trade_name, tax_type) values (1, 'K1', 'drug', 7, now(), 'ยาสมมติ', 'vat');
update catalog.product set kind = 'herbal', kind_by = 9, kind_at = now() + interval '1 s' where code = 'K1';
select t.ok('เปลี่ยนจากยาเป็นสมุนไพร เภสัชกรต้องดู', t.kind_waits('K1'));
select t.refused('คัดลอกยาแล้วบอกว่าเป็นของใช้ในบ้านโดยไม่มีคนลงชื่อ', $$insert into catalog.product (organization_id, code, item_id, item_revision_id, seen_release_id, kind, trade_name, tax_type) select 1, 'K2', id, current_revision_id, 1, 'household', 'สมมติ', 'vat' from drugref.item where id = 1$$, 'who changed the kind');
select t.refused('ยาที่บอกว่าไม่มีตัวยา', $$insert into catalog.product (organization_id, code, kind, kind_by, kind_at, trade_name, has_ingredient, tax_type) values (1, 'K3', 'drug', 7, now(), 'สมมติ', false, 'vat')$$, 'check constraint');
select t.refused('ยืนยันตัวยาครบโดยไม่มีคนลงชื่อ', $$update catalog.product set ingredients_by = null where id = 5$$, 'check constraint');
select t.refused('ยืนยันตัวยาครบทั้งที่ไม่ทราบว่ามีตัวยาหรือไม่', $$update catalog.product set has_ingredient = null where id = 5$$, 'check constraint');
-- Nothing to check with is not "checked"
insert into catalog.product (organization_id, code, kind, kind_by, kind_at, trade_name, dosage_form, route, has_ingredient, tax_type) values (1, 'C1', 'drug', 7, now(), 'สมมติ', 'tablet', 'oral', true, 'vat'), (1, 'C2', 'drug', 7, now(), 'สมมติ', 'tablet', 'oral', true, 'vat');
insert into catalog.product_ingredient (product_id, position, substance_name, ingredient_id, strength, strength_unit) select id, 1, 'ชื่ออื่นสมมติ', t.ing(case code when 'C1' then 'SHOP-1-1' else 'ING-00004' end), 5, 'mg' from catalog.product where code in ('C1', 'C2');
select t.confirm(id) from catalog.product where code in ('C1', 'C2');
create function t.state_of(c text) returns text language sql return (select check_state from catalog.product_formula f join catalog.product p on p.id = f.product_id where p.code = c);
select t.ok('ตัวยาของร้านเอง หรือตัวยาที่ฐานกลางไม่มีข้อมูลให้ตรวจ บอกว่าตรวจไม่ได้', t.state_of('C1') = 'cannot' and t.state_of('C2') = 'cannot');
insert into drugref.ingredient (code, name_en) values ('ING-00020', 'สารของร้านสมมติ');
select t.ok('ตัวยาที่ร้านเพิ่มเองมีในทะเบียนแล้ว ขึ้นให้จับคู่', (select ingredient_id = t.ing('ING-00020') from catalog.ingredient_to_match m join catalog.product p on p.id = m.product_id where p.code = 'C1'));
-- A shop makes a warning weaker
select t.refused('ร้านเขียนฉบับของตัวเองโดยไม่บอกว่าแก้จากฉบับใด', $$insert into drugref.content_revision (content_id, kind, legal_entity_id, source, created_by) values (t.cid('WRN-00001'), 'warning', 1, 'ร้าน', 7)$$, 'which revision');
create function t.weaker(why text) returns text language sql return format('insert into drugref.content_acceptance (legal_entity_id, content_id, revision_id, seen_release_id, decision, reason, pharmacist_id, license_no, accepted_at_shop_id) values (1, %s, %s, 3, ''accepted'', %L, 7, ''ภ.0'', 1)', t.cid('WRN-00001'), (select warning from t.mine), why);
select t.refused('เหตุผลที่มีแต่ช่องว่าง', t.weaker('  '), 'check constraint');
select t.warning(t.own('WRN-00002'), 'inform');
select t.refused('ร้านตัดตัวยาออกจากคำเตือนโดยไม่บอกเหตุผล', $$insert into drugref.content_acceptance (legal_entity_id, content_id, revision_id, seen_release_id, decision, pharmacist_id, license_no, accepted_at_shop_id) select 1, t.cid('WRN-00002'), max(id), 3, 'accepted', 7, 'ภ.0', 1 from drugref.content_revision where content_id = t.cid('WRN-00002')$$, 'severity is lower');
select t.warning(t.own('WRN-00005'), 'inform');
select t.about(max(id), t.ing('ING-00005')) from drugref.content_revision where content_id = t.cid('WRN-00005');
select t.refused('ร้านลดระดับโดยคงตัวยาไว้ครบ ก็ต้องบอกเหตุผล', $$insert into drugref.content_acceptance (legal_entity_id, content_id, revision_id, seen_release_id, decision, pharmacist_id, license_no, accepted_at_shop_id) select 1, t.cid('WRN-00005'), max(id), 3, 'accepted', 7, 'ภ.0', 1 from drugref.content_revision where content_id = t.cid('WRN-00005')$$, 'severity is lower');
-- Not known is not no
select t.ok('ไม่ทราบว่าเป็นนมทารกหรือทรามาดอล เป็นค่าว่าง ไม่ใช่ไม่', (select infant_formula is null and tramadol_type is null from catalog.product where id = 1));
select t.refused('ประเภทยาที่ไม่อยู่ในรายการ', $$update catalog.product set legal_class = 'ยาอันตลาย', legal_class_by = 7, legal_class_at = now() where id = 1$$, 'foreign key');
select t.refused('หน่วยบรรจุที่สะกดเอง', $$update catalog.product set content_amount = 60, content_unit = 'ML' where id = 1$$, 'check constraint');
-- Numbers
select t.ok('ตัวเลขที่เป็นรายการ ตัวเลข หรือซ้อนกัน ไม่ผ่าน', not drugref.values_ok('{"n": []}') and not drugref.values_ok('{"n": ["1"]}') and not drugref.values_ok('{"n": 1}') and not drugref.values_ok('{"n": {"a": "1"}}') and not drugref.values_ok('[]'));
select t.ok('หนึ่งพันไม่เท่ากับหนึ่งจุดศูนย์ และเศษส่วนทุกตัวถูกนับ', drugref.numbers('1,000') <> drugref.numbers('1.000') and drugref.numbers('1,000') = drugref.numbers('1000') and drugref.numbers('⅖') <> drugref.numbers('⅕') and drugref.numbers('⅖') <> '{}');
insert into drugref.phrase_translation (revision_id, lang, translated, release_id) values (t.rev('PHR-00003'), 'ja', '½', 1);
select t.refused('เลข 1 ของญี่ปุ่นที่ไม่ได้แปลว่าครั้งละ', $$update drugref.phrase_translation set translated = '1回½' where lang = 'ja'$$, 'same numbers');
-- A label that does not say for which strengths it is
select t.label(t.content('LBL-00007', 'label'), 'syrup|oral|ING-00003');
insert into drugref.label_line (revision_id, position, field, text_th) values (t.rev('LBL-00007'), 1, 'used_for', 'สมมติ');
select t.ok('ฉลากที่ไม่บอกความแรง ขึ้นให้เลือกและบอกว่าไม่รู้ความแรง ไม่เป็นดวงแรกเอง', (select not strength_known and not is_default and not checked from label.label_for_product where product_id = 3 and legal_entity_id = 1));
select t.refused('บรรทัดที่มีทั้งวลีและข้อความ', $$update drugref.label_line set text_th = 'สมมติ' where revision_id = t.rev('LBL-00005')$$, 'check constraint');
select t.refused('ข้อความฉลากที่มีช่องตัวเลขค้าง', $$update drugref.label_line set text_th = 'ครั้งละ {n}' where revision_id = t.rev('LBL-00007')$$, 'check constraint');

-- A phrase that only an old revision of the label uses
insert into drugref.release (version) select max(version) + 1 from drugref.release;
select t.decide('LBL-00001');
insert into drugref.release (version) select max(version) + 1 from drugref.release;
select t.ok('ฉบับเดิมของฉลากใช้วลีที่ฉบับปัจจุบันไม่ใช้แล้ว (ตั้งต้นของข้อถัดไป)', exists (select from drugref.label_line n join drugref.content_revision r on r.id = n.revision_id join drugref.content_revision p on p.id = n.phrase_revision_id where r.content_id = t.cid('LBL-00001') and p.content_id = t.cid('PHR-00002'))
  and not exists (select from drugref.label_line n join drugref.content_revision p on p.id = n.phrase_revision_id where n.revision_id = t.rev('LBL-00001') and p.content_id = t.cid('PHR-00002')));
insert into drugref.content_change values (t.cid('PHR-00002'), t.now(), 'text', null);
select t.ok('วลีที่มีแต่ฉบับเก่าของฉลากใช้เปลี่ยน ไม่ขึ้นงานค้างที่ฉลากนั้น', t.waits('LBL-00001') is null);
insert into drugref.content_change values (t.cid('PHR-00001'), t.now(), 'text', null);
select t.ok('วลีที่ฉบับปัจจุบันของฉลากใช้เปลี่ยน ขึ้นงานค้างที่ฉลากนั้น', t.waits('LBL-00001') is not null);
