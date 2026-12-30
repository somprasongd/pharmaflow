-- +goose Up
-- Two things that a shop may want stricter, both off unless it says on (docs/adr/0040-block-warn-or-review-later.md rows 1 and 10,
-- SYS-09/S51): a discount over the ceiling stops the sale until somebody approves it, and a pharmacist who sells gives the PIN again.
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
  when 'block_over_ceiling' then value in ('on', 'off')
  when 'ask_pin_again' then value in ('on', 'off')
  else false end);
create or replace function org.setting(shop bigint, key text) returns text language sql stable
  return coalesce((select s.value from org.shop_setting s where s.shop_id = $1 and s.key = $2),
    case $2 when 'theme' then 'mangosteen' when 'pharmacist_lock_minutes' then '2' when 'other_lock_minutes' then '10'
      when 'unusual_cost_times' then '2' when 'unusual_markup_times' then '10' when 'unusual_loss_times' then '5' when 'unusual_quantity_times' then '10'
      when 'cash_rounding' then '0' when 'show_pictures' then 'on' when 'block_over_ceiling' then 'off' when 'ask_pin_again' then 'off' end);

-- +goose Down
create or replace function org.setting(shop bigint, key text) returns text language sql stable
  return coalesce((select s.value from org.shop_setting s where s.shop_id = $1 and s.key = $2),
    case $2 when 'theme' then 'mangosteen' when 'pharmacist_lock_minutes' then '2' when 'other_lock_minutes' then '10'
      when 'unusual_cost_times' then '2' when 'unusual_markup_times' then '10' when 'unusual_loss_times' then '5' when 'unusual_quantity_times' then '10'
      when 'cash_rounding' then '0' when 'show_pictures' then 'on' end);
delete from org.shop_setting where key in ('block_over_ceiling', 'ask_pin_again');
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
