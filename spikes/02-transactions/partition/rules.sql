-- What a partitioned table asks for, and what a foreign key lets through. Run after setup.sql.
-- 1. A unique key without shop_id is refused.
create table sale.bad(shop_id int, event_id uuid unique) partition by list(shop_id);
-- 2. A new shop needs a new partition, which the program's own role cannot make even when it may
--    create tables in the schema, because it does not own the parent.
begin; grant create on schema sale to pf_app; set local role pf_app;
create table sale.line_p21 partition of sale.line_p for values in (21); rollback;
-- 3. A foreign key does not ask row security.
create table stock.lot(shop_id int not null, id bigint not null unique, primary key(shop_id,id));
create table sale.l1(shop_id int, lot_id bigint references stock.lot(id));
create table sale.l2(shop_id int, lot_id bigint, foreign key(shop_id,lot_id) references stock.lot(shop_id,id));
alter table stock.lot enable row level security; create policy s on stock.lot using (shop_id=current_setting('pf.shop_id')::int);
grant select on stock.lot to pf_app; grant insert,select on sale.l1,sale.l2 to pf_app;
insert into stock.lot values(1,100);
set pf.shop_id='2'; set role pf_app;
select 'shop 2 sees lots', count(*) from stock.lot;
\echo key without shop_id: shop 2 points at the lot of shop 1
insert into sale.l1 values(2,100) returning 'ACCEPTED';
\echo key with shop_id
insert into sale.l2 values(2,100) returning 'ACCEPTED';
