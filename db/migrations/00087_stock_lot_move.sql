-- +goose Up
-- That somebody moved goods of a lot between what can be sold, the quarantine and what waits to be destroyed (STK-05). One row for each,
-- and it never changes: a mistake gets another one. The goods move in the same transaction, with stock.lot_move:id as the ref.
create table stock.lot_move (
  shop_id     bigint not null default org.shop() references org.shop,
  id          bigint generated always as identity,
  lot_id      bigint not null,
  event_id    uuid not null, -- the same request twice is one
  from_status text not null,
  to_status   text not null,
  qty         integer not null check (qty > 0),
  reason      text not null check (org.is_detail(reason, 200)),
  created_at  timestamptz not null default now(),
  created_by  bigint not null default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, lot_id) references stock.lot,
  constraint lot_move_once unique (shop_id, event_id),
  constraint lot_move_way check ((from_status, to_status) in (('sellable', 'quarantined'), ('quarantined', 'sellable'), ('sellable', 'to_destroy'), ('quarantined', 'to_destroy'), ('to_destroy', 'quarantined')))
);
-- After a way back to the version before, the movements still have the numbers of the rows that were here.
select setval(pg_get_serial_sequence('stock.lot_move', 'id'), max(split_part(m.ref, ':', 2)::bigint)) from stock.stock_movement m where m.ref like 'stock.lot\_move:%' having count(*) > 0;
-- Not the reason: it may name somebody, and the row keeps it.
create trigger trace after insert or update or delete on stock.lot_move for each row execute function platform.trace('lot_id', 'from_status', 'to_status', 'qty');
alter table stock.lot_move enable row level security;
create policy see on stock.lot_move for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on stock.lot_move for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (lot_id, event_id, from_status, to_status, qty, reason) on stock.lot_move to pharmaflow_app;

alter table stock.stock_movement -- to_destroy: it waits to be destroyed from now on. destroy is when it is
  drop constraint stock_movement_type_check,
  add constraint stock_movement_type_check check (type in ('receive', 'sale', 'return', 'void', 'adjust', 'count', 'quarantine_in', 'quarantine_out', 'to_destroy',
    'destroy', 'supplier_return', 'transfer_in', 'transfer_out')),
  drop constraint stock_movement_why,
  add constraint stock_movement_why check (reason is not null or type not in ('return', 'void', 'adjust', 'quarantine_in', 'quarantine_out', 'to_destroy'));

-- +goose Down
drop table stock.lot_move;
update stock.stock_movement set type = 'adjust' where type = 'to_destroy'; -- the version before does not know it
alter table stock.stock_movement
  drop constraint stock_movement_type_check,
  add constraint stock_movement_type_check check (type in ('receive', 'sale', 'return', 'void', 'adjust', 'count', 'quarantine_in', 'quarantine_out',
    'destroy', 'supplier_return', 'transfer_in', 'transfer_out')),
  drop constraint stock_movement_why,
  add constraint stock_movement_why check (reason is not null or type not in ('return', 'void', 'adjust', 'quarantine_in', 'quarantine_out'));
