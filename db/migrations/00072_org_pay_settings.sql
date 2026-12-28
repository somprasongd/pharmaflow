-- +goose Up
-- To what cash is rounded down, in satang: 0 is not at all (PAY-05, docs/design/02 section 2).
alter table org.shop_setting drop constraint shop_setting_known, add constraint shop_setting_known check (case key
  when 'theme' then value in ('mangosteen', 'pandan', 'sea', 'sky', 'navy', 'butterfly', 'lotus', 'ruby', 'cinnamon', 'graphite', 'contrast') -- as in design-system/tokens.mjs
  when 'pharmacist_lock_minutes' then value ~ '^[1-5]$'
  when 'other_lock_minutes' then value ~ '^([1-9]|1[0-5])$'
  when 'unusual_cost_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'unusual_markup_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'unusual_loss_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'unusual_quantity_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'cash_rounding' then value in ('0', '25', '50', '100')
  else false end);
create or replace function org.setting(shop bigint, key text) returns text language sql stable
  return coalesce((select s.value from org.shop_setting s where s.shop_id = $1 and s.key = $2),
    case $2 when 'theme' then 'mangosteen' when 'pharmacist_lock_minutes' then '2' when 'other_lock_minutes' then '10'
      when 'unusual_cost_times' then '2' when 'unusual_markup_times' then '10' when 'unusual_loss_times' then '5' when 'unusual_quantity_times' then '10'
      when 'cash_rounding' then '0' end);

-- What the shop calls each way to pay that is not cash. A bill keeps the name itself, so a channel may change, and it is never removed. No number of
-- an account, a card or PromptPay comes here: an entry of the audit log keeps every value for ever.
create table org.pay_channel (
  shop_id         bigint not null default org.shop() references org.shop,
  id              bigint generated always as identity,
  name            text not null check (char_length(name) between 1 and 50),
  method          text not null check (method in ('promptpay', 'transfer', 'card', 'other')), -- as in sale.sale_payment, without cash
  needs_reference boolean not null, -- the till reminds of it, and the seller may go on without
  retired_at      timestamptz, -- null: in use
  version         integer not null default 1,
  created_at      timestamptz not null default now(),
  created_by      bigint not null references org.staff,
  updated_at      timestamptz not null default now(),
  updated_by      bigint not null references org.staff,
  primary key (shop_id, id)
);
-- Two names that differ only by a space look the same on a button.
create unique index pay_channel_name on org.pay_channel (shop_id, lower(replace(name, ' ', ''))) where retired_at is null;
create trigger trace after insert or update or delete on org.pay_channel for each row execute function platform.trace('name', 'method', 'needs_reference', 'retired_at');
alter table org.pay_channel enable row level security;
create policy see on org.pay_channel for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.pay_channel for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on org.pay_channel for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (name, method, needs_reference, created_by, updated_by), update (name, method, needs_reference, retired_at, version, updated_at, updated_by) on org.pay_channel to pharmaflow_app;

-- +goose Down
drop table org.pay_channel;
create or replace function org.setting(shop bigint, key text) returns text language sql stable
  return coalesce((select s.value from org.shop_setting s where s.shop_id = $1 and s.key = $2),
    case $2 when 'theme' then 'mangosteen' when 'pharmacist_lock_minutes' then '2' when 'other_lock_minutes' then '10'
      when 'unusual_cost_times' then '2' when 'unusual_markup_times' then '10' when 'unusual_loss_times' then '5' when 'unusual_quantity_times' then '10' end);
delete from org.shop_setting where key = 'cash_rounding';
alter table org.shop_setting drop constraint shop_setting_known, add constraint shop_setting_known check (case key
  when 'theme' then value in ('mangosteen', 'pandan', 'sea', 'sky', 'navy', 'butterfly', 'lotus', 'ruby', 'cinnamon', 'graphite', 'contrast') -- as in design-system/tokens.mjs
  when 'pharmacist_lock_minutes' then value ~ '^[1-5]$'
  when 'other_lock_minutes' then value ~ '^([1-9]|1[0-5])$'
  when 'unusual_cost_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'unusual_markup_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'unusual_loss_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'unusual_quantity_times' then value ~ '^([2-9]|1[0-9]|20)$'
  else false end);
