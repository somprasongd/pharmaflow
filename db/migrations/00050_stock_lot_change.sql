-- +goose Up
-- What somebody corrected about a lot after it came in (STK-11). The server may only add a row here, and stock.correct_lot
-- changes the lot from it. So no lot changes without who, when, why and what was there before.
create table stock.lot_change (
  shop_id      bigint not null default org.shop() references org.shop,
  id           bigint generated always as identity,
  lot_id       bigint not null,
  version      integer not null, -- of the lot from now on. A lot that nobody corrected has 0
  lot_no       text, -- these three are the lot from now on. Null: not known. Their rules are in stock.correct_lot
  mfg_date     date,
  exp_date     date,
  old_lot_no   text, -- and these three before. Only stock.correct_lot writes them, and who it was
  old_mfg_date date,
  old_exp_date date,
  reason       text not null check (org.is_detail(reason, 200)),
  created_at   timestamptz not null default now(),
  created_by   bigint not null references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, lot_id) references stock.lot,
  constraint lot_change_in_turn unique (shop_id, lot_id, version),
  constraint lot_change_of_something check ((lot_no, mfg_date, exp_date) is distinct from (old_lot_no, old_mfg_date, old_exp_date))
);
create index lot_incomplete on stock.lot (shop_id) where lot_no is null or exp_date is null; -- for the pending work

-- The days that a receipt refuses. Not valid: a lot that has one already stays, until somebody corrects it.
alter table stock.lot
  add constraint lot_made_from_2000 check (mfg_date >= '2000-01-01') not valid,
  add constraint lot_expires_from_2000 check (exp_date >= '2000-01-01') not valid;

-- It runs as the owner, because the server may not change these columns of stock.lot. The server cannot say which shop the
-- row is of, and row security looks at it after this: that takes back everything here when it refuses. It asks the rules of
-- stock.lot itself: what a table refuses while the owner writes, PostgreSQL tells its log with the whole row, and so the cost.
-- +goose StatementBegin
create function stock.correct_lot() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  broken pg_catalog.text := case
    when not org.is_detail(new.lot_no, 50) then 'lot_change_number'
    when new.mfg_date > new.exp_date then 'lot_change_made_before_it_expires'
    when new.mfg_date < '2000-01-01' or new.mfg_date >= '2400-01-01' then 'lot_change_made_from_2000'
    when new.exp_date < '2000-01-01' or new.exp_date >= '2400-01-01' then 'lot_change_expires_from_2000' end;
begin
  if broken is not null then
    raise exception 'no lot has such a number or day' using errcode = 'check_violation', constraint = broken;
  end if;
  new.created_by := nullif(current_setting('pf.staff_id', true), '')::pg_catalog.int8;
  select l.lot_no, l.mfg_date, l.exp_date into new.old_lot_no, new.old_mfg_date, new.old_exp_date
    from stock.lot l where l.shop_id = new.shop_id and l.id = new.lot_id for no key update;
  if new.version <> (select coalesce(max(c.version), 0) + 1 from stock.lot_change c where c.shop_id = new.shop_id and c.lot_id = new.lot_id) then
    raise exception 'somebody corrected this lot first' using errcode = 'restrict_violation', constraint = 'lot_change_in_turn';
  end if;
  update stock.lot l set lot_no = new.lot_no, mfg_date = new.mfg_date, exp_date = new.exp_date, updated_at = now(), updated_by = new.created_by
    where l.shop_id = new.shop_id and l.id = new.lot_id;
  return new;
end $$;
-- +goose StatementEnd
create trigger correct_lot before insert on stock.lot_change for each row execute function stock.correct_lot();
create trigger trace after update or delete on stock.lot_change for each row
  execute function platform.trace('lot_id', 'lot_no', 'mfg_date', 'exp_date', 'old_lot_no', 'old_mfg_date', 'old_exp_date');

alter table stock.lot_change enable row level security;
create policy see on stock.lot_change for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on stock.lot_change for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (lot_id, version, lot_no, mfg_date, exp_date, reason) on stock.lot_change to pharmaflow_app;

-- +goose Down
drop table stock.lot_change;
drop function stock.correct_lot();
drop index stock.lot_incomplete;
alter table stock.lot drop constraint lot_made_from_2000, drop constraint lot_expires_from_2000;
