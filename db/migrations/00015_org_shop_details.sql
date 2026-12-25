-- +goose Up
-- The details of a shop and its legal entity (SYS-01). Null: not known, so no column holds a text without anything to
-- read, or a rate of 0.
create function org.is_detail(typed text, most integer) returns boolean language sql immutable parallel safe
  return typed is null or typed = btrim(typed) and char_length(typed) <= most and org.plain_text(typed) <> '';

alter table org.legal_entity
  add column kind text check (kind in ('person', 'company')),
  add column tax_id text constraint legal_entity_tax_id_once unique check (tax_id ~ '^[0-9]{13}$'), -- of a person: the number of the ID card
  add column vat_registered boolean,
  add column vat_rate integer check (vat_rate between 1 and 10000), -- hundredths of a percent: 700 is 7%
  add column version integer not null default 1,
  add column updated_at timestamptz, -- null: nobody changed it since it was made
  add column updated_by bigint references org.staff,
  add constraint legal_entity_name_text check (org.is_detail(name, 100)),
  add constraint legal_entity_rate_registered check (vat_rate is null or vat_registered is true);

alter table org.shop
  add column address_short text check (org.is_detail(address_short, 200)), -- for receipts and labels
  add column tax_address text check (org.is_detail(tax_address, 300)),
  add column province text check (org.is_detail(province, 50)),
  add column phone text check (org.is_detail(phone, 50)),
  add column license_no text check (org.is_detail(license_no, 50)),
  add column license_hours text check (org.is_detail(license_hours, 200)), -- as the licence says
  add column tax_branch text check (org.is_detail(tax_branch, 50)),
  add column version integer not null default 1,
  add column updated_at timestamptz,
  add column updated_by bigint references org.staff,
  add constraint shop_name_text check (org.is_detail(name, 100));

-- What a legal entity was called, and its tax number, until somebody changed it. An entry of the audit log does not
-- hold them, because it may be a person (document 05, rule 15). Only org.keep_old_entity writes it.
create table org.legal_entity_change (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null references org.legal_entity,
  name            text not null,
  tax_id          text,
  created_at      timestamptz not null default now(),
  created_by      bigint references org.staff -- null: a system job, or somebody with the account of the owner
);
create index on org.legal_entity_change (legal_entity_id);

-- +goose StatementBegin
create function org.keep_old_entity() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into org.legal_entity_change
  values (default, old.id, old.name, old.tax_id, default, nullif(current_setting('pf.staff_id', true), '')::pg_catalog.int8);
  return null;
end $$;
-- +goose StatementEnd
create trigger keep_old_entity after update on org.legal_entity for each row
  when (old.name is distinct from new.name or old.tax_id is distinct from new.tax_id) execute function org.keep_old_entity();

-- How many other shops the legal entity of this transaction has, and whether the one who works owns and may manage all
-- of them: its details count there too, so nobody does from here what they may not do there. Without a scope: none, and
-- no. No shop can be closed yet. The migration that adds closed_at leaves closed shops out here (document 03).
create function org.other_shops() returns table (shops bigint, mine boolean) language sql stable security definer set search_path = '' as $$
  select count(*), org.shop() is not null and coalesce(bool_and(org.is_owner(h.id, nullif(current_setting('pf.staff_id', true), '')::pg_catalog.int8)), true)
  from org.shop h where h.legal_entity_id = org.legal_entity() and h.id <> org.shop()
$$;

drop trigger trace on org.legal_entity;
drop trigger trace on org.shop;
create trigger trace after insert or update or delete on org.legal_entity for each row execute function platform.trace('kind', 'vat_registered', 'vat_rate');
create trigger trace after insert or update or delete on org.shop for each row
  execute function platform.trace('name', 'address_short', 'tax_address', 'province', 'phone', 'license_no', 'license_hours', 'tax_branch');
create trigger trace after update or delete on org.legal_entity_change for each row execute function platform.trace();

alter table org.legal_entity_change enable row level security;
create policy share on org.legal_entity_change using (legal_entity_id = (select org.legal_entity()));
create policy change on org.legal_entity for update using (id = (select org.legal_entity()));
create policy change on org.shop for update using (id = org.shop() and id = any ((select org.shops())::bigint[]));
grant update (kind, name, tax_id, vat_registered, vat_rate, version, updated_at, updated_by) on org.legal_entity to pharmaflow_app;
grant update (name, address_short, tax_address, province, phone, license_no, license_hours, tax_branch, version, updated_at, updated_by) on org.shop to pharmaflow_app;
grant execute on function org.is_detail(text, integer), org.other_shops() to pharmaflow_app;

-- +goose Down
revoke update (kind, name, tax_id, vat_registered, vat_rate, version, updated_at, updated_by) on org.legal_entity from pharmaflow_app;
revoke update (name, address_short, tax_address, province, phone, license_no, license_hours, tax_branch, version, updated_at, updated_by) on org.shop from pharmaflow_app;
drop policy change on org.legal_entity;
drop policy change on org.shop;
drop trigger trace on org.legal_entity;
drop trigger trace on org.shop;
create trigger trace after insert or update or delete on org.legal_entity for each row execute function platform.trace();
create trigger trace after insert or update or delete on org.shop for each row execute function platform.trace('name');
drop trigger keep_old_entity on org.legal_entity;
drop table org.legal_entity_change;
drop function org.other_shops(), org.keep_old_entity();
alter table org.legal_entity drop constraint legal_entity_name_text, drop column kind, drop column tax_id, drop column vat_registered,
  drop column vat_rate, drop column version, drop column updated_at, drop column updated_by;
alter table org.shop drop constraint shop_name_text, drop column address_short, drop column tax_address, drop column province, drop column phone,
  drop column license_no, drop column license_hours, drop column tax_branch, drop column version, drop column updated_at, drop column updated_by;
drop function org.is_detail(text, integer);
