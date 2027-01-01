-- +goose Up
-- Who a customer is: a name, and a phone when it is known (CUS-01, ADR 0028). Every shop of the legal entity shares the file, and no other legal entity learns
-- that there is one. Nothing about health is here: that needs a consent first (docs/design/04 section 5).

-- How a name is searched: the text as the eye reads it, without spaces and case.
create function customer.name_key(name text) returns text language sql immutable strict parallel safe
  return replace(lower(org.plain_text(name) collate pg_catalog.pg_c_utf8), ' ', '');

create table customer.customer (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null default org.legal_entity() references org.legal_entity,
  key             uuid not null, -- whoever adds the file makes it, also a till without a server. A bill has only this
  name            text not null check (org.is_detail(name, 200)),
  name_key        text not null generated always as (customer.name_key(name)) stored,
  phone           text check (phone ~ '^[0-9]{9,15}$'), -- null: not known. Two files may have the same: a family shares a phone
  created_shop_id bigint not null default org.shop(),
  device_id       bigint, -- null: not known
  version         integer not null default 1,
  created_at      timestamptz not null default now(),
  created_by      bigint not null references org.staff,
  updated_at      timestamptz not null default now(),
  updated_by      bigint not null references org.staff,
  unique (legal_entity_id, id),
  constraint customer_key_once unique (legal_entity_id, key), -- not of the group: that would tell that another legal entity has this customer
  foreign key (legal_entity_id, created_shop_id) references org.shop (legal_entity_id, id),
  foreign key (created_shop_id, device_id) references org.device (shop_id, id)
);

-- Which legal entity may use a file. The one that keeps it always has a row, from the same statement that adds the customer.
create table customer.customer_access (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null default org.legal_entity() references org.legal_entity,
  customer_id     bigint not null,
  owner_entity_id bigint not null default org.legal_entity(), -- who keeps the file
  granted_at      timestamptz not null default now(),
  revoked_at      timestamptz,
  unique (legal_entity_id, customer_id),
  foreign key (owner_entity_id, customer_id) references customer.customer (legal_entity_id, id),
  constraint customer_access_of_owner check (legal_entity_id = owner_entity_id) -- until there is a table of consents to point at
);

-- No column is named: an entry stays for ever, and the customer may ask to be forgotten.
create trigger trace after insert or update or delete on customer.customer for each row execute function platform.trace();
create trigger trace after insert or update or delete on customer.customer_access for each row execute function platform.trace();
alter table customer.customer enable row level security;
alter table customer.customer_access enable row level security;
create policy share on customer.customer using (legal_entity_id = (select org.legal_entity()));
create policy share on customer.customer_access using (legal_entity_id = (select org.legal_entity()));
grant select, insert (key, name, phone, device_id, created_by, updated_by) on customer.customer to pharmaflow_app;
grant select, insert (customer_id) on customer.customer_access to pharmaflow_app;
grant execute on function customer.name_key(text) to pharmaflow_app;

-- +goose Down
drop table customer.customer_access, customer.customer;
drop function customer.name_key(text);
