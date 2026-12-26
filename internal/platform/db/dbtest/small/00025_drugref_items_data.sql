-- +goose Up
-- Made up, for tests only: a generic, a product of it with a registration and three units, and a supply.
insert into drugref.release (version) values (2);
insert into drugref.ingredient_alias (alias, ingredient_id, kind) select 'made-up a salt', id, 'salt' from drugref.ingredient where code = 'MADE-UP-1';
insert into drugref.drug_registration (registration_no, trade_name, legal_class, status, has_detail, release_id)
  select 'สมมติ 1', 'ยาสมมติ ก', 'dangerous', 'active', true, max(id) from drugref.release;
insert into drugref.registration_ingredient (registration_id, variant, position, name_text, ingredient_id)
  select r.id, 1, 1, 'Made-up A', g.id from drugref.drug_registration r, drugref.ingredient g where g.code = 'MADE-UP-1';

insert into drugref.item (code, kind, level, generic_key) values ('MADE-UP-ITEM-1', 'drug', 'generic', 'tablet|oral|MADE-UP-1:1mg');
insert into drugref.item (code, kind, level, generic_item_id, registration_id, variant)
  select 'MADE-UP-ITEM-2', 'drug', 'product', i.id, r.id, 1 from drugref.item i, drugref.drug_registration r;
insert into drugref.item (code, kind, level) values ('MADE-UP-ITEM-3', 'medical_supply', 'product');

with d (code, trade_name, name_th, generic_name, strength_text, dosage_form, route, has_ingredient, manufacturer, registration_no) as (values
  ('MADE-UP-ITEM-1', null, null, 'Made-up A', '1 mg', 'tablet', 'oral', true, null, null),
  ('MADE-UP-ITEM-2', 'ยาสมมติ ก', 'ยาสมมติ ก', 'Made-up A', '1 mg', 'tablet', 'oral', true, 'ผู้ผลิตสมมติ', 'สมมติ 1'),
  ('MADE-UP-ITEM-3', 'ของใช้สมมติ', 'ของใช้สมมติ', null, null, null, null, false, 'ผู้ผลิตสมมติ', null)
)
insert into drugref.item_revision (item_id, level, no, release_id, trade_name, name_th, generic_name, strength_text, dosage_form, route, has_ingredient, ingredients_complete, manufacturer, registration_no)
  select i.id, i.level, 1, (select max(id) from drugref.release), d.trade_name, d.name_th, d.generic_name, d.strength_text, d.dosage_form, d.route, d.has_ingredient, d.has_ingredient, d.manufacturer, d.registration_no
  from d join drugref.item i using (code) order by code;
update drugref.item i set current_revision_id = r.id from drugref.item_revision r where r.item_id = i.id;
insert into drugref.item_ingredient (item_revision_id, position, ingredient_id, strength, strength_unit)
  select r.id, 1, g.id, 1, 'mg' from drugref.item_revision r, drugref.ingredient g where r.has_ingredient and g.code = 'MADE-UP-1' order by r.id;
insert into drugref.item_unit (item_id, name, factor, is_base)
  select i.id, u.name, u.factor, u.factor = 1 from (values ('MADE-UP-ITEM-2', 'เม็ด', 1), ('MADE-UP-ITEM-2', 'แผง', 10), ('MADE-UP-ITEM-2', 'กล่อง', 100), ('MADE-UP-ITEM-3', 'ชิ้น', 1)) u (code, name, factor)
  join drugref.item i using (code) order by i.id, u.factor;
insert into drugref.item_change (item_id, release_id, change) select item_id, release_id, 'added' from drugref.item_revision;
