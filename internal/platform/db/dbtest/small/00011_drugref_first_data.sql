-- +goose Up
-- Made up, for tests only. The codes of the lists are the real ones. A test that needs a label or a warning writes it itself.
insert into drugref.release (version) values (1);
insert into drugref.dosage_form (code, name_th, route, area) values ('tablet', 'ยาเม็ด', 'oral', 'systemic');
insert into drugref.strength_unit (code) values ('mg'), ('mL');
insert into drugref.unit_name (name, sort) values ('เม็ด', 1), ('แผง', 2), ('กล่อง', 3), ('ชิ้น', 4);
insert into drugref.item_category (kind, code, name_th) values ('drug', 'drug-general', 'ยาทั่วไป'), ('medical_supply', 'made-up-supply', 'ของใช้สมมติ');
insert into drugref.legal_class (code, name_th, rank) values ('general', 'ประเภทสมมติ 1', 1), ('dangerous', 'ประเภทสมมติ 2', 3);
insert into drugref.ingredient (code, name_en, name_th) values
  ('MADE-UP-1', 'Made-up A', 'ตัวยาสมมติ ก'),
  ('MADE-UP-2', 'Made-up B', 'ตัวยาสมมติ ข'),
  ('MADE-UP-3', 'Made-up C', 'ตัวยาสมมติ ค');
