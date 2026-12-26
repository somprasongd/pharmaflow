-- +goose Up
-- What is compared before a goods receipt is confirmed (BUY-02, docs/design/02 section 4), and who said that something
-- unusual is right.
alter table purchase.goods_receipt add column bill_total bigint check (bill_total between 0 and 1000000000); -- what the bill says at its end, with VAT
alter table purchase.goods_receipt_line add column unit_price bigint check (unit_price between 0 and 1000000000); -- of one of the unit, before line_discount
grant update (bill_total) on purchase.goods_receipt to pharmaflow_app;
grant insert (unit_price), update (unit_price) on purchase.goods_receipt_line to pharmaflow_app;
create index on purchase.goods_receipt_line (shop_id, product_id);

-- One check of one line that was unusual, and that a person says is right. It holds only as long as the check would
-- compare the same things: seen says which.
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

-- What somebody who may not see costs was told about a product when they tried to confirm a draft: once for each product of
-- it. No kinds: nothing was unusual. seen is what was compared then.
create table purchase.goods_receipt_told (
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  receipt_id bigint not null,
  product_id bigint not null references catalog.product,
  kinds      text not null check (string_to_array(kinds, ' ') <@ array['cost', 'price', 'quantity']),
  seen       text not null check (seen <> ''),
  created_at timestamptz not null default now(),
  created_by bigint not null references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, receipt_id) references purchase.goods_receipt,
  unique (shop_id, receipt_id, product_id)
);
create trigger keep_receipt_told before insert or update or delete on purchase.goods_receipt_told for each row execute function purchase.keep_receipt_lines();
create trigger trace after insert or update or delete on purchase.goods_receipt_told for each row execute function platform.trace('receipt_id', 'product_id', 'kinds');
alter table purchase.goods_receipt_told enable row level security;
create policy see on purchase.goods_receipt_told for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on purchase.goods_receipt_told for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy remove on purchase.goods_receipt_told for delete using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, delete, insert (receipt_id, product_id, kinds, seen, created_by) on purchase.goods_receipt_told to pharmaflow_app;

-- From how many times on something is unusual. No check can be switched off.
alter table org.shop_setting drop constraint shop_setting_known, add constraint shop_setting_known check (case key
  when 'theme' then value in ('mangosteen', 'pandan', 'sea', 'sky', 'navy', 'butterfly', 'lotus', 'ruby', 'cinnamon', 'graphite', 'contrast') -- as in design-system/tokens.mjs
  when 'pharmacist_lock_minutes' then value ~ '^[1-5]$'
  when 'other_lock_minutes' then value ~ '^([1-9]|1[0-5])$'
  when 'unusual_cost_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'unusual_markup_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'unusual_loss_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'unusual_quantity_times' then value ~ '^([2-9]|1[0-9]|20)$'
  else false end);
create or replace function org.setting(shop bigint, key text) returns text language sql stable
  return coalesce((select s.value from org.shop_setting s where s.shop_id = $1 and s.key = $2),
    case $2 when 'theme' then 'mangosteen' when 'pharmacist_lock_minutes' then '2' when 'other_lock_minutes' then '10'
      when 'unusual_cost_times' then '2' when 'unusual_markup_times' then '10' when 'unusual_loss_times' then '5' when 'unusual_quantity_times' then '10' end);

-- +goose Down
create or replace function org.setting(shop bigint, key text) returns text language sql stable
  return coalesce((select s.value from org.shop_setting s where s.shop_id = $1 and s.key = $2),
    case $2 when 'theme' then 'mangosteen' when 'pharmacist_lock_minutes' then '2' when 'other_lock_minutes' then '10' end);
delete from org.shop_setting where key like 'unusual%';
alter table org.shop_setting drop constraint shop_setting_known, add constraint shop_setting_known check (case key
  when 'theme' then value in ('mangosteen', 'pandan', 'sea', 'sky', 'navy', 'butterfly', 'lotus', 'ruby', 'cinnamon', 'graphite', 'contrast') -- as in design-system/tokens.mjs
  when 'pharmacist_lock_minutes' then value ~ '^[1-5]$'
  when 'other_lock_minutes' then value ~ '^([1-9]|1[0-5])$'
  else false end);
drop table purchase.goods_receipt_told, purchase.goods_receipt_accepted;
drop index purchase.goods_receipt_line_shop_id_product_id_idx;
alter table purchase.goods_receipt_line drop column unit_price;
alter table purchase.goods_receipt drop column bill_total;
