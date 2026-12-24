-- One transaction over every branch of a legal entity: reads them all, writes one named branch at a time.
-- Drops the schemas org, sale, finance and payroll: throwaway database only. Stops at the first wrong answer.
-- Everything after "set role" runs as the program's own role, never as the owner of the tables.
\set ON_ERROR_STOP 1
\set QUIET 1
set client_min_messages = warning;
do $$ begin if not exists(select 1 from pg_roles where rolname='pf_app') then create role pf_app login; end if; end $$;
create extension if not exists btree_gist;
drop schema if exists org,sale,finance,payroll cascade;
create schema org; create schema sale; create schema finance; create schema payroll;
-- pf.shop_ids: branches this transaction may read. pf.shop_id: the one it may write now. Not set = nothing.
create function org.entity() returns bigint language sql stable as $$ select nullif(current_setting('pf.legal_entity_id',true),'')::bigint $$;
create function org.shop() returns bigint language sql stable as $$ select nullif(current_setting('pf.shop_id',true),'')::bigint $$;
create function org.shops() returns bigint[] language sql stable as $$ select nullif(current_setting('pf.shop_ids',true),'')::bigint[] $$;

create table org.shop(id bigint primary key, legal_entity_id bigint not null, unique(legal_entity_id,id));
create table org.time_clock(shop_id bigint references org.shop, id bigint, staff_id bigint, primary key(shop_id,id));
create table sale.commission_entry(shop_id bigint references org.shop, id bigint, staff_id bigint, amount bigint, primary key(shop_id,id));
create table finance.expense(shop_id bigint references org.shop, id bigint generated always as identity, amount bigint not null, payroll_run_id bigint,
  period_start date, period_end date, reverses_id bigint, reversed_by_id bigint, primary key(shop_id,id),
  unique(shop_id,reverses_id), foreign key(shop_id,reverses_id) references finance.expense, foreign key(shop_id,reversed_by_id) references finance.expense,
  -- wages of one branch and period come from a lump sum or from payroll, never both
  constraint one_source exclude using gist(shop_id with =, (case when payroll_run_id is null then 0 else 1 end) with <>, daterange(period_start,period_end,'[]') with &&)
    where (period_start is not null and reverses_id is null and reversed_by_id is null),
  -- a range without dates means every day, so without this an ordinary expense would clash with all wages
  check((period_start is null)=(period_end is null) and (payroll_run_id is null or (period_start is not null and reverses_id is null and reversed_by_id is null))));
-- The database marks what is reversed; the program may only ask, by adding the opposite row.
create function finance.reverse() returns trigger language plpgsql security definer set search_path='' as $$
declare o finance.expense;
begin
  select * into o from finance.expense x where (x.shop_id,x.id)=(new.shop_id,new.reverses_id) for update;
  if o.payroll_run_id is not null or o.reverses_id is not null or o.reversed_by_id is not null
    or (new.amount,new.period_start,new.period_end) is distinct from (-o.amount,o.period_start,o.period_end) then
    raise exception 'not a reversal' using errcode='PF002'; end if;
  update finance.expense x set reversed_by_id=new.id where (x.shop_id,x.id)=(o.shop_id,o.id);
  return null;
end $$;
create trigger reverse after insert on finance.expense for each row when (new.reverses_id is not null) execute function finance.reverse();
-- else the program can hang it on a table of its own and feed it made-up rows
revoke execute on function finance.reverse() from public;
create table payroll.payroll_run(legal_entity_id bigint, id bigint, status text not null default 'draft', primary key(legal_entity_id,id));
create table payroll.payslip(legal_entity_id bigint, id bigint, run_id bigint not null, employment_id bigint not null, kind text not null, period_start date, period_end date,
  primary key(legal_entity_id,id), foreign key(legal_entity_id,run_id) references payroll.payroll_run,
  constraint one_slip exclude using gist(legal_entity_id with =, employment_id with =, daterange(period_start,period_end,'[]') with &&) where (kind<>'correction'));
create table payroll.payslip_shop_cost(legal_entity_id bigint, payslip_id bigint, shop_id bigint, amount bigint, primary key(legal_entity_id,payslip_id,shop_id),
  foreign key(legal_entity_id,payslip_id) references payroll.payslip, foreign key(legal_entity_id,shop_id) references org.shop(legal_entity_id,id));
create table payroll.payroll_settlement(legal_entity_id bigint, payslip_id bigint not null, shop_id bigint, commission_entry_id bigint, advance_id bigint unique,
  -- without this an empty shop_id switches off both the key and the unique rule
  check(num_nonnulls(commission_entry_id,advance_id)=1 and (commission_entry_id is null)=(shop_id is null)),
  foreign key(legal_entity_id,payslip_id) references payroll.payslip, foreign key(legal_entity_id,shop_id) references org.shop(legal_entity_id,id),
  foreign key(shop_id,commission_entry_id) references sale.commission_entry, unique(shop_id,commission_entry_id));

create function payroll.refuse_if_closed(entity bigint, run bigint) returns void language plpgsql as $$
declare now_is text;
begin
  -- for share waits for a close that is under way, then sees its result
  select x.status into now_is from payroll.payroll_run x where (x.legal_entity_id,x.id)=(entity,run) for share;
  if now_is='closed' then raise exception 'closed' using errcode='PF001'; end if;
end $$;
create function payroll.closed_stays_closed() returns trigger language plpgsql as $$
declare r record;
begin
  if tg_table_name='payroll_run' then
    if tg_op<>'INSERT' and old.status='closed' then raise exception 'closed' using errcode='PF001'; end if;
  else
    -- both the row that was and the row that will be: else a line is moved to a draft run and changed there
    for r in select * from (values (case when tg_op<>'INSERT' then to_jsonb(old) end),(case when tg_op<>'DELETE' then to_jsonb(new) end)) v(j) where j is not null loop
      if tg_table_name='payslip' then perform payroll.refuse_if_closed((r.j->>'legal_entity_id')::bigint,(r.j->>'run_id')::bigint);
      else perform payroll.refuse_if_closed(s.legal_entity_id,s.run_id) from payroll.payslip s where (s.legal_entity_id,s.id)=((r.j->>'legal_entity_id')::bigint,(r.j->>'payslip_id')::bigint); end if;
    end loop;
  end if;
  if tg_op='DELETE' then return old; end if; return new;
end $$;
do $$ declare t text; begin
  foreach t in array array['org.time_clock','sale.commission_entry','finance.expense'] loop
    execute format('alter table %s enable row level security',t);
    execute format('create policy see on %s for select using (shop_id = any((select org.shops())::bigint[]))',t);
    execute format('create policy add on %s for insert with check (shop_id = org.shop() and shop_id = any((select org.shops())::bigint[]))',t);
    execute format('create policy change on %s for update using (shop_id = org.shop() and shop_id = any((select org.shops())::bigint[]))',t);
  end loop;
  foreach t in array array['payroll_run','payslip','payslip_shop_cost','payroll_settlement'] loop
    execute format('alter table payroll.%s enable row level security',t);
    execute format('create policy employer on payroll.%s using (legal_entity_id=org.entity())',t);
    execute format('create trigger closed before insert or update or delete on payroll.%s for each row execute function payroll.closed_stays_closed()',t);
  end loop; end $$;
grant usage on schema org,sale,finance,payroll to pf_app;
grant select on org.shop to pf_app; grant select,insert,update on org.time_clock,sale.commission_entry to pf_app;
grant select, insert(shop_id,amount,payroll_run_id,period_start,period_end,reverses_id) on finance.expense to pf_app;
grant select,insert,update,delete on all tables in schema payroll to pf_app;
insert into org.shop values(11,1),(12,1),(21,2);
insert into org.time_clock values(11,1,7),(12,1,7),(21,1,8);
insert into sale.commission_entry values(11,1,7,100),(12,1,7,50),(21,1,8,999);

create function org.is(what text, q text, want bigint) returns text language plpgsql as $$
declare got bigint; begin execute q into got; if got is distinct from want then raise exception '% : got %, want %',what,got,want; end if; return 'ok  '||what; end $$;
create function org.refused(what text, q text, state text) returns text language plpgsql as $$
begin begin execute q; exception when others then if sqlstate=state then return 'ok  refused: '||what; end if; raise; end; raise exception '% : was accepted',what; end $$;

\pset tuples_only on
set role pf_app;
select org.is('no scope set sees nothing','select count(*) from org.time_clock',0);
-- ordinary transaction: one branch
set pf.legal_entity_id='1'; set pf.shop_id='11'; set pf.shop_ids='{11}';
select org.is('a branch sees its own clock only','select count(*) from org.time_clock',1);
select org.refused('a branch writes for another branch','insert into finance.expense(shop_id,amount) values(12,1)','42501');
-- the transaction of the entity
set pf.shop_id=''; set pf.shop_ids='{11,12}';
select org.is('the entity sees both branches, not the other company','select count(*) from org.time_clock',2);
select org.is('and all of its commission','select sum(amount)::bigint from sale.commission_entry',150);
select org.refused('writes for a branch without naming it','insert into finance.expense(shop_id,amount) values(11,1)','42501');
insert into payroll.payroll_run values(1,1);
insert into payroll.payslip values(1,1,1,70,'monthly','2027-01-01','2027-01-31');
insert into payroll.payslip_shop_cost values(1,1,11,600),(1,1,12,400);
select org.refused('cost on a branch of another company','insert into payroll.payslip_shop_cost values(1,1,21,1)','23503');
select org.refused('a slip in the name of another company',$$insert into payroll.payroll_run values(2,9)$$,'42501');
insert into payroll.payroll_settlement values(1,1,11,1),(1,1,12,1);
select org.refused('a commission without its branch','insert into payroll.payroll_settlement values(1,1,null,1)','23514');
select org.refused('the same commission paid twice','insert into payroll.payroll_settlement values(1,1,11,1)','23505');
select org.is('locking a branch row without naming the branch finds nothing, silently','with x as (select 1 from sale.commission_entry for update) select count(*) from x',0);
set pf.shop_id='21';
select org.refused('names a branch outside the entity','insert into finance.expense(shop_id,amount) values(21,1)','42501');
-- close, first try: the second branch already has a lump sum for part of the period
reset role; insert into finance.expense(shop_id,amount,period_start,period_end) values(12,9,'2027-01-20','2027-02-19'); set role pf_app;
begin; set local pf.shop_id='11'; insert into finance.expense(shop_id,amount,payroll_run_id,period_start,period_end) values(11,600,1,'2027-01-01','2027-01-31');
set local pf.shop_id='12';
select org.refused('payroll on top of a lump sum',$$insert into finance.expense(shop_id,amount,payroll_run_id,period_start,period_end) values(12,400,1,'2027-01-01','2027-01-31')$$,'23P01');
rollback;
select org.is('nothing is left of the failed close','select count(*) from finance.expense where payroll_run_id=1',0);
-- the lump sum was a mistake: it is reversed, not deleted, and then no longer in the way
set pf.shop_id='12';
select org.refused('reversing another amount','insert into finance.expense(shop_id,amount,period_start,period_end,reverses_id) select shop_id,-1,period_start,period_end,id from finance.expense where shop_id=12','PF002');
select org.refused('reversing for other days','insert into finance.expense(shop_id,amount,period_start,period_end,reverses_id) select shop_id,-amount,period_start,period_end+1,id from finance.expense where shop_id=12','PF002');
select org.refused('reversing what is not there',$$insert into finance.expense(shop_id,amount,period_start,period_end,reverses_id) values(12,5,'2027-01-01','2027-01-31',999)$$,'23503');
create temp table fake(like finance.expense);
select org.refused('borrowing the reversal function for another table','create trigger t after insert on fake for each row execute function finance.reverse()','42501');
select org.refused('marking an expense as reversed by hand','insert into finance.expense(shop_id,amount,reversed_by_id) values(12,5,1)','42501');
insert into finance.expense(shop_id,amount,period_start,period_end,reverses_id) select shop_id,-amount,period_start,period_end,id from finance.expense where shop_id=12;
select org.refused('reversing twice','insert into finance.expense(shop_id,amount,period_start,period_end,reverses_id) select shop_id,-amount,period_start,period_end,id from finance.expense where shop_id=12 and reverses_id is null','23505');
select org.refused('reversing a reversal','insert into finance.expense(shop_id,amount,period_start,period_end,reverses_id) select shop_id,-amount,period_start,period_end,id from finance.expense where shop_id=12 and reverses_id is not null','PF002');
select org.is('the mistake and its reversal cancel out','select sum(amount)::bigint from finance.expense',0);
set pf.shop_id='';
begin; set local pf.shop_id='11'; insert into finance.expense(shop_id,amount,payroll_run_id,period_start,period_end) values(11,600,1,'2027-01-01','2027-01-31');
set local pf.shop_id='12'; insert into finance.expense(shop_id,amount,payroll_run_id,period_start,period_end) values(12,400,1,'2027-01-01','2027-01-31');
update payroll.payroll_run set status='closed' where id=1; commit;
select org.is('both branches have their cost','select sum(amount)::bigint from finance.expense',1000);
set pf.shop_id='11';
select org.refused('reversing the cost of a closed run','insert into finance.expense(shop_id,amount,period_start,period_end,reverses_id) select shop_id,-amount,period_start,period_end,id from finance.expense where shop_id=11 and payroll_run_id=1','PF002');
select org.is('changing a row of a branch not named','with u as (update org.time_clock set staff_id=1 where shop_id=12 returning 1) select count(*) from u',0);
select org.refused('moving a row to a branch not named','update org.time_clock set shop_id=12,id=9 where shop_id=11','42501');
set pf.shop_id='12';
select org.refused('a lump sum on top of payroll',$$insert into finance.expense(shop_id,amount,period_start,period_end) values(12,1,'2027-01-31','2027-02-27')$$,'23P01');
select org.is('a lump sum after it',$$insert into finance.expense(shop_id,amount,period_start,period_end) values(12,1,'2027-02-01','2027-02-28') returning 1$$,1);
select org.is('two lump sums in one month',$$insert into finance.expense(shop_id,amount,period_start,period_end) values(12,1,'2027-02-01','2027-02-28') returning 1$$,1);
select org.is('an ordinary expense has no period',$$insert into finance.expense(shop_id,amount) values(12,1) returning 1$$,1);
set pf.shop_id='';
select org.refused('changing a closed slip','update payroll.payslip set employment_id=71 where id=1','PF001');
select org.refused('adding a line to a closed slip','insert into payroll.payslip_shop_cost values(1,1,11,1)','PF001');
select org.refused('deleting from a closed slip','delete from payroll.payroll_settlement where payslip_id=1','PF001');
select org.refused('opening a closed run again',$$update payroll.payroll_run set status='draft' where id=1$$,'PF001');
insert into payroll.payroll_run values(1,2); insert into payroll.payslip values(1,9,2,99,'monthly','2027-01-01','2027-01-31');
select org.refused('moving a closed slip to a draft run','update payroll.payslip set run_id=2 where id=1','PF001');
select org.refused('moving a cost line to a draft slip','update payroll.payslip_shop_cost set payslip_id=9 where payslip_id=1 and shop_id=11','PF001');
select org.refused('moving a settled commission to a draft slip','update payroll.payroll_settlement set payslip_id=9 where payslip_id=1','PF001');
select org.refused('a leaver slip over days already paid',$$insert into payroll.payslip values(1,2,2,70,'leaver','2027-01-31','2027-02-10')$$,'23P01');
select org.is('a leaver slip for the days after',$$insert into payroll.payslip values(1,3,2,70,'leaver','2027-02-01','2027-02-10') returning 1$$,1);
select org.is('a correction may overlap',$$insert into payroll.payslip values(1,4,2,70,'correction','2027-01-01','2027-01-31') returning 1$$,1);
