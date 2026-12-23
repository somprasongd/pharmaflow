-- +goose Up
create table meta (key text primary key, value text not null) strict;

create table device (
  id text primary key,
  code text not null unique,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z','now'))
) strict;
create table product (
  id integer primary key,
  code text not null unique,
  name text not null,
  generic text not null,
  strength text not null,
  unit text not null,
  price_satang integer not null check (price_satang >= 0),
  indication text not null,
  usage text not null,
  warning text not null
) strict;
create table lot (
  id integer primary key,
  product_id integer not null references product,
  lot_no text not null,
  exp_date text not null
) strict;
create table stock_balance (
  lot_id integer primary key references lot,
  qty integer not null check (qty >= 0)
) strict;
create table sale (
  id text primary key,                       -- event id made on the sale machine
  device_id text not null references device,
  bill_no text not null unique,
  total_satang integer not null,
  pay_method text not null check (pay_method in ('cash','transfer')),
  sold_at text not null,
  received_at text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z','now')),
  needs_review text
) strict;
create table sale_line (
  sale_id text not null references sale,
  line_no integer not null,
  product_id integer not null references product,
  lot_id integer not null references lot,
  qty integer not null check (qty > 0),
  price_satang integer not null,
  primary key (sale_id, line_no)
) strict;
create table stock_movement (
  id integer primary key,
  lot_id integer not null references lot,
  qty_delta integer not null,
  type text not null,
  sale_id text references sale,
  at text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z','now'))
) strict;
create table backorder (
  id integer primary key,
  sale_id text not null references sale,
  lot_id integer not null references lot,
  qty integer not null check (qty > 0)
) strict;
create table backup_log (
  id integer primary key,
  at text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z','now')),
  file text, bytes integer, ok integer not null, message text
) strict;

-- ข้อมูลสมมติ ไม่ใช่ยาจริง
insert into product values
 (1,'T001','ยาตัวอย่าง ก','ชื่อสามัญทดสอบ ก','500 มก.','เม็ด',200,'ใช้ทดสอบการพิมพ์','ครั้งละ 1 เม็ด วันละ 2 ครั้ง หลังอาหารเช้า–เย็น','ข้อความทดสอบ: ดื่มน้ำตามมากๆ'),
 (2,'T002','ยาตัวอย่าง ข ชนิดน้ำเชื่อมสำหรับเด็ก','ชื่อสามัญทดสอบ ข','120 มก./5 มล.','ขวด',4500,'ใช้ทดสอบการพิมพ์','ครั้งละ 5 มล. ทุก 6 ชั่วโมง เมื่อมีอาการ','ข้อความทดสอบ: เขย่าขวดก่อนใช้ เก็บในตู้เย็น ห้ามแช่แข็ง'),
 (3,'T003','ยาตัวอย่าง ค','ชื่อสามัญทดสอบ ค + ชื่อสามัญทดสอบ ง','875/125 มก.','เม็ด',1800,'ใช้ทดสอบการพิมพ์','ครั้งละ 1 เม็ด วันละ 2 ครั้ง พร้อมอาหาร ใช้ติดต่อกันจนหมด','ข้อความทดสอบ: ที่นี่ กุฏิ ปู่ ญี่ปุ่น น้ำผึ้ง ผู้ป่วยที่แพ้ให้หยุดใช้แล้วพบเภสัชกร'),
 (4,'T004','ชิ้นสุดท้าย','สินค้าทดสอบสต็อกชนกัน','-','ชิ้น',10000,'-','-','-');
insert into lot values (1,1,'A1','2027-06-30'),(2,1,'A2','2028-01-31'),(3,2,'B1','2027-09-30'),(4,3,'C1','2027-12-31'),(5,4,'Z1','2028-12-31');
insert into stock_balance values (1,300),(2,1000),(3,200),(4,1000),(5,1);
insert into stock_movement (lot_id, qty_delta, type) select lot_id, qty, 'opening' from stock_balance;
