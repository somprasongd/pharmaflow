-- +goose Up
-- Who the shops buy from, and the licences of each: shared by the whole group (docs/design/05). Null means not known.

-- What makes two names one supplier: the text as the eye reads it, without spaces and case.
create function purchase.name_key(name text) returns text language sql immutable strict parallel safe
  return replace(lower(org.plain_text(name) collate pg_catalog.pg_c_utf8), ' ', '');

create table purchase.supplier (
  id               bigint generated always as identity primary key,
  organization_id  bigint not null default org.organization() references org.organization,
  name             text not null check (org.is_detail(name, 200)),
  name_key         text not null generated always as (purchase.name_key(name)) stored,
  tax_id           text check (tax_id ~ '^[0-9]{13}$'), -- of a person: the number of the ID card. Two branches of one company have the same
  phone            text check (org.is_detail(phone, 100)),
  contact          text check (org.is_detail(contact, 200)),
  address          text check (org.is_detail(address, 500)),
  credit_days      integer check (credit_days between 0 and 365), -- 0: paid at once. Null: not known
  fda_partner_type text check (org.is_detail(fda_partner_type, 100)), -- both as the Track and Trace system of the FDA shows them
  fda_partner_code text check (org.is_detail(fda_partner_code, 100)),
  retired_at       timestamptz, -- not used any more. The row stays: receipts point at it
  retired_by       bigint references org.staff,
  version          integer not null default 1,
  created_at       timestamptz not null default now(),
  created_by       bigint references org.staff,
  updated_at       timestamptz not null default now(),
  updated_by       bigint references org.staff,
  unique (organization_id, id),
  constraint supplier_name_once unique (organization_id, name_key), -- also with one that is retired
  constraint supplier_retired_by_one check (num_nonnulls(retired_at, retired_by) in (0, 2))
);

-- A renewed licence is another row, so the old one stays.
create table purchase.supplier_license (
  id              bigint generated always as identity primary key,
  organization_id bigint not null default org.organization() references org.organization,
  supplier_id     bigint not null,
  license_no      text not null check (org.is_detail(license_no, 100)), -- as it was typed: nobody knows a rule for its form
  -- The last day on which it holds. Null: not known, and then nobody may say that it holds
  expires_on      date constraint supplier_license_in_christian_year check (expires_on >= '2000-01-01' and expires_on < '2400-01-01'),
  retired_at      timestamptz,
  retired_by      bigint references org.staff,
  created_at      timestamptz not null default now(),
  created_by      bigint references org.staff,
  updated_at      timestamptz not null default now(),
  updated_by      bigint references org.staff,
  foreign key (organization_id, supplier_id) references purchase.supplier (organization_id, id), -- of the same group: a foreign key does not see row security
  constraint supplier_license_retired_by_one check (num_nonnulls(retired_at, retired_by) in (0, 2))
);
create unique index supplier_license_once on purchase.supplier_license (supplier_id, lower(license_no), expires_on) nulls not distinct where retired_at is null;
create index on purchase.supplier_license (organization_id, supplier_id);

-- Whether the last day on which a licence holds is over, by the Thai day. Null: the day is not known.
create function purchase.is_expired(expires_on date) returns boolean language sql stable
  return $1 < org.today();

-- Whether a supplier has a licence that holds on the Thai day of today, from those that are not retired. The only place
-- with this rule. One without a day may hold or not, so it never counts as valid, and it hides one that has expired.
create function purchase.license_status(supplier bigint) returns text language sql stable
  return (select case when count(*) = 0 then 'missing' when bool_or(not purchase.is_expired(l.expires_on)) then 'valid'
    when bool_or(l.expires_on is null) then 'expiry_unknown' else 'expired' end
    from purchase.supplier_license l where l.supplier_id = $1 and l.retired_at is null);

-- What a supplier was called and how to reach it, until somebody changed it. An entry of the audit log does not hold them,
-- because it may be a person (document 05, rule 15). Only purchase.keep_old_supplier writes it.
create table purchase.supplier_change (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references org.organization,
  supplier_id     bigint not null,
  name            text not null,
  tax_id          text,
  phone           text,
  contact         text,
  address         text,
  created_at      timestamptz not null default now(),
  created_by      bigint references org.staff, -- null: a system job, or somebody with the account of the owner
  foreign key (organization_id, supplier_id) references purchase.supplier (organization_id, id)
);
create index on purchase.supplier_change (organization_id, supplier_id);

-- +goose StatementBegin
create function purchase.keep_old_supplier() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into purchase.supplier_change
  values (default, old.organization_id, old.id, old.name, old.tax_id, old.phone, old.contact, old.address, default, nullif(current_setting('pf.staff_id', true), '')::pg_catalog.int8);
  return null;
end $$;
-- +goose StatementEnd
create trigger keep_old_supplier after update on purchase.supplier for each row
  when ((old.name, old.tax_id, old.phone, old.contact, old.address) is distinct from (new.name, new.tax_id, new.phone, new.contact, new.address))
  execute function purchase.keep_old_supplier();

create trigger trace after insert or update or delete on purchase.supplier for each row
  execute function platform.trace('credit_days', 'fda_partner_type', 'fda_partner_code', 'retired_at', 'retired_by');
create trigger trace after insert or update or delete on purchase.supplier_license for each row
  execute function platform.trace('supplier_id', 'license_no', 'expires_on', 'retired_at', 'retired_by');
create trigger trace after update or delete on purchase.supplier_change for each row execute function platform.trace();

alter table purchase.supplier enable row level security;
alter table purchase.supplier_license enable row level security;
alter table purchase.supplier_change enable row level security;
create policy share on purchase.supplier using (organization_id = (select org.organization()));
create policy share on purchase.supplier_license using (organization_id = (select org.organization()));
create policy share on purchase.supplier_change using (organization_id = (select org.organization()));
grant select, insert, update (name, tax_id, phone, contact, address, credit_days, fda_partner_type, fda_partner_code, retired_at, retired_by, version, updated_at, updated_by)
  on purchase.supplier to pharmaflow_app;
grant select, insert, update (retired_at, retired_by, updated_at, updated_by) on purchase.supplier_license to pharmaflow_app;
grant execute on function purchase.name_key(text), purchase.is_expired(date), purchase.license_status(bigint) to pharmaflow_app;

-- +goose Down
drop function purchase.license_status(bigint); -- it reads a table, and the tables use the other functions
drop table purchase.supplier_change, purchase.supplier_license, purchase.supplier;
drop function purchase.keep_old_supplier(), purchase.is_expired(date), purchase.name_key(text);
