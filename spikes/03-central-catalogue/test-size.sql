\o /dev/null
-- Size: 34,631 items, then a release that changes 300, ends 200 and adds 150
create table t.big as select n, 'ITM-' || lpad(n::text, 6, '0') as code,
  t.body('ยาสมมติ ' || n, 'tablet', (n % 50 + 1) || ' mg', jsonb_build_array(jsonb_build_array(t.code('ING-', n % 2300 + 1), (n % 50 + 1)::text, 'mg', null, null)), '{"units": [["กล่อง", 100]]}') as b from generate_series(1, 34781) n;
select t.put('ingredient', t.code('ING-', n), jsonb_build_object('name_en', 'Madeupin ' || n, 'name_th', null, 'aliases', '[]'::jsonb)) from generate_series(1, 2300) n;
select t.put('item', code, b) from t.big where n <= 34631;
\timing on
select drugref.apply_release(1, 'x');
\timing off
select t.put('item', code, case when n <= 300 then b || '{"trade_name": "ชื่อใหม่ (สมมติ)"}' when n <= 500 then b || '{"status": "discontinued"}' else b end) from t.big where n <= 500 or n > 34631;
\timing on
select drugref.apply_release(2, 'x');
\timing off
-- Everything again: nothing differs, so nothing may happen
select t.put('item', code, b) from t.big where n > 500;
\timing on
select drugref.apply_release(3, 'x');
\timing off
create function t.changes(v int) returns bigint[] language sql return (select array_agg(n order by change) from (select change, count(*) n from drugref.item_change c join drugref.release r on r.id = c.release_id where version = v group by 1) s);
select t.ok('ขนาดจริง: รุ่นแรกเพิ่มทุกรายการ', t.changes(1) = '{34631}');
select t.ok('ขนาดจริง: เพิ่ม 150 เลิก 200 แก้ 300', t.changes(2) = '{150,200,300}');
select t.ok('ส่งซ้ำทุกรายการโดยไม่มีอะไรต่าง ไม่เกิดฉบับใหม่', t.changes(3) is null and (select count(*) = 34631 + 300 + 150 from drugref.item_revision));
