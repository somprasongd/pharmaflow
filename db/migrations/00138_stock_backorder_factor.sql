-- +goose Up
-- A backorder of a product that counts as another one is filled from a lot of that one (BUY-04/S49). The movement is in the base unit of the lot, and so many of those are one of what waited. It stays, also when the two are split.
alter table stock.stock_movement
  add column backorder_factor integer not null default 1,
  add constraint stock_movement_backorder_factor check (backorder_factor = 1 or backorder_factor > 1 and backorder_id is not null and qty_delta % backorder_factor = 0);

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
    update stock.backorder_left l set qty = l.qty + new.qty_delta / new.backorder_factor where l.shop_id = new.shop_id and l.backorder_id = new.backorder_id;
  end if;
  return null;
end $$;
-- +goose StatementEnd

-- +goose Down
-- Refused while something was filled from a lot that is counted in another unit: the version before would take one for one.
alter table stock.stock_movement add constraint stock_movement_one_for_one check (backorder_factor = 1);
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
alter table stock.stock_movement drop column backorder_factor;
