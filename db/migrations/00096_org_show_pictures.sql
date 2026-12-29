-- +goose Up
-- Whether the page to sell on shows pictures of products: on, unless the shop says off (SYS-09/S49).
alter table org.shop_setting drop constraint shop_setting_known, add constraint shop_setting_known check (case key
  when 'theme' then value in ('mangosteen', 'pandan', 'sea', 'sky', 'navy', 'butterfly', 'lotus', 'ruby', 'cinnamon', 'graphite', 'contrast') -- as in design-system/tokens.mjs
  when 'pharmacist_lock_minutes' then value ~ '^[1-5]$'
  when 'other_lock_minutes' then value ~ '^([1-9]|1[0-5])$'
  when 'unusual_cost_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'unusual_markup_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'unusual_loss_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'unusual_quantity_times' then value ~ '^([2-9]|1[0-9]|20)$'
  when 'cash_rounding' then value in ('0', '25', '50', '100')
  when 'show_pictures' then value in ('on', 'off')
  else false end);
create or replace function org.setting(shop bigint, key text) returns text language sql stable
  return coalesce((select s.value from org.shop_setting s where s.shop_id = $1 and s.key = $2),
    case $2 when 'theme' then 'mangosteen' when 'pharmacist_lock_minutes' then '2' when 'other_lock_minutes' then '10'
      when 'unusual_cost_times' then '2' when 'unusual_markup_times' then '10' when 'unusual_loss_times' then '5' when 'unusual_quantity_times' then '10'
      when 'cash_rounding' then '0' when 'show_pictures' then 'on' end);

-- +goose Down
create or replace function org.setting(shop bigint, key text) returns text language sql stable
  return coalesce((select s.value from org.shop_setting s where s.shop_id = $1 and s.key = $2),
    case $2 when 'theme' then 'mangosteen' when 'pharmacist_lock_minutes' then '2' when 'other_lock_minutes' then '10'
      when 'unusual_cost_times' then '2' when 'unusual_markup_times' then '10' when 'unusual_loss_times' then '5' when 'unusual_quantity_times' then '10'
      when 'cash_rounding' then '0' end);
delete from org.shop_setting where key = 'show_pictures';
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
