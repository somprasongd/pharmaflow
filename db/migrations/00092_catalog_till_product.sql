-- +goose Up
-- What a till said about a product that somebody added while they sold (POS-03). The till makes till_id, also without the server, so a
-- bill that is sent again finds its product, and the till finds it in its set. The name, unit and price are as the till sent them first.
create table catalog.till_product (
  id              bigint generated always as identity primary key,
  organization_id bigint not null default org.organization() references org.organization,
  product_id      bigint not null references catalog.product,
  from_shop       bigint not null default org.shop(),
  from_device     bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint,
  till_id         uuid not null,
  name            text not null,
  unit_name       text not null,
  price_satang    bigint not null check (price_satang > 0),
  said_by         bigint references org.staff, -- who added it, as the till says. Nobody checked that. Null: not known
  said_at         timestamptz, -- by the clock of the till. Null: not known
  looked_at       timestamptz, -- when somebody who may edit products saved it first. Null: it waits for that
  looked_by       bigint references org.staff,
  created_at      timestamptz not null default now(),
  constraint till_product_of_device foreign key (from_shop, from_device) references org.device,
  constraint till_product_once unique (from_shop, from_device, till_id),
  constraint till_product_one_each unique (product_id),
  constraint till_product_looked_by_one check (num_nonnulls(looked_at, looked_by) in (0, 2))
);

create trigger trace after insert or update or delete on catalog.till_product for each row
  execute function platform.trace('product_id', 'from_shop', 'from_device', 'name', 'unit_name', 'price_satang', 'said_by', 'said_at', 'looked_at', 'looked_by');
alter table catalog.till_product enable row level security;
create policy share on catalog.till_product using (organization_id = (select org.organization()));
grant select, insert (product_id, till_id, name, unit_name, price_satang, said_by, said_at), update (looked_at, looked_by) on catalog.till_product to pharmaflow_app;

-- A till sends by itself, so the server knows nobody who said the kind or set the first price. Null says that.
alter table catalog.product drop constraint product_kind_said,
  add constraint product_kind_said check (num_nonnulls(kind, kind_at) in (0, 2) and (kind_by is null or kind is not null) and (kind is null or kind_by is not null or created_by is null));
alter table catalog.product_price alter column created_by drop not null;

-- +goose Down
-- Refused while there are products from a till: nobody may make up who set their kind and price.
alter table catalog.product_price alter column created_by set not null;
alter table catalog.product drop constraint product_kind_said, add constraint product_kind_said check (num_nonnulls(kind, kind_by, kind_at) in (0, 3));
drop table catalog.till_product;
