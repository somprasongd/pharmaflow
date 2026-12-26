-- +goose Up
-- What one shop does with a product. No row: it does not sell it.
create table catalog.shop_product (
  shop_id          bigint not null default org.shop() references org.shop,
  id               bigint generated always as identity,
  product_id       bigint not null references catalog.product,
  storage_place    text check (org.is_detail(storage_place, 50)), -- cabinet-shelf, such as A-2. Null: not said
  reorder_point    integer check (reorder_point >= 0), -- in the base unit. Null: not set, which is not 0
  suspended        boolean not null default false,
  suspended_reason text check (org.is_detail(suspended_reason, 200)),
  version          integer not null default 1,
  created_at       timestamptz not null default now(),
  created_by       bigint references org.staff,
  updated_at       timestamptz not null default now(),
  updated_by       bigint references org.staff,
  primary key (shop_id, id),
  unique (shop_id, product_id),
  constraint shop_product_suspended_why check (suspended = (suspended_reason is not null))
);

-- Why a shop cannot sell a product, empty when it can. The only place with this rule. suspended is that of
-- catalog.shop_product, and null without a row there.
create function catalog.cannot_sell(kind text, legal_class text, was_drug boolean, named_like_drug boolean, checked_at timestamptz, suspended boolean) returns text[]
  language sql immutable parallel safe
  return array_remove(array[
    case when kind is null then 'kind_unknown' end,
    case when kind = 'drug' and legal_class is null then 'legal_class_unknown' end,
    case when (kind is not distinct from 'drug' or was_drug) and checked_at is null then 'not_confirmed' end,
    case when named_like_drug then 'named_like_drug' end,
    case when suspended is null then 'not_in_shop' when suspended then 'suspended' end], null);

-- Products are read far more often than changed, so an index is never left to be put in order later.
create index product_names on catalog.product using gin (lower(trade_name || e'\n' || coalesce(name_th, '') || e'\n' || coalesce(generic_name, '')) gin_trgm_ops) with (fastupdate = off);
create index product_ingredient_names on catalog.product_ingredient using gin (lower(substance_name) gin_trgm_ops) with (fastupdate = off);

-- The products of the group of this transaction that have every one of these words somewhere in their names or
-- ingredients. It runs as the owner, because PostgreSQL does not use an index for "like" under row security. So it says
-- itself which group, and gives only numbers: the caller reads the products under row security.
create function catalog.find_products(words text[]) returns setof bigint
  language sql stable security definer set search_path = '' as $$
  select f.id from (select '%' || regexp_replace(lower(w), '([\\%_])', '\\\1', 'g') || '%' from unnest(words) w) word (pattern)
    cross join lateral (
      select p.id from catalog.product p where p.organization_id = org.organization()
        and lower(p.trade_name || e'\n' || coalesce(p.name_th, '') || e'\n' || coalesce(p.generic_name, '')) like word.pattern
      union select i.product_id from catalog.product_ingredient i where i.organization_id = org.organization() and lower(i.substance_name) like word.pattern) f
  group by f.id having count(*) = cardinality(words)
$$;
-- Whether any shop of the group of this transaction has a reorder point for this product, so its base unit keeps its
-- name. It runs as the owner, because a shop does not see the rows of the others. So it says itself which group, and
-- not which shop.
create function catalog.has_reorder_point(product bigint) returns boolean
  language sql stable security definer set search_path = '' as $$
  select exists (select from catalog.shop_product s join catalog.product p on p.id = s.product_id
    where p.id = has_reorder_point.product and p.organization_id = org.organization() and s.reorder_point is not null)
$$;
grant execute on function catalog.cannot_sell(text, text, boolean, boolean, timestamptz, boolean), catalog.find_products(text[]), catalog.has_reorder_point(bigint) to pharmaflow_app;

create trigger trace after insert or update or delete on catalog.shop_product for each row
  execute function platform.trace('product_id', 'storage_place', 'reorder_point', 'suspended');

alter table catalog.shop_product enable row level security;
create policy see on catalog.shop_product for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on catalog.shop_product for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on catalog.shop_product for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert, update (storage_place, reorder_point, suspended, suspended_reason, version, updated_at, updated_by) on catalog.shop_product to pharmaflow_app;

-- +goose Down
drop function catalog.has_reorder_point(bigint), catalog.find_products(text[]), catalog.cannot_sell(text, text, boolean, boolean, timestamptz, boolean);
drop index catalog.product_ingredient_names, catalog.product_names;
drop table catalog.shop_product;
