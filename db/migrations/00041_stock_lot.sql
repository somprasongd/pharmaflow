-- +goose Up
-- The lots of a shop, how many of each it has, and every movement that made it so. Quantities are in the base unit of
-- the product.

-- One line that was received makes one lot, also when its number is there already: the registers have a page for each.
create table stock.lot (
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  product_id bigint not null references catalog.product,
  lot_no     text check (org.is_detail(lot_no, 50)), -- null: not known
  mfg_date   date,
  exp_date   date, -- the last day on which it may be used. Null: not known, so it goes last
  unit_cost  numeric(20, 6) check (unit_cost >= 0), -- satang for one of the base unit. Null: not known, which is not 0
  created_at timestamptz not null default now(),
  created_by bigint references org.staff,
  updated_at timestamptz not null default now(),
  updated_by bigint references org.staff,
  primary key (shop_id, id),
  constraint lot_made_before_it_expires check (mfg_date <= exp_date),
  -- 2569 is a Buddhist year that nobody converted: such a lot would never expire
  constraint lot_made_in_christian_year check (mfg_date < '2400-01-01'),
  constraint lot_expires_in_christian_year check (exp_date < '2400-01-01')
);
create index on stock.lot (shop_id, product_id);

-- Whether the last day on which something may be used is over, by the Thai day. The only place with this rule. A day that is
-- not known is not over.
create function stock.is_expired(exp_date date) returns boolean language sql stable
  return coalesce($1 < org.today(), false);

-- What changed how many there are. Rows are only added: a mistake gets another movement. The id has no meaning for the
-- order between transactions.
create table stock.stock_movement (
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  lot_id     bigint not null,
  status     text not null check (status in ('sellable', 'quarantined', 'to_destroy')),
  qty_delta  integer not null check (qty_delta <> 0),
  type       text not null check (type in ('receive', 'sale', 'return', 'void', 'adjust', 'count', 'quarantine_in', 'quarantine_out',
    'destroy', 'supplier_return', 'transfer_in', 'transfer_out')),
  ref        text not null check (ref ~ '^[a-z_]+\.[a-z_]+:[1-9][0-9]*$'), -- the line of the document, such as sale.sale_line:17
  reason     text check (org.is_detail(reason, 200)),
  created_at timestamptz not null default now(),
  created_by bigint references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, lot_id) references stock.lot,
  unique (shop_id, ref, type, lot_id, status), -- the same request twice moves nothing twice
  constraint stock_movement_direction check (case when type in ('receive', 'return', 'transfer_in') then qty_delta > 0
    when type in ('sale', 'destroy', 'supplier_return', 'transfer_out') then qty_delta < 0 else true end),
  constraint stock_movement_why check (reason is not null or type not in ('return', 'void', 'adjust', 'quarantine_in', 'quarantine_out'))
);
create index on stock.stock_movement (shop_id, lot_id);
create unique index stock_movement_one_lot_received on stock.stock_movement (shop_id, ref) where type = 'receive';

-- The sum of the movements of each lot and status. Only stock.apply_movement writes it, so it is always that sum.
create table stock.stock_balance (
  shop_id bigint not null references org.shop,
  lot_id  bigint not null,
  status  text not null check (status in ('sellable', 'quarantined', 'to_destroy')),
  qty     integer not null constraint stock_balance_not_negative check (qty >= 0),
  primary key (shop_id, lot_id, status),
  foreign key (shop_id, lot_id) references stock.lot
);

-- It runs as the owner, because the server may not write stock.stock_balance. The row has passed the row security of
-- stock.stock_movement, so it is of the shop of this transaction.
-- +goose StatementBegin
create function stock.apply_movement() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update stock.stock_balance b set qty = b.qty + new.qty_delta where b.shop_id = new.shop_id and b.lot_id = new.lot_id and b.status = new.status;
  if not found then
    insert into stock.stock_balance (shop_id, lot_id, status, qty) values (new.shop_id, new.lot_id, new.status, new.qty_delta);
  end if;
  return null;
end $$;
-- +goose StatementEnd
create trigger apply_movement after insert on stock.stock_movement for each row execute function stock.apply_movement();
create trigger trace after update or delete on stock.lot for each row execute function platform.trace('product_id', 'lot_no', 'mfg_date', 'exp_date', 'unit_cost');

alter table stock.lot enable row level security;
alter table stock.stock_movement enable row level security;
alter table stock.stock_balance enable row level security;
create policy see on stock.lot for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on stock.lot for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on stock.lot for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on stock.stock_movement for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on stock.stock_movement for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on stock.stock_balance for select using (shop_id = any ((select org.shops())::bigint[]));
grant select, insert, update (updated_at, updated_by) on stock.lot to pharmaflow_app; -- PostgreSQL locks a row only for who may change something in it
grant select, insert on stock.stock_movement to pharmaflow_app;
grant select on stock.stock_balance to pharmaflow_app;
grant execute on function stock.is_expired(date) to pharmaflow_app;

-- +goose Down
drop table stock.stock_balance, stock.stock_movement, stock.lot;
drop function stock.apply_movement(), stock.is_expired(date);
