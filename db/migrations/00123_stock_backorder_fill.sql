-- +goose Up
-- That somebody said from which lot goods came that were sold before they were received (BUY-04, from S36 on). One row for each request, and it never changes. The goods move in the
-- same transaction, with stock.backorder_fill:id in filled_by.
create table stock.backorder_fill (
  shop_id      bigint not null default org.shop() references org.shop,
  id           bigint generated always as identity,
  event_id     uuid not null, -- the same request twice is one
  backorder_id bigint not null,
  lot_id       bigint not null,
  qty          integer not null check (qty > 0), -- in the base unit
  unfit        text[] not null check (unfit <@ array['named_other_lot', 'named_lot_was_held', 'box_day_differs', 'lot_day_unknown', 'expired_before_sale', 'received_after_sale']), -- why the program did not take this lot by itself. Who chose it had seen that
  created_at   timestamptz not null default clock_timestamp(),
  created_by   bigint not null default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, backorder_id) references stock.backorder,
  foreign key (shop_id, lot_id) references stock.lot,
  constraint backorder_fill_once unique (shop_id, event_id)
);
-- After a way back to the version before, the movements still have the numbers of the rows that were here.
select setval(pg_get_serial_sequence('stock.backorder_fill', 'id'), max(split_part(m.filled_by, ':', 2)::bigint)) from stock.stock_movement m where m.filled_by like 'stock.backorder\_fill:%' having count(*) > 0;
alter table stock.backorder_fill enable row level security;
create policy see on stock.backorder_fill for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on stock.backorder_fill for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (event_id, backorder_id, lot_id, qty, unfit) on stock.backorder_fill to pharmaflow_app;

-- The list has only what still waits, however many there were.
create index backorder_that_waits on stock.backorder_left (shop_id, backorder_id) where qty > 0;

-- +goose Down
drop index stock.backorder_that_waits;
drop table stock.backorder_fill;
