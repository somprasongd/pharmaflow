-- +goose Up
-- A unit keeps its factor for ever, because a bill, a price and a barcode mean that many. Another factor is a new unit in
-- place of the old one, which stays here, retired. Of the units in use of a product no two have the same name.
alter table catalog.product_unit drop constraint product_unit_product_id_name_factor_key,
  add column replaces_id bigint references catalog.product_unit, -- the unit with another factor that it came in place of
  add column retired_at timestamptz,
  add column retired_by bigint references org.staff,
  add constraint product_unit_retired_by_one check (num_nonnulls(retired_at, retired_by) in (0, 2)),
  add constraint product_unit_base_stays check (not is_base or retired_at is null);
create unique index product_unit_name_once on catalog.product_unit (product_id, lower(name)) where retired_at is null;
create index on catalog.product_unit (replaces_id) where replaces_id is not null;
grant update (retired_at, retired_by) on catalog.product_unit to pharmaflow_app;

-- The number of a barcode as 14 digits, so zeros in front make no other number. Null: it is none. GS1: 8, 12, 13 or 14
-- digits, and the last one follows from the others.
create function catalog.gtin(code text) returns text language sql immutable strict parallel safe
  return case when code ~ '^([0-9]{8}|[0-9]{12,14})$' and (
    select sum(substr(lpad(code, 14, '0'), i, 1)::int * case when i % 2 = 1 then 3 else 1 end) % 10 = 0 from generate_series(1, 14) i) then lpad(code, 14, '0') end;
grant execute on function catalog.gtin(text) to pharmaflow_app;

create table catalog.product_barcode (
  id              bigint generated always as identity primary key,
  organization_id bigint not null default org.organization() references org.organization,
  product_unit_id bigint not null references catalog.product_unit,
  barcode         text not null, -- as it was scanned
  gtin            text not null generated always as (catalog.gtin(barcode)) stored, -- a column, because row security keeps an index on the function from being used
  in_shop         boolean not null default false, -- a number that the program made for a pack without one. Nothing makes them yet
  item_barcode_id bigint references drugref.item_barcode, -- the one of the central data that it is a copy of. Null: the shop added it
  -- Who saw it on a pack of this unit, and when. Null: nobody has, and nothing is sold with it.
  confirmed_by    bigint references org.staff,
  confirmed_at    timestamptz,
  removed_by      bigint references org.staff,
  removed_at      timestamptz, -- taken off the unit. The row stays, and the number is free
  created_at      timestamptz not null default now(),
  created_by      bigint references org.staff,
  updated_at      timestamptz not null default now(),
  updated_by      bigint references org.staff,
  constraint product_barcode_confirmed_by_one check (num_nonnulls(confirmed_by, confirmed_at) in (0, 2)),
  constraint product_barcode_removed_by_one check (num_nonnulls(removed_by, removed_at) in (0, 2)),
  constraint product_barcode_one_origin check (not in_shop or item_barcode_id is null)
);
create unique index product_barcode_once on catalog.product_barcode (organization_id, gtin) where removed_at is null;
create index on catalog.product_barcode (product_unit_id);

drop trigger trace on catalog.product_unit;
create trigger trace after insert or update or delete on catalog.product_unit for each row
  execute function platform.trace('product_id', 'name', 'factor', 'is_base', 'replaces_id', 'retired_at', 'retired_by');
create trigger trace after insert or update or delete on catalog.product_barcode for each row
  execute function platform.trace('product_unit_id', 'barcode', 'in_shop', 'item_barcode_id', 'confirmed_by', 'confirmed_at', 'removed_by', 'removed_at');

alter table catalog.product_barcode enable row level security;
create policy share on catalog.product_barcode using (organization_id = (select org.organization()));
grant select, insert, update (product_unit_id, confirmed_by, confirmed_at, removed_by, removed_at, updated_at, updated_by) on catalog.product_barcode to pharmaflow_app;

-- +goose Down
drop table catalog.product_barcode;
drop function catalog.gtin(text);
drop trigger trace on catalog.product_unit;
create trigger trace after insert or update or delete on catalog.product_unit for each row execute function platform.trace('product_id', 'name', 'factor', 'is_base');
revoke update (retired_at, retired_by) on catalog.product_unit from pharmaflow_app;
drop index catalog.product_unit_name_once;
alter table catalog.product_unit drop column replaces_id, drop column retired_at, drop column retired_by,
  add constraint product_unit_product_id_name_factor_key unique (product_id, name, factor);
