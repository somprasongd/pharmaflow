-- +goose Up
-- What somebody corrected about a lot after it came in (STK-11). The server may only add a row here, and stock.correct_lot
-- changes the lot from it. So no lot changes without who, when, why and what was there before.
create table stock.lot_change (
  shop_id      bigint not null default org.shop() references org.shop,
  id           bigint generated always as identity,
  lot_id       bigint not null,
  version      integer not null, -- of the lot from now on. A lot that nobody corrected has 0
  lot_no       text, -- these three are the lot from now on. Null: not known. The rules for them are those of stock.lot
  mfg_date     date,
  exp_date     date,
  old_lot_no   text, -- and these three before. Only stock.correct_lot writes them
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

-- It runs as the owner, because the server may not change these columns of stock.lot. The server cannot say which shop the
-- row is of, and row security looks at it after this: that takes back everything here when it refuses.
-- +goose StatementBegin
create function stock.correct_lot() returns trigger language plpgsql security definer set search_path = '' as $$
begin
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

alter table stock.lot_change enable row level security;
create policy see on stock.lot_change for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on stock.lot_change for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (lot_id, version, lot_no, mfg_date, exp_date, reason, created_by) on stock.lot_change to pharmaflow_app;

-- +goose Down
drop table stock.lot_change;
drop function stock.correct_lot();
drop index stock.lot_incomplete;
