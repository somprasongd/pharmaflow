-- +goose Up
-- Somebody can say that no receipt will ever bring in what a backorder waits for, and take that back (BUY-04, from S55 on). Rows are still only added, and no lot moves.
alter table stock.backorder_drop
  alter column ref drop not null, -- null: a person said so, and there is no document
  add column kind text not null default 'returned' check (kind in ('returned', 'not_coming', 'counted', 'waits_again')), -- counted is for the count of the stock (#93), which nothing writes yet
  add column undoes_id bigint, -- the row that ended what waits again, or what came back after it had ended. No receipt brings in goods of the latter, so it is no reason to keep any of one apart
  add column event_id uuid, -- the same request of a person twice is one
  add column reason text check (org.is_detail(reason, 200)), -- it may name somebody, so only who may adjust the stock and who sees the list of the owner get it
  -- What it adds to stock.backorder_left. What came back after it had ended did not wait any more.
  add column left_delta integer not null generated always as (case when kind = 'waits_again' then qty when undoes_id is not null then 0 else -qty end) stored,
  add foreign key (shop_id, undoes_id) references stock.backorder_drop,
  add constraint backorder_drop_who_and_why check (case when kind in ('not_coming', 'waits_again') then ref is null and event_id is not null and reason is not null and created_by is not null
    else ref is not null and event_id is null and reason is null end),
  add constraint backorder_drop_way check (case kind when 'waits_again' then undoes_id is not null when 'returned' then true else undoes_id is null end),
  drop constraint backorder_drop_once,
  add constraint backorder_drop_event unique (shop_id, event_id);
-- A document once, and for each end that it takes from. It is also how the rows of one backorder are found, so it has those without a document too.
create unique index backorder_drop_once on stock.backorder_drop (shop_id, backorder_id, ref, undoes_id, event_id) nulls not distinct;
create unique index backorder_drop_undone_once on stock.backorder_drop (shop_id, undoes_id) where kind = 'waits_again';

-- +goose StatementBegin
create or replace function stock.count_left() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'backorder' then
    insert into stock.backorder_left (shop_id, backorder_id, qty) values (new.shop_id, new.id, new.qty);
  elsif tg_table_name = 'backorder_drop' then
    update stock.backorder_left l set qty = l.qty + new.left_delta where l.shop_id = new.shop_id and l.backorder_id = new.backorder_id; -- also by 0: who comes second waits here
    if new.undoes_id is not null and not exists (select from stock.backorder_drop e where e.shop_id = new.shop_id and e.id = new.undoes_id and e.backorder_id = new.backorder_id and e.kind in ('not_coming', 'counted')
        and e.qty >= (select sum(d.qty) from stock.backorder_drop d where d.shop_id = e.shop_id and d.backorder_id = e.backorder_id and d.undoes_id = e.id)) then
      raise exception 'more than what ended of this backorder' using errcode = 'check_violation', constraint = 'backorder_drop_no_more_than_ended';
    end if;
  else
    update stock.backorder_left l set qty = l.qty + new.qty_delta where l.shop_id = new.shop_id and l.backorder_id = new.backorder_id;
  end if;
  return null;
end $$;
-- +goose StatementEnd

-- +goose Down
-- Refused while somebody ended a backorder: the version before would say that a customer brought it back.
alter table stock.backorder_drop alter column ref set not null;
drop index stock.backorder_drop_once, stock.backorder_drop_undone_once;
-- +goose StatementBegin
create or replace function stock.count_left() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'backorder' then
    insert into stock.backorder_left (shop_id, backorder_id, qty) values (new.shop_id, new.id, new.qty);
  elsif tg_table_name = 'backorder_drop' then
    update stock.backorder_left l set qty = l.qty - new.qty where l.shop_id = new.shop_id and l.backorder_id = new.backorder_id;
  else
    update stock.backorder_left l set qty = l.qty + new.qty_delta where l.shop_id = new.shop_id and l.backorder_id = new.backorder_id;
  end if;
  return null;
end $$;
-- +goose StatementEnd
alter table stock.backorder_drop
  drop constraint backorder_drop_who_and_why, drop constraint backorder_drop_way, drop constraint backorder_drop_event,
  drop column left_delta, drop column kind, drop column undoes_id, drop column event_id, drop column reason,
  add constraint backorder_drop_once unique (shop_id, backorder_id, ref);
