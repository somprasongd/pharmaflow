-- +goose Up
-- One group, its legal entities and their shops (ADR 0028). Only what is needed to know which rows a
-- transaction may see. The module org adds the other columns and the right to write.
create table org.organization (
  id   bigint generated always as identity primary key,
  name text not null
);
create unique index organization_only_one on org.organization ((true));

create table org.legal_entity (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references org.organization,
  name            text not null
);
create index on org.legal_entity (organization_id);

create table org.shop (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null references org.legal_entity,
  name            text not null,
  unique (legal_entity_id, id) -- documents point at both, so a shop cannot claim another entity
);

-- What platform/db set for this transaction. Not set means null or empty, so nothing is visible.
create function org.organization() returns bigint language sql stable
  return nullif(current_setting('pf.organization_id', true), '')::bigint;
create function org.legal_entity() returns bigint language sql stable
  return nullif(current_setting('pf.legal_entity_id', true), '')::bigint;
create function org.shop() returns bigint language sql stable -- the shop that may be written
  return nullif(current_setting('pf.shop_id', true), '')::bigint;
create function org.shops() returns bigint[] language sql stable -- the shops that may be read
  return coalesce(nullif(current_setting('pf.shop_ids', true), ''), '{}')::bigint[];

-- Row security hides org.shop until the scope is set, so this one runs as the owner. It returns only ids.
create function org.scope_of(shop bigint) returns table (organization_id bigint, legal_entity_id bigint)
  language sql stable security definer set search_path = ''
  as 'select e.organization_id, e.id from org.shop s join org.legal_entity e on e.id = s.legal_entity_id where s.id = $1';

grant execute on function org.organization(), org.legal_entity(), org.shop(), org.shops(), org.scope_of(bigint) to pharmaflow_app;

alter table org.organization enable row level security;
alter table org.legal_entity enable row level security;
alter table org.shop enable row level security;
create policy see on org.organization for select using (id = (select org.organization()));
create policy see on org.legal_entity for select using (id = (select org.legal_entity()));
create policy see on org.shop for select using (id = any ((select org.shops())::bigint[]));
grant select on org.organization, org.legal_entity, org.shop to pharmaflow_app;

-- +goose Down
drop function org.scope_of(bigint);
drop table org.shop, org.legal_entity, org.organization;
drop function org.shops(), org.shop(), org.legal_entity(), org.organization();
