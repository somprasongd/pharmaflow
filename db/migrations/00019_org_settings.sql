-- +goose Up
-- The settings of a shop and of a device (SYS-09). No row, or null: nobody chose, and the default holds. An entry of
-- the audit log keeps every value for ever, so nothing about a person comes here: no number of an ID card, for example.
-- A later migration adds a key: to this check, and with its default to org.setting. A program that does not know a key
-- leaves it alone.
create table org.shop_setting (
  shop_id    bigint not null references org.shop,
  id         bigint generated always as identity,
  key        text not null,
  value      text not null,
  version    integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by bigint references org.staff, -- null: somebody with the account of the owner
  primary key (shop_id, id),
  unique (shop_id, key),
  constraint shop_setting_known check (case key
    when 'theme' then value in ('mangosteen', 'pandan', 'sea', 'sky', 'navy', 'butterfly', 'lotus', 'ruby', 'cinnamon', 'graphite', 'contrast') -- as in design-system/tokens.mjs
    when 'pharmacist_lock_minutes' then value ~ '^[1-5]$'
    when 'other_lock_minutes' then value ~ '^([1-9]|1[0-5])$'
    else false end)
);

-- What holds in a shop, and the only place with the defaults.
create function org.setting(shop bigint, key text) returns text language sql stable
  return coalesce((select s.value from org.shop_setting s where s.shop_id = $1 and s.key = $2),
    case $2 when 'theme' then 'mangosteen' when 'pharmacist_lock_minutes' then '2' when 'other_lock_minutes' then '10' end);

-- As in 00012, with the minutes of the shop. A right of a pharmacist (document 03, note 1) that is given to one person
-- counts like the role. One that is taken from a pharmacist changes nothing.
create or replace function org.idle_limit(shop bigint, staff bigint) returns interval language sql stable
  return (select make_interval(mins => org.setting($1, case when bool_or(p.role = 'pharmacist')
      or exists (select from org.staff_permission c where c.shop_id = $1 and c.staff_id = $2 and c.needs_licence) then 'pharmacist_lock_minutes' else 'other_lock_minutes' end)::integer)
    from org.staff_shop p join org.staff s on s.id = p.staff_id
    where p.shop_id = $1 and s.id = $2 and s.active and (p.valid_until is null or p.valid_until >= org.today()) having count(*) > 0);

alter table org.device
  add column color_mode text check (color_mode in ('light', 'dark', 'auto')),
  add column version integer not null default 1,
  add column updated_at timestamptz, -- null: nobody changed it since it was made
  add column updated_by bigint references org.staff;

create trigger trace after insert or update or delete on org.shop_setting for each row execute function platform.trace('key', 'value');
drop trigger trace on org.device;
create trigger trace after insert or update or delete on org.device for each row execute function platform.trace('code', 'name', 'revoked_at', 'color_mode');

alter table org.shop_setting enable row level security;
create policy see on org.shop_setting for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.shop_setting for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on org.shop_setting for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on org.device for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert, update (value, version, updated_at, updated_by) on org.shop_setting to pharmaflow_app;
grant update (color_mode, version, updated_at, updated_by) on org.device to pharmaflow_app;
grant execute on function org.setting(bigint, text) to pharmaflow_app;

-- +goose Down
revoke update (color_mode, version, updated_at, updated_by) on org.device from pharmaflow_app;
drop policy change on org.device;
drop trigger trace on org.device;
create trigger trace after insert or update or delete on org.device for each row execute function platform.trace('code', 'name', 'revoked_at');
alter table org.device drop column color_mode, drop column version, drop column updated_at, drop column updated_by;
create or replace function org.idle_limit(shop bigint, staff bigint) returns interval language sql stable
  return (select case when bool_or(p.role = 'pharmacist') then interval '2 minutes' else interval '10 minutes' end
    from org.staff_shop p join org.staff s on s.id = p.staff_id
    where p.shop_id = $1 and s.id = $2 and s.active and (p.valid_until is null or p.valid_until >= org.today()) having count(*) > 0);
drop function org.setting(bigint, text);
drop table org.shop_setting;
