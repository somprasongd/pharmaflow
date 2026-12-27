-- +goose Up
-- What a bill sold and the lots here could not give (BUY-04). The goods are gone already, so the bill is not refused. Rows
-- are only added: what is still open is qty less the movements that say in backorder_id that they filled it. What it cost
-- is not known until then. The bill has the name of the customer, and this never does.
create table stock.backorder (
  shop_id        bigint not null default org.shop() references org.shop,
  id             bigint generated always as identity,
  ref            text not null check (ref ~ '^[a-z_]+\.[a-z_]+:[1-9][0-9]*$'), -- the line of the bill, as in stock.stock_movement
  product_id     bigint not null references catalog.product,
  qty            integer not null check (qty > 0), -- in the base unit, when the bill came
  why            text not null check (why in ('short', 'lot_not_here', 'lot_of_another_product', 'lot_held', 'lot_short')),
  claimed_lot    bigint, -- the lot that the seller named. No foreign key: this shop may have none with that number
  box_expires_on date, -- the last day on the box as the seller typed it, right or wrong
  sold_at        timestamptz not null,
  created_at     timestamptz not null default now(),
  created_by     bigint references org.staff,
  primary key (shop_id, id),
  constraint backorder_once unique nulls not distinct (shop_id, ref, claimed_lot),
  constraint backorder_claim check ((why = 'short') = (claimed_lot is null))
);

-- in_hand: the seller named the lot of this sale. look: why somebody has to look at it.
alter table stock.stock_movement
  add column in_hand boolean not null default false,
  add column look text check (look in ('expired_when_sold', 'expired_since')),
  add column backorder_id bigint,
  add column filled_by text check (filled_by ~ '^[a-z_]+\.[a-z_]+:[1-9][0-9]*$'), -- the line of the document that did it
  add foreign key (shop_id, backorder_id) references stock.backorder,
  add constraint stock_movement_fills check ((backorder_id is null) = (filled_by is null) and (backorder_id is null or type = 'sale')),
  drop constraint stock_movement_shop_id_ref_type_lot_id_status_key;
-- The same request twice moves nothing twice. A line may get more of the same lot when its backorder is filled.
create unique index stock_movement_shop_id_ref_type_lot_id_status_key on stock.stock_movement (shop_id, ref, type, lot_id, status) where backorder_id is null;
create unique index stock_movement_filled_once on stock.stock_movement (shop_id, backorder_id, filled_by) where backorder_id is not null;

-- The same rule as is_expired(exp_date), on the Thai day of another moment, such as that of a sale.
create function stock.is_expired(exp_date date, at timestamptz) returns boolean language sql stable
  return coalesce($1 < ($2 at time zone 'Asia/Bangkok')::date, false);

-- A backorder is counted in the base unit too, also of a product that never came in.
create or replace function stock.has_moved(product bigint) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from (select l.shop_id from stock.lot l where l.product_id = $1 union all select b.shop_id from stock.backorder b where b.product_id = $1) x
    where (select s.organization_id from org.scope_of(x.shop_id) s) = org.organization())
$$;

alter table stock.backorder enable row level security;
create policy see on stock.backorder for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on stock.backorder for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert on stock.backorder to pharmaflow_app;
grant execute on function stock.is_expired(date, timestamptz) to pharmaflow_app;

-- +goose Down
create or replace function stock.has_moved(product bigint) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from stock.lot l where l.product_id = $1 and (select s.organization_id from org.scope_of(l.shop_id) s) = org.organization())
$$;
drop function stock.is_expired(date, timestamptz);
drop index stock.stock_movement_filled_once, stock.stock_movement_shop_id_ref_type_lot_id_status_key;
alter table stock.stock_movement drop column in_hand, drop column look, drop column backorder_id, drop column filled_by,
  add constraint stock_movement_shop_id_ref_type_lot_id_status_key unique (shop_id, ref, type, lot_id, status);
drop table stock.backorder;
