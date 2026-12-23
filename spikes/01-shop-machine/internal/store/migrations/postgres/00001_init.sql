-- +goose Up
create table meta (key text primary key, value text not null);

create table device (
  id uuid primary key,
  code text not null unique,
  created_at timestamptz not null default now()
);
create table product (
  id int primary key,
  code text not null unique,
  name text not null,
  generic text not null,
  strength text not null,
  unit text not null,
  price_satang bigint not null check (price_satang >= 0),
  indication text not null,
  usage text not null,
  warning text not null
);
create table lot (
  id int primary key,
  product_id int not null references product,
  lot_no text not null,
  exp_date date not null
);
create table stock_balance (
  lot_id int primary key references lot,
  qty int not null check (qty >= 0)
);
create table sale (
  id uuid primary key,                       -- event id made on the sale machine
  device_id uuid not null references device,
  bill_no text not null unique,
  total_satang bigint not null,
  pay_method text not null check (pay_method in ('cash','transfer')),
  sold_at timestamptz not null,
  received_at timestamptz not null default now(),
  needs_review text
);
create table sale_line (
  sale_id uuid not null references sale,
  line_no int not null,
  product_id int not null references product,
  lot_id int not null references lot,
  qty int not null check (qty > 0),
  price_satang bigint not null,
  primary key (sale_id, line_no)
);
create table stock_movement (
  id bigint generated always as identity primary key,
  lot_id int not null references lot,
  qty_delta int not null,
  type text not null,
  sale_id uuid references sale,
  at timestamptz not null default now()
);
create table backorder (
  id bigint generated always as identity primary key,
  sale_id uuid not null references sale,
  lot_id int not null references lot,
  qty int not null check (qty > 0)
);
create table backup_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  file text, bytes bigint, ok boolean not null, message text
);

-- ข้อมูลสมมติ ไม่ใช่ยาจริง
insert into product values
 (1,'T001','ยาตัวอย่าง ก','ชื่อสามัญทดสอบ ก','500 มก.','เม็ด',200,'ใช้ทดสอบการพิมพ์','ครั้งละ 1 เม็ด วันละ 2 ครั้ง หลังอาหารเช้า–เย็น','ข้อความทดสอบ: ดื่มน้ำตามมากๆ'),
 (2,'T002','ยาตัวอย่าง ข ชนิดน้ำเชื่อมสำหรับเด็ก','ชื่อสามัญทดสอบ ข','120 มก./5 มล.','ขวด',4500,'ใช้ทดสอบการพิมพ์','ครั้งละ 5 มล. ทุก 6 ชั่วโมง เมื่อมีอาการ','ข้อความทดสอบ: เขย่าขวดก่อนใช้ เก็บในตู้เย็น ห้ามแช่แข็ง'),
 (3,'T003','ยาตัวอย่าง ค','ชื่อสามัญทดสอบ ค + ชื่อสามัญทดสอบ ง','875/125 มก.','เม็ด',1800,'ใช้ทดสอบการพิมพ์','ครั้งละ 1 เม็ด วันละ 2 ครั้ง พร้อมอาหาร ใช้ติดต่อกันจนหมด','ข้อความทดสอบ: ที่นี่ กุฏิ ปู่ ญี่ปุ่น น้ำผึ้ง ผู้ป่วยที่แพ้ให้หยุดใช้แล้วพบเภสัชกร'),
 (4,'T004','ชิ้นสุดท้าย','สินค้าทดสอบสต็อกชนกัน','-','ชิ้น',10000,'-','-','-');
insert into lot values (1,1,'A1','2027-06-30'),(2,1,'A2','2028-01-31'),(3,2,'B1','2027-09-30'),(4,3,'C1','2027-12-31'),(5,4,'Z1','2028-12-31');
insert into stock_balance values (1,300),(2,1000),(3,200),(4,1000),(5,1);
insert into stock_movement (lot_id, qty_delta, type) select lot_id, qty, 'opening' from stock_balance;
