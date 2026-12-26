-- +goose Up
-- What a shop asks for a unit. Rows are only added. A price is told apart by unit, type and min_qty: of the rows of one,
-- the last that began holds, and of those that begin at the same time the last that was added. So every price of the past
-- stays, and one can be set for later.
create table catalog.product_price (
  shop_id         bigint not null default org.shop() references org.shop,
  id              bigint generated always as identity,
  product_unit_id bigint not null references catalog.product_unit, -- it holds the same number for ever, so another factor has no price yet
  price_type      text not null constraint product_price_type_known check (price_type in ('retail', 'member')), -- wholesale prices are added here (P2.1)
  min_qty         integer not null check (min_qty >= 1), -- for whoever buys at least so many of the unit
  price_satang    bigint check (price_satang > 0), -- null: from then on there is no such price, which is not 0
  is_total        boolean not null default false, -- the price of min_qty together, such as 3 for 100 baht. Otherwise of one
  is_cancelled    boolean not null default false, -- what was to begin at starts_at does not
  starts_at       timestamptz not null,
  created_at      timestamptz not null default now(),
  created_by      bigint not null references org.staff,
  primary key (shop_id, id),
  constraint product_price_not_back check (starts_at >= created_at), -- the price of a time that is over never changes
  constraint product_price_cancelled_has_none check (not is_cancelled or price_satang is null),
  constraint product_price_total_of_some check (not is_total or min_qty > 1 and price_satang is not null),
  constraint product_price_steps_are_retail check (price_type <> 'member' or min_qty = 1)
);
create index on catalog.product_price (shop_id, product_unit_id, price_type, min_qty, starts_at, id);
create index on catalog.product_price (product_unit_id);

create trigger trace after insert or update or delete on catalog.product_price for each row
  execute function platform.trace('product_unit_id', 'price_type', 'min_qty', 'price_satang', 'is_total', 'is_cancelled', 'starts_at');

alter table catalog.product_price enable row level security;
create policy see on catalog.product_price for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on catalog.product_price for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
-- Not created_at: the server cannot say that it was added earlier.
grant select, insert (shop_id, product_unit_id, price_type, min_qty, price_satang, is_total, is_cancelled, starts_at, created_by) on catalog.product_price to pharmaflow_app;

-- +goose Down
drop table catalog.product_price;
