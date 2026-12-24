-- One plain table and one table with a partition per shop: 3 million lines, 20 shops.
\timing on
\set ON_ERROR_STOP 1
drop schema if exists sale,stock cascade; create schema sale; create schema stock;
do $$ begin if not exists(select 1 from pg_roles where rolname='pf_app') then create role pf_app login; end if; end $$;
\echo plain
create table sale.line(shop_id int not null, id bigint not null, sold_at timestamptz not null, product_id int, amount bigint);
insert into sale.line select 1+i%20, i, timestamptz '2020-01-01'+ (i/3000000.0)*interval '5 years', (i::bigint*7919)%5000, i%50000 from generate_series(1,3000000) i;
alter table sale.line add primary key(shop_id,id); create index on sale.line(shop_id,sold_at);
\echo convert to one partition per shop
create table sale.line_p(like sale.line) partition by list(shop_id);
do $$ begin for s in 1..20 loop execute format('create table sale.line_p%s partition of sale.line_p for values in (%s)',s,s); end loop; end $$;
insert into sale.line_p select * from sale.line;
alter table sale.line_p add primary key(shop_id,id); create index on sale.line_p(shop_id,sold_at);
do $$ declare t text; begin foreach t in array array['line','line_p'] loop
 execute format('alter table sale.%I enable row level security',t);
 execute format('create policy shop on sale.%I using (shop_id=current_setting(''pf.shop_id'')::int) with check (shop_id=current_setting(''pf.shop_id'')::int)',t); end loop; end $$;
grant usage on schema sale,stock to pf_app; grant select,insert on all tables in schema sale to pf_app;
vacuum analyze sale.line; vacuum analyze sale.line_p;
\timing off
select 'plain',pg_size_pretty(pg_total_relation_size('sale.line'));
create sequence if not exists public.q; grant usage on sequence public.q to pf_app;
