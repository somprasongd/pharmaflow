-- ADR 0028: branches of one legal entity share a customer, other entities see it only by consent.
-- Drops the schemas org, customer, stock and sale: throwaway database only. Stops at the first wrong answer.
-- Everything after "set role" runs as the program's own role, never as the owner of the tables.
\set ON_ERROR_STOP 1
\set QUIET 1
set client_min_messages = warning;
do $$ begin if not exists(select 1 from pg_roles where rolname='pf_app') then create role pf_app login; end if; end $$;
drop schema if exists org,customer,stock,sale cascade;
create schema org; create schema customer; create schema stock; create schema sale;
create function org.entity() returns bigint language sql stable as $$ select current_setting('pf.legal_entity_id')::bigint $$;

create table org.legal_entity(id bigint primary key, name text);
create table org.shop(id bigint primary key, legal_entity_id bigint not null references org.legal_entity, unique(legal_entity_id,id));
create table customer.customer(id bigint generated always as identity primary key, legal_entity_id bigint not null references org.legal_entity,
  name text, phone text, unique(legal_entity_id,id), unique(legal_entity_id,phone));
-- One row per entity that may use the file, the keeper included. Revoked, never deleted: bills point here.
-- The keeper is written on the row, so only the keeper can give access and the policies need no look at customer.
create table customer.customer_access(legal_entity_id bigint references org.legal_entity, customer_id bigint, owner_entity_id bigint not null,
  consent_id bigint, revoked_at timestamptz, primary key(legal_entity_id,customer_id),
  foreign key(owner_entity_id,customer_id) references customer.customer(legal_entity_id,id),
  check(legal_entity_id=owner_entity_id or consent_id is not null));
create table customer.customer_allergy(id bigint generated always as identity primary key, customer_id bigint not null references customer.customer, ingredient text);
create table sale.sale(shop_id bigint, id bigint, legal_entity_id bigint not null, customer_id bigint, primary key(shop_id,id),
  foreign key(legal_entity_id,shop_id) references org.shop(legal_entity_id,id),
  foreign key(legal_entity_id,customer_id) references customer.customer_access);
create table stock.transfer(id bigint primary key, legal_entity_id bigint not null, from_shop_id bigint not null, to_shop_id bigint not null, check(from_shop_id<>to_shop_id),
  foreign key(legal_entity_id,from_shop_id) references org.shop(legal_entity_id,id),
  foreign key(legal_entity_id,to_shop_id) references org.shop(legal_entity_id,id));

alter table customer.customer enable row level security;
create policy keeper on customer.customer using (legal_entity_id=org.entity());
create policy allowed on customer.customer for select using (exists(select 1 from customer.customer_access x where x.customer_id=customer.id and x.legal_entity_id=org.entity() and x.revoked_at is null));
alter table customer.customer_access enable row level security;
create policy keeper on customer.customer_access using (owner_entity_id=org.entity());
create policy allowed on customer.customer_access for select using (legal_entity_id=org.entity());
-- Every table under customer: read whatever file you may read, write only in a file you keep.
alter table customer.customer_allergy enable row level security;
create policy keeper on customer.customer_allergy using (exists(select 1 from customer.customer c where c.id=customer_id and c.legal_entity_id=org.entity()));
create policy allowed on customer.customer_allergy for select using (exists(select 1 from customer.customer c where c.id=customer_id));
alter table sale.sale enable row level security;
create policy shop on sale.sale using (shop_id=current_setting('pf.shop_id')::bigint);
grant usage on schema org,customer,stock,sale to pf_app;
grant select on all tables in schema org to pf_app; grant select,insert,update on all tables in schema customer,stock,sale to pf_app;
insert into org.legal_entity values(1,'A'),(2,'B'); insert into org.shop values(11,1),(12,1),(21,2);

create function org.is(what text, q text, want bigint) returns text language plpgsql as $$
declare got bigint; begin execute q into got; if got is distinct from want then raise exception '% : got %, want %',what,got,want; end if; return 'ok  '||what; end $$;
create function org.refused(what text, q text, state text) returns text language plpgsql as $$
begin begin execute q; exception when others then if sqlstate=state then return 'ok  refused: '||what; end if; raise; end; raise exception '% : was accepted',what; end $$;

\pset tuples_only on
set role pf_app;
set pf.legal_entity_id='1'; set pf.shop_id='11';
select org.is('A creates a customer', $$insert into customer.customer(legal_entity_id,name,phone) values(1,'x','0800000000') returning id$$, 1);
insert into customer.customer_access values(1,1,1); insert into customer.customer_allergy(customer_id,ingredient) values(1,'y');
set pf.shop_id='12';
select org.is('another branch of A sees the allergy','select count(*) from customer.customer_allergy',1);
select org.is('another branch of A bills the customer','insert into sale.sale values(12,1,1,1) returning id',1);

set pf.legal_entity_id='2'; set pf.shop_id='21';
select org.is('B sees no customer','select count(*) from customer.customer',0);
select org.is('B sees no allergy','select count(*) from customer.customer_allergy',0);
select org.is('B sees no access row','select count(*) from customer.customer_access',0);
select org.refused('B gives itself access as keeper','insert into customer.customer_access values(2,1,2)','23503');
select org.refused('B gives itself access in the name of A','insert into customer.customer_access values(2,1,1,9)','42501');
select org.refused('B bills a customer of A','insert into sale.sale values(21,1,2,1)','23503');
select org.refused('B bills as if it were A','insert into sale.sale values(21,1,1,1)','23503');
select org.refused('B adds an allergy to a file of A',$$insert into customer.customer_allergy(customer_id,ingredient) values(1,'z')$$,'42501');
select org.is('the same phone number is free for B',$$insert into customer.customer(legal_entity_id,name,phone) values(2,'x','0800000000') returning 1$$,1);

set pf.legal_entity_id='1';
select org.refused('A gives access without a consent','insert into customer.customer_access values(2,1,1)','23514');
insert into customer.customer_access values(2,1,1,9);
set pf.legal_entity_id='2';
select org.is('after consent B sees the allergy','select count(*) from customer.customer_allergy',1);
select org.refused('B still cannot write in the file',$$insert into customer.customer_allergy(customer_id,ingredient) values(1,'z')$$,'42501');
select org.is('B bills the customer','insert into sale.sale values(21,2,2,1) returning id',2);
set pf.legal_entity_id='1';
select org.is('A sees and withdraws the access it gave','with u as (update customer.customer_access set revoked_at=now() where legal_entity_id=2 returning 1) select count(*) from u',1);
set pf.legal_entity_id='2';
select org.is('B sees only its own customer','select count(*) from customer.customer',1);
select org.is('B sees no allergy again','select count(*) from customer.customer_allergy',0);
select org.is('B cannot restore the access','with u as (update customer.customer_access set revoked_at=null where customer_id=1 returning 1) select count(*) from u',0);
select org.is('B keeps its bill','select count(*) from sale.sale',1);
select org.is('a bill already sold offline is still saved','insert into sale.sale values(21,3,2,1) returning id',3);

select org.refused('a transfer note between two entities','insert into stock.transfer values(1,1,11,21)','23503');
select org.is('a transfer note inside one entity','insert into stock.transfer values(2,1,11,12) returning id',2);

-- Why the phone number is unique per entity: unique across the group, the error tells B that A has this customer.
reset role; create unique index on customer.customer(phone) where phone like '09%'; set role pf_app;
set pf.legal_entity_id='1'; insert into customer.customer(legal_entity_id,phone) values(1,'0900000000');
set pf.legal_entity_id='2';
select org.refused('a number unique across the group (this error is the leak)',$$insert into customer.customer(legal_entity_id,phone) values(2,'0900000000')$$,'23505');
