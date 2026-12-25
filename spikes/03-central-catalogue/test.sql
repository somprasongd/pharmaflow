\o /dev/null
-- The shop
insert into org.organization (name) values ('เครือสมมติ');
insert into org.legal_entity (organization_id, name) values (1, 'บริษัท ก สมมติ'), (1, 'บริษัท ข สมมติ');
insert into org.shop (legal_entity_id, name) values (1, 'สาขา 1'), (2, 'สาขา 2');

-- ---------------------------------------------------------------- the first release: everything in one migration
select t.put('ingredient', c, b::jsonb) from (values ('ING-00001', '{"name_en": "Zorbelin", "name_th": null, "aliases": []}'), ('ING-00002', '{"name_en": "Mitraquo", "name_th": null, "aliases": []}'),
  ('ING-00003', '{"name_en": "Pandulex", "name_th": "แพนดูเลกซ์", "aliases": ["Pandulex sodium"]}')) x(c, b);
select t.put('item', 'ITM-00000' || n, b) from (values
  (1, t.body('ZORBA (สมมติ)', 'tablet', '10 mg', '[["ING-00001", "10", "mg", null, null]]', '{"units": [["แผง", 10], ["กล่อง", 100]], "barcodes": [["200000000011", "แผง", 10, "สมมติ", null], ["200000000028", "กล่อง", 100, "สมมติ", null]]}')),
  (2, t.body('ZORMI (สมมติ)', 'tablet', '10 mg + 5 mg', '[["ING-00002", "5", "mg", null, null], ["ING-00001", "10", "mg", null, null]]')),
  (3, t.body('PANDU (สมมติ)', 'syrup', '125 mg/5 mL', '[["ING-00003", "125", "mg", "5", "mL"]]', '{"amount": "60", "amount_unit": "mL", "units": [["กล่อง", 1]]}')),
  (4, t.body('ZORBA-X (สมมติ)', 'tablet', '10 mg', '[["ING-00001", "10", "mg", null, null]]')),
  (5, t.body('GUM (สมมติ)', 'tablet', null, '[["ING-00001", null, null, null, null]]')),
  (6, t.body('HARD (สมมติ)', 'tablet', '5 mg', '[]')),
  (7, t.body('ชุดรวม (สมมติ)', 'tablet', null, '[["ING-00001", "10", "mg", null, null], ["ING-00003", "5", "mg", null, null]]', '{"is_kit": true, "formula": null}')),
  (8, t.body('ผ้าก๊อซสมมติ', null, null, '[]', '{"kind": "medical_supply", "base_unit": "ม้วน", "has_ingredient": false}'))) x(n, b);
select t.put('phrase', 'PHR-00001', t.content('{"part": "usage", "text_th": "ข้อความสมมติ {n} หน่วย วันละ {times} ครั้ง", "translations": [["ar", "نص {times} تجريبي {n}", null, null], ["en", "Sample text {n} units, {times} times a day", null, null]]}'));
select t.put('label', 'LBL-00001', t.content('{"formula": "tablet|ING-00001:10mg", "audience": "adult", "purpose_th": "สมมติ", "lines": [[1, "PHR-00001", {"n": "½", "times": "3"}]]}'));
select t.put('warning', 'WRN-00001', t.content('{"ingredients": ["ING-00001"], "condition": "age", "disease_code": null, "min_value": null, "max_value": "12", "route": null, "severity": "caution", "message_th": "สมมติ", "advice_th": null, "phrase_id": "PHR-00001"}'));
select t.put('interaction', 'INT-00001', t.content('{"severity": "stop", "route": null, "effect_th": "สมมติ", "management_th": "สมมติ", "pairs": [["ING-00001", "ING-00003"]]}'));
insert into drugref.language values ('en', 'อังกฤษ', 'ltr'), ('ar', 'อาหรับ', 'rtl');
select drugref.apply_release(1, 'x');
create view t.now as select i.code, i.status, i.replaced_by_id, r.* from drugref.item i join drugref.item_revision r on r.id = i.current_revision_id;
select t.ok('ไฟล์เดียวได้ครบทุกชนิด', (select count(*) = 8 from drugref.item) and (select count(*) = 4 from drugref.content where current_revision_id is not null) and (select count(*) = 1 from drugref.warning_ingredient));
select t.ok('สองยี่ห้อสูตรเดียวกัน', (select count(*) = 2 and min(formula) = 'tablet|ING-00001:10mg' and max(formula) = min(formula) from t.now where code in ('ITM-000001', 'ITM-000004')));
select t.ok('ยาสูตรผสมไม่ใช้สูตรของยาเดี่ยว', (select formula = 'tablet|ING-00001:10mg+ING-00002:5mg' from t.now where code = 'ITM-000002'));
select t.ok('ไม่รู้ความแรง ไม่มีสูตร แต่รู้ตัวยา', (select formula is null and has_ingredient from t.now where code = 'ITM-000005'));
select t.ok('ยาสูตรผสมที่ไม่รู้ความแรงหนึ่งตัว ไม่ได้สูตรของตัวที่เหลือ', drugref.formula('tablet', '[["ING-00001", 10, "mg"], ["ING-00002", null, null]]') is null and drugref.formula('tablet', '[["ING-00001", 10, "mg"], [null, 5, "mg"]]') is null);
select t.ok('ไม่ทราบตัวยา กับไม่มีตัวยา เป็นคนละค่า', (select has_ingredient is null from t.now where code = 'ITM-000006') and (select has_ingredient = false from t.now where code = 'ITM-000008'));
select t.ok('ยาชุดรู้ตัวยาครบทุกตัว แต่ไม่มีสูตร จึงไม่มีฉลากของยาเดี่ยวมาปน', (select n.formula is null and n.is_kit and (select count(*) = 2 from drugref.item_ingredient g where g.item_revision_id = n.id) from t.now n where code = 'ITM-000007'));
select t.ok('หน่วยฐานหนึ่งหน่วยต่อรายการ และกล่องละหนึ่งขวดเป็นคนละหน่วยกับขวด', (select count(*) = 8 from drugref.item_unit where is_base) and (select count(*) = 2 from drugref.item_unit where item_id = t.item('000003')));
select t.refused('หน่วยฐานสองหน่วย', $$insert into drugref.item_unit (item_id, name, factor, is_base) values (t.item('000001'), 'ซอง', 1, true)$$, 'unique');

-- ---------------------------------------------------------------- the shop copies from the centre
create function t.unit(c text, f int) returns bigint language sql return (select min(id) from drugref.item_unit where item_id = t.item(c) and factor = f);
select t.refused('บาร์โค้ดกลางที่หลักตรวจสอบผิด', $$insert into drugref.item_barcode (item_unit_id, barcode, source) values (t.unit('000001', 10), '200000000012', 'x')$$, 'check constraint');
select t.refused('บาร์โค้ดกลางเดียวอยู่สองหน่วย', $$insert into drugref.item_barcode (item_unit_id, barcode, source) values (t.unit('000001', 1), '200000000011', 'x')$$, 'item_barcode_barcode_key');
select t.copy(t.item('000001'), 'P1'); select t.copy(t.item('000002'), 'P2'); select t.copy(t.item('000003'), 'P3');
select t.ok('คัดลอกชื่อ สูตร ตัวยา และหน่วยครบ', (select trade_name = 'ZORBA (สมมติ)' and formula = 'tablet|ING-00001:10mg' and (select count(*) = 3 from catalog.product_unit where product_id = 1) and (select count(*) = 1 from catalog.product_ingredient where product_id = 1) from catalog.product where id = 1));
select t.ok('บาร์โค้ดคัดลอกมาครบ อยู่ถูกหน่วย และรอยิงยืนยัน', (select count(*) = 2 and bool_and(b.confirmed_at is null) and bool_and(u.factor = case b.barcode when '200000000011' then 10 else 100 end) from catalog.product_barcode b join catalog.product_unit u on u.id = b.product_unit_id));

-- ---------------------------------------------------------------- what the shop adds stays in the shop
create table t.centre as select (select count(*) from drugref.item) items, (select count(*) from drugref.item_unit) units, (select count(*) from drugref.item_barcode) barcodes, (select count(*) from drugref.ingredient) ingredients;
insert into catalog.product (organization_id, code, kind, trade_name, tax_type) values (1, 'S1', 'drug', 'ยาพิมพ์เอง (สมมติ)', 'vat');
insert into catalog.product_ingredient (product_id, position, substance_name, ingredient_id) values (4, 1, 'Zorbelin', 1), (4, 2, 'สารที่ไม่มีในทะเบียน', null);
insert into catalog.product (organization_id, code, kind, trade_name, formula, tax_type) values (1, 'S2', 'drug', 'ZORBA นำเข้าเอง (สมมติ)', 'tablet|ING-00001:10mg', 'vat');
insert into catalog.product (organization_id, code, kind, trade_name, has_ingredient, tax_type) values (1, 'S3', 'medical_supply', 'ผ้าก๊อซสมมติ', false, 'vat');
insert into catalog.product_unit (product_id, name, factor, is_base) values (6, 'ม้วน', 1, true);
insert into catalog.product_unit (product_id, name, factor) values (1, 'ลัง', 1000);
insert into catalog.product_barcode (organization_id, product_unit_id, barcode, in_shop, confirmed_by, confirmed_at) select 1, id, 'SHOP-0001', true, 7, now() from catalog.product_unit where name = 'ม้วน';
select t.ok('ร้านเพิ่มสินค้า หน่วย และบาร์โค้ดเอง ฐานกลางไม่เปลี่ยน', (select (items, units, barcodes, ingredients) = ((select count(*) from drugref.item), (select count(*) from drugref.item_unit), (select count(*) from drugref.item_barcode), (select count(*) from drugref.ingredient)) from t.centre));
select t.refused('บาร์โค้ดที่ร้านเพิ่มเองโดยไม่ได้ยิงกล่อง', $$insert into catalog.product_barcode (organization_id, product_unit_id, barcode) values (1, 1, '200000000035')$$, 'check constraint');
update catalog.product_barcode set confirmed_by = 7, confirmed_at = now() where barcode = '200000000011';
select t.refused('บาร์โค้ดที่ยืนยันแล้วอยู่สองหน่วยในร้านเดียว', $$insert into catalog.product_barcode (organization_id, product_unit_id, barcode, confirmed_by, confirmed_at) select 1, id, '200000000011', 7, now() from catalog.product_unit where name = 'ลัง'$$, 'product_barcode_one_unit');
select t.refused('สินค้าอ้างรายการกลางที่ไม่มี', $$insert into catalog.product (organization_id, code, item_id, item_revision_id, kind, trade_name, tax_type) values (1, 'P9', 999, 1, 'drug', 'x', 'vat')$$, 'foreign key');
select t.refused('สินค้าอ้างฉบับของรายการอื่น', $$insert into catalog.product (organization_id, code, item_id, item_revision_id, kind, trade_name, tax_type) values (1, 'P9', t.item('000001'), (select id from t.now where code = 'ITM-000002'), 'drug', 'x', 'vat')$$, 'foreign key');

-- Price and stock
insert into catalog.product_price (shop_id, product_unit_id, price_type, price_satang, starts_at, created_by) values (1, 3, 'retail', 12000, '2026-01-01', 7), (1, 3, 'retail', 13000, '2026-02-01', 7), (1, 3, 'retail', 99900, now() + interval '1 day', 7);
select t.ok('ราคาปัจจุบันคือแถวล่าสุดที่เริ่มแล้ว', (select price_satang = 13000 from catalog.product_price where shop_id = 1 and product_unit_id = 3 and price_type = 'retail' and starts_at <= now() order by starts_at desc limit 1));
insert into stock.lot (shop_id, product_id) values (1, 1);
select t.ok('ล็อตที่ไม่รู้ทุนและวันหมดอายุเป็น null ไม่ใช่ 0', (select num_nulls(unit_cost, exp_date, lot_no) = 3 from stock.lot));
select t.refused('สาขา 2 อ้างล็อตของสาขา 1', $$insert into stock.stock_balance values (2, 1, 'sellable', 5)$$, 'foreign key');

-- ---------------------------------------------------------------- content
create function t.decide(code text, entity bigint, d text default 'accepted') returns void language sql as
  $$insert into drugref.content_acceptance (legal_entity_id, content_id, revision_id, decision, reason, pharmacist_id, license_no, accepted_at_shop_id)
    select $2, id, current_revision_id, $3, 'สมมติ', 7, 'ภ.0', $2 from drugref.content where code = $1$$;
select t.refused('คำแปลที่ตัวเลขหาย', $$update drugref.phrase_translation set text = 'Sample text, {times} times a day' where lang = 'en'$$, 'same numbers');
select t.ok('ยังไม่มีใครยอมรับ ไม่มีอะไรให้ใช้', not exists (select from drugref.content_in_use));
select t.decide('PHR-00001', 1); select t.decide('LBL-00001', 1);

create view t.printed as -- the label of a product in one language, with the numbers put in
  select u.legal_entity_id, p.code, l.lang, t.reviewed_at is null as unchecked, (select string_agg(coalesce(ln.numbers ->> m.mark, m.txt), '' order by m.n)
      from (select n, case when n % 2 = 0 then x end as mark, x as txt from regexp_split_to_table(regexp_replace(t.text, '\{([a-z_]+)\}', '|\1|', 'g'), '\|') with ordinality s(x, n)) m) as text
  from catalog.product p
  join drugref.label lb on lb.formula = p.formula join drugref.content_in_use u on u.revision_id = lb.revision_id
  join drugref.label_line ln on ln.revision_id = lb.revision_id
  join drugref.content_in_use pu on pu.content_id = ln.phrase_id and pu.legal_entity_id = u.legal_entity_id
  cross join drugref.language g cross join lateral (select g.code as lang) l
  join drugref.phrase_translation t on t.revision_id = pu.revision_id and t.lang = l.lang;
select t.ok('ฉลากอังกฤษใช้ตัวเลขชุดเดียวกับไทย และรู้ว่าคำแปลยังไม่ตรวจ', (select text = 'Sample text ½ units, 3 times a day' and unchecked from t.printed where code = 'P1' and lang = 'en'));
select t.ok('สินค้าที่ร้านเพิ่มเองแต่สูตรเดียวกัน ใช้ฉลากเดียวกันได้', exists (select from t.printed where code = 'S2' and lang = 'en'));
select t.ok('บริษัท ข ยังไม่ยอมรับ จึงใช้ไม่ได้', not exists (select from t.printed where legal_entity_id = 2));

create function t.hits(entity bigint, products bigint[]) returns bigint language sql return (
  with b as (select product_id, ingredient_id from catalog.product_ingredient where product_id = any (products))
  select count(distinct p.revision_id) from b x join b y on x.product_id <> y.product_id and x.ingredient_id < y.ingredient_id
    join drugref.interaction_pair p on (p.ingredient_a_id, p.ingredient_b_id) = (x.ingredient_id, y.ingredient_id) join drugref.content_in_use u on u.revision_id = p.revision_id and u.legal_entity_id = entity);
select t.ok('ยาตีกันที่ยังไม่ยอมรับ ไม่เตือน', t.hits(1, array[1, 3]) = 0);
select t.decide('INT-00001', 1);
select t.ok('ยอมรับแล้วเตือน', t.hits(1, array[1, 3]) = 1);
select t.ok('สินค้าที่ร้านพิมพ์เองและรู้ตัวยาไม่ครบ ยังเตือนจากตัวที่รู้', t.hits(1, array[4, 3]) = 1);
select t.decide('INT-00001', 1, 'taken_back');
select t.ok('ถอนการยอมรับแล้ว ไม่ใช้อีก', t.hits(1, array[1, 3]) = 0);
select t.decide('INT-00001', 1);

-- The second release: a translation is corrected and checked, a pair is added, the phrase changes later
select t.put('phrase', 'PHR-00001', t.content('{"part": "usage", "text_th": "ข้อความสมมติ {n} หน่วย วันละ {times} ครั้ง", "translations": [["ar", "نص {times} تجريبي {n}", null, null], ["en", "Better text {n} units, {times} times a day", "ผู้ตรวจสมมติ", "2027-01-31"]]}'));
select t.put('interaction', 'INT-00001', t.content('{"severity": "stop", "route": null, "effect_th": "สมมติ", "management_th": "สมมติ", "pairs": [["ING-00001", "ING-00003"], ["ING-00003", "ING-00002"]]}'));
select drugref.apply_release(2, 'x');
select t.ok('แก้คำแปลอย่างเดียว ใช้ได้ทันทีและไม่ถามเรื่องข้อความไทยซ้ำ', (select text = 'Better text ½ units, 3 times a day' and not unchecked from t.printed where code = 'P1' and lang = 'en') and not exists (select from drugref.content_to_review r join drugref.content c on c.id = r.content_id where r.legal_entity_id = 1 and c.code = 'PHR-00001'));
select t.put('phrase', 'PHR-00001', t.content('{"urgent": true, "part": "usage", "text_th": "ข้อความสมมติใหม่ {n} หน่วย วันละ {times} ครั้ง", "translations": []}'));
select drugref.apply_release(3, 'x');
create function t.rev(c text, shop boolean default false) returns bigint language sql return (select max(r.id) from drugref.content_revision r join drugref.content x on x.id = r.content_id where x.code = c and (r.legal_entity_id is not null) = shop);
select t.ok('คู่เดิมเตือนต่อ คู่ใหม่รอตรวจ', t.hits(1, array[1, 3]) = 1 and (select revision_id < t.rev('INT-00001') from drugref.content_in_use u join drugref.content c on c.id = u.content_id where c.code = 'INT-00001'));
select t.ok('งานค้างของบริษัท ก มีสองข้อที่เปลี่ยน และรู้ว่าข้อใดเร่งด่วน', (select count(*) = 2 and count(*) filter (where urgent) = 1 from drugref.content_to_review where legal_entity_id = 1 and decided_revision_id is not null));
select t.ok('ฉลากยังพิมพ์ข้อความที่ยอมรับไว้', exists (select from t.printed where text like 'Better text ½%'));

-- The shop changes the newest one to its own words
insert into drugref.content_revision (content_id, kind, legal_entity_id, base_revision_id, source, created_by) select id, kind, 1, current_revision_id, 'ร้าน', 7 from drugref.content where code = 'PHR-00001';
insert into drugref.phrase (revision_id, part, text_th) values (t.rev('PHR-00001', true), 'usage', 'คำของร้าน {n} หน่วย วันละ {times} ครั้ง');
insert into drugref.content_acceptance (legal_entity_id, content_id, revision_id, decision, pharmacist_id, license_no, accepted_at_shop_id) select 1, id, t.rev(code, true), 'accepted', 7, 'ภ.0', 1 from drugref.content where code = 'PHR-00001';
select t.ok('แก้แล้วยอมรับ ไม่ถามซ้ำ', not exists (select from drugref.content_to_review where legal_entity_id = 1 and content_id = (select id from drugref.content where code = 'PHR-00001')));
select t.ok('ไทยเปลี่ยน คำแปลเดิมใช้ไม่ได้อีก', not exists (select from t.printed));

-- ---------------------------------------------------------------- the next release changes items
update catalog.product set trade_name = 'ชื่อที่ร้านแก้ (สมมติ)' where id = 3;
create view t.shop as select (select string_agg(p::text, '' order by id) from catalog.product p) || (select string_agg(p::text, '' order by p) from catalog.product_ingredient p) || (select string_agg(p::text, '' order by id) from catalog.product_unit p) || (select string_agg(p::text, '' order by id) from catalog.product_barcode p) as everything;
create table t.before as select * from t.shop;
select t.refused('ข้ามรุ่น', $$select drugref.apply_release(5, 'x')$$, 'does not follow');
select t.refused('รุ่นเดิมซ้ำ', $$select drugref.apply_release(3, 'x')$$, 'does not follow');
select t.refused('สูตรจากเครื่องมือไม่ตรงกับฐานข้อมูล', $$select t.put('item', 'ITM-000099', t.body('x', 'tablet', '1 mg', '[["ING-00001", "1", "mg", null, null]]', '{"formula": "tablet|ING-00001:9mg"}')), drugref.apply_release(4, 'x')$$, 'different formulas');
select t.refused('อ้างตัวยาที่ไม่มี', $$select t.put('item', 'ITM-000099', t.body('x', 'tablet', null, '[["ING-99999", null, null, null, null]]')), drugref.apply_release(4, 'x')$$, 'not-null');
select t.put('item', 'ITM-00000' || n, b) from (values
  (1, t.body('ZORBA (สมมติ)', 'tablet', '20 mg', '[["ING-00001", "20", "mg", null, null]]', '{"units": [["แผง", 10], ["กล่อง", 100]], "barcodes": [["200000000011", "แผง", 10, "สมมติ", "ผิดกล่อง (สมมติ)"], ["200000000028", "กล่อง", 100, "สมมติ", null]]}')),
  (2, t.body('ZORMI (สมมติ)', 'tablet', '10 mg + 5 mg', '[["ING-00001", "10", "mg", null, null], ["ING-00002", "5", "mg", null, null]]', '{"manufacturer": "โรงงานใหม่ (สมมติ)"}')),
  (3, t.body('PANDU (สมมติ)', 'syrup', '125 mg/5 mL', '[["ING-00003", "125", "mg", "5", "mL"]]', '{"amount": "60", "amount_unit": "mL", "units": [["กล่อง", 1], ["ลัง", 12]]}')),
  (4, t.body('ZORBA-X (สมมติ)', 'tablet', '10 mg', '[["ING-00001", "10", "mg", null, null]]', '{"status": "discontinued", "replaced_by": "ITM-000009"}')),
  (7, t.body('ชุดรวม (สมมติ)', 'tablet', null, '[["ING-00003", "5", "mg", null, null], ["ING-00001", "10", "mg", null, null]]', '{"is_kit": true, "formula": null, "manufacturer": "โรงงานใหม่ (สมมติ)"}')),
  (9, t.body('ZORBA-Y (สมมติ)', 'tablet', '10 mg', '[["ING-00001", "10", "mg", null, null]]'))) x(n, b);
select drugref.apply_release(4, 'x');
create function t.change(c text, v int) returns text language sql return (select string_agg(change, ',' order by change) from drugref.item_change x join drugref.release r on r.id = x.release_id where item_id = t.item(c) and r.version = v);
select t.ok('รุ่นใหม่: ความแรงเปลี่ยน', t.change('000001', 4) = 'drug');
select t.ok('รุ่นใหม่: เปลี่ยนแค่ผู้ผลิต สลับลำดับตัวยาไม่นับว่ายาเปลี่ยน', t.change('000002', 4) = 'text' and t.change('000007', 4) = 'text');
select t.ok('รุ่นใหม่: เพิ่มแค่หน่วย ไม่เกิดฉบับใหม่ ร้านไม่ต้องตรวจ', t.change('000003', 4) is null and t.unit('000003', 12) is not null and not exists (select from catalog.product_to_review where product_id = 3));
select t.ok('รุ่นใหม่: เลิกใช้ ไม่ถูกลบ และบอกรายการแทน', t.change('000004', 4) = 'ended' and (select status = 'discontinued' and replaced_by_id = t.item('000009') from drugref.item where id = t.item('000004')));
select t.ok('รุ่นใหม่: เพิ่มรายการ', t.change('000009', 4) = 'added');
select t.ok('ข้อมูลเดิมของรายการยังอ่านได้', (select strength_text = '10 mg' from drugref.item_revision where item_id = t.item('000001') and no = 1));
select t.ok('สินค้าของร้านไม่เปลี่ยนแม้แต่ช่องเดียว', (select b.everything = s.everything from t.before b, t.shop s));
select t.ok('ร้านรู้ว่าบาร์โค้ดที่คัดลอกมาถูกถอน', (select array_agg(barcode) = '{200000000011}' from catalog.barcode_to_review));
select t.ok('สินค้าขึ้นงานค้างว่าตัวยาเปลี่ยน และอีกตัวเปลี่ยนแค่ข้อความ', (select array_agg(drug_changed order by product_id) = '{t,f}' from catalog.product_to_review));
update catalog.product p set item_revision_id = i.current_revision_id from drugref.item i where i.id = p.item_id and p.id = 1;
select t.ok('ร้านดูแล้วคงของเดิม สูตรของสินค้าไม่เปลี่ยน และงานค้างหายไป', (select formula = 'tablet|ING-00001:10mg' from catalog.product where id = 1) and not exists (select from catalog.product_to_review where product_id = 1));

-- One item comes back as it was
select t.put('item', 'ITM-000004', t.body('ZORBA-X (สมมติ)', 'tablet', '10 mg', '[["ING-00001", "10", "mg", null, null]]'));
select t.put('interaction', 'INT-00001', t.content('{"withdrawn_reason": "ข้อมูลผิด (สมมติ)", "severity": "stop", "route": null, "effect_th": "สมมติ", "management_th": "สมมติ", "pairs": [["ING-00001", "ING-00003"]]}'));
select drugref.apply_release(5, 'x');
select t.ok('กลับมาใช้ และไม่มีอะไรอื่นเปลี่ยน', (select string_agg(change, ',') = 'back' from drugref.item_change c join drugref.release r on r.id = c.release_id where r.version = 5) and (select replaced_by_id is null from drugref.item where id = t.item('000004')));
select t.ok('ตารางพักว่างหลังเสร็จ', not exists (select from drugref.incoming) and not exists (select from drugref.incoming_item));
select t.ok('โครงการถอนเนื้อหา ร้านใช้ต่อได้และเห็นเหตุผล', (select array_agg(code || withdrawn_reason) = '{INT-00001ข้อมูลผิด (สมมติ)}' from drugref.content_withdrawn where legal_entity_id = 1) and t.hits(1, array[1, 3]) = 1);
