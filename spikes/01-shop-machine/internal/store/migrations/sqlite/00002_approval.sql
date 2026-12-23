-- +goose Up
create table staff (
  id int primary key,
  name text not null,
  role text not null
);
-- Old PINs stay: a bill approved offline before a change must still be checked against the PIN of that day.
create table staff_pin (
  staff_id int not null references staff,
  valid_from text not null,
  hash text not null,
  salt text not null,       -- for hint only
  hint int not null,        -- 8 bits for the counters: enough to catch a typing error, useless for finding the PIN
  primary key (staff_id, valid_from)
);
alter table product add column needs_rx integer not null default 0;
alter table sale add column approved_by int references staff;
alter table sale add column approval text;
insert into staff values (1,'ภก. ตัวอย่าง ทดสอบ','pharmacist'),(2,'ภญ. สมมติ ทดสอบ','pharmacist');
insert into product values (5,'T005','ยาตัวอย่าง จ (เภสัชกรอนุมัติ)','ชื่อสามัญทดสอบ จ','10 มก.','เม็ด',500,'ใช้ทดสอบการอนุมัติ','ครั้งละ 1 เม็ด ก่อนนอน','ข้อความทดสอบ',1);
insert into lot values (6,5,'E1','2028-06-30');
insert into stock_balance values (6,500);
insert into stock_movement (lot_id, qty_delta, type, at) values (6,500,'opening', '2026-01-01T00:00:00.000000Z');
