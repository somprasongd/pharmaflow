-- +goose Up
-- What is compared before a goods receipt is confirmed (BUY-02, docs/design/02 section 4), and who said that something
-- unusual is right.
alter table purchase.goods_receipt add column bill_total bigint check (bill_total between 0 and 1000000000); -- what the bill says at its end, with VAT
alter table purchase.goods_receipt_line add column unit_price bigint check (unit_price between 0 and 1000000000); -- of one of the unit, before line_discount
alter table purchase.goods_receipt_line add column is_cost_unusual boolean; -- against the last time, when it was confirmed. Null: a draft, or nobody could tell
grant update (bill_total) on purchase.goods_receipt to pharmaflow_app;
grant insert (unit_price), update (unit_price, is_cost_unusual) on purchase.goods_receipt_line to pharmaflow_app;
create index on purchase.goods_receipt_line (shop_id, product_id);

-- One check of one line that was unusual, and that a person says is right. It holds only as long as nothing changes that
-- any check of the line compares: seen says what that was.
create table purchase.goods_receipt_accepted (
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  receipt_id bigint not null,
  line_id    bigint, -- null: the total of the bill
  kind       text not null check (kind in ('cost', 'price', 'quantity', 'unit', 'amount', 'total', 'changed')),
  seen       text not null check (seen <> ''),
  created_at timestamptz not null default now(),
  created_by bigint not null references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, receipt_id) references purchase.goods_receipt,
  foreign key (shop_id, line_id) references purchase.goods_receipt_line on delete cascade,
  unique nulls not distinct (shop_id, receipt_id, line_id, kind, seen),
  constraint goods_receipt_accepted_of_line check ((line_id is null) = (kind = 'total'))
);
create trigger keep_receipt_accepted before insert or update or delete on purchase.goods_receipt_accepted for each row execute function purchase.keep_receipt_lines();
-- Not what was seen: it has the cost.
create trigger trace after insert or update or delete on purchase.goods_receipt_accepted for each row execute function platform.trace('receipt_id', 'line_id', 'kind');
alter table purchase.goods_receipt_accepted enable row level security;
create policy see on purchase.goods_receipt_accepted for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on purchase.goods_receipt_accepted for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy remove on purchase.goods_receipt_accepted for delete using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, delete, insert (receipt_id, line_id, kind, seen, created_by) on purchase.goods_receipt_accepted to pharmaflow_app;

-- That somebody who may not see costs got to know whether the cost of a product is unusual, when they confirmed a draft. They
-- get to know it for the unit costs of that moment, and for no others in the next 24 hours, whatever the draft.
create table purchase.goods_receipt_told (
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  receipt_id bigint not null,
  product_id bigint not null references catalog.product,
  unit_costs text not null check (unit_costs <> ''), -- of every line of the product, as satang/base units
  created_at timestamptz not null default now(),
  created_by bigint not null references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, receipt_id) references purchase.goods_receipt
);
create index on purchase.goods_receipt_told (shop_id, created_by, product_id, created_at);
create trigger keep_receipt_told before insert or update or delete on purchase.goods_receipt_told for each row execute function purchase.keep_receipt_lines();
-- Not the costs.
create trigger trace after insert or update or delete on purchase.goods_receipt_told for each row execute function platform.trace('receipt_id', 'product_id');
alter table purchase.goods_receipt_told enable row level security;
create policy see on purchase.goods_receipt_told for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on purchase.goods_receipt_told for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (receipt_id, product_id, unit_costs, created_by) on purchase.goods_receipt_told to pharmaflow_app;

-- +goose Down
drop table purchase.goods_receipt_told, purchase.goods_receipt_accepted;
drop index purchase.goods_receipt_line_shop_id_product_id_idx;
alter table purchase.goods_receipt_line drop column unit_price, drop column is_cost_unusual;
alter table purchase.goods_receipt drop column bill_total;
