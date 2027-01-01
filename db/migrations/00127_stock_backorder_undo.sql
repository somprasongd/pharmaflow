-- +goose Up
-- That somebody said that what filled a backorder was not of that lot (BUY-04, from S65 on). One row for each request, and it never changes. The goods go back in the same transaction.
create table stock.backorder_undo (
  shop_id    bigint not null default org.shop() references org.shop,
  event_id   uuid not null, -- the same request twice is one
  fill_id    bigint not null, -- the movement that filled it
  qty        integer not null check (qty > 0), -- in the base unit: all of it that no customer had brought back
  to_status  text not null check (to_status in ('sellable', 'quarantined')), -- where it went. To the quarantine by a row of stock.lot_move with the same event
  reason     text not null check (org.is_detail(reason, 200)),
  created_at timestamptz not null default now(),
  created_by bigint not null default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff,
  primary key (shop_id, fill_id), -- what was undone once is never filled by the same again
  foreign key (shop_id, fill_id) references stock.stock_movement,
  constraint backorder_undo_once unique (shop_id, event_id)
);
alter table stock.backorder_undo enable row level security;
create policy see on stock.backorder_undo for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on stock.backorder_undo for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (event_id, fill_id, qty, to_status, reason) on stock.backorder_undo to pharmaflow_app;

alter table stock.backorder_fill
  drop constraint backorder_fill_unfit_check,
  add constraint backorder_fill_unfit_check check (unfit <@ array['undone_by_hand', 'named_other_lot', 'named_lot_was_held', 'box_day_differs', 'lot_day_unknown', 'expired_before_sale', 'received_after_sale']);

-- The list goes from the newest on.
create index stock_movement_that_filled on stock.stock_movement (shop_id, id) where backorder_id is not null and type = 'sale';

-- What is undone goes back to the lot that it was of, and never more than that.
-- +goose StatementBegin
create function stock.check_undo() returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select from stock.stock_movement f where f.shop_id = new.shop_id and f.backorder_id = new.backorder_id and f.filled_by = new.filled_by and f.type = 'sale' and f.lot_id = new.lot_id and -f.qty_delta >= new.qty_delta) then
    raise exception 'lot % never had that much for backorder %', new.lot_id, new.backorder_id using errcode = 'check_violation', constraint = 'stock_movement_undoes';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger check_undo before insert on stock.stock_movement for each row when (new.type = 'void' and new.backorder_id is not null) execute function stock.check_undo();

-- +goose Down
drop trigger check_undo on stock.stock_movement;
drop function stock.check_undo();
drop index stock.stock_movement_that_filled;
drop table stock.backorder_undo;
update stock.backorder_fill set unfit = array_remove(unfit, 'undone_by_hand') where 'undone_by_hand' = any (unfit); -- the version before does not know it
alter table stock.backorder_fill
  drop constraint backorder_fill_unfit_check,
  add constraint backorder_fill_unfit_check check (unfit <@ array['named_other_lot', 'named_lot_was_held', 'box_day_differs', 'lot_day_unknown', 'expired_before_sale', 'received_after_sale']);
