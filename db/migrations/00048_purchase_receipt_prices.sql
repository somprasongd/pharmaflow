-- +goose Up
-- What somebody who keyed a goods receipt proposes that the shop asks for one of a unit (BUY-01, docs/design/02 section 4).
-- Confirming the receipt changes no price. The unit is any one in use of a product of the receipt. unit_name, unit_factor,
-- base_unit and seen_satang are what the person saw who typed the price: when that is not so any more, the receipt cannot be
-- confirmed until somebody has seen what is.
create table purchase.goods_receipt_price (
  shop_id      bigint not null default org.shop() references org.shop,
  id           bigint generated always as identity,
  receipt_id   bigint not null,
  product_id   bigint not null references catalog.product,
  unit_id      bigint not null references catalog.product_unit,
  unit_name    text not null check (org.is_detail(unit_name, 50)),
  unit_factor  integer not null check (unit_factor > 0),
  base_unit    text not null check (org.is_detail(base_unit, 50)),
  seen_satang  bigint check (seen_satang > 0), -- null: the shop asked nothing yet
  price_satang bigint not null check (price_satang between 1 and 100000000),
  -- Null: a draft. same: the shop asked it already. proposed: nobody decided yet. A decision comes in a row of its own,
  -- because nothing in a confirmed receipt changes. set is for a price that is set in the same transaction (#266): nothing
  -- writes it yet.
  outcome      text check (outcome in ('set', 'same', 'proposed')),
  created_at   timestamptz not null default now(),
  created_by   bigint not null references org.staff,
  updated_at   timestamptz not null default now(),
  updated_by   bigint not null references org.staff, -- who typed the price as it is
  primary key (shop_id, id),
  foreign key (shop_id, receipt_id) references purchase.goods_receipt,
  constraint goods_receipt_price_one_of_unit unique (shop_id, receipt_id, unit_id)
);
create trigger keep_receipt_prices before insert or update or delete on purchase.goods_receipt_price for each row execute function purchase.keep_receipt_lines();
-- Every customer sees what a shop asks. It says nothing about what the goods cost.
create trigger trace after insert or update or delete on purchase.goods_receipt_price for each row execute function platform.trace('receipt_id', 'product_id',
  'unit_id', 'unit_name', 'unit_factor', 'base_unit', 'seen_satang', 'price_satang', 'outcome');
alter table purchase.goods_receipt_price enable row level security;
create policy see on purchase.goods_receipt_price for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on purchase.goods_receipt_price for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on purchase.goods_receipt_price for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy remove on purchase.goods_receipt_price for delete using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, delete, insert (receipt_id, product_id, unit_id, unit_name, unit_factor, base_unit, seen_satang, price_satang, created_by, updated_by),
  update (unit_name, unit_factor, base_unit, seen_satang, price_satang, outcome, updated_at, updated_by) on purchase.goods_receipt_price to pharmaflow_app;

-- +goose Down
drop table purchase.goods_receipt_price;
