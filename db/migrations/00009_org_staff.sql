-- +goose Up
-- Staff, what each one does in each shop, and what is changed for one person (SYS-02). Which rights exist and
-- what a role may do is in internal/modules/org/rights.go. Signing in and PINs come with SYS-03.
create table org.staff (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references org.organization,
  name            text not null check (name = btrim(name) and char_length(name) between 1 and 100),
  license_no      text check (license_no = btrim(license_no) and char_length(license_no) between 1 and 50), -- null: not known
  licensed        boolean not null generated always as (license_no is not null) stored,
  active          boolean not null default true,
  sales_scope     text not null default 'all' check (sales_scope in ('all', 'own')), -- own: sees only their own bills
  version         integer not null default 1,
  created_at      timestamptz not null default now(),
  created_by      bigint references org.staff, -- null: made by a system job, such as the first owner
  updated_at      timestamptz not null default now(),
  updated_by      bigint references org.staff,
  unique (id, licensed) -- the two tables below point at it
);
-- One licence belongs to one person. Otherwise the number of the pharmacist opens the same rights to anyone.
create unique index staff_license_no_once on org.staff (organization_id, license_no);

-- needs_licence is true or null. True points at a person with a licence number, so neither this row nor the
-- removal of the number can leave a right of a pharmacist with somebody else (document 03, note 1).
create table org.staff_shop (
  shop_id       bigint not null references org.shop,
  id            bigint generated always as identity,
  staff_id      bigint not null references org.staff,
  role          text not null check (role in ('owner', 'pharmacist', 'assistant', 'accountant')),
  valid_until   date, -- the last day, in Thai time. Null: no end
  needs_licence boolean generated always as (case when role = 'pharmacist' then true end) stored,
  created_at    timestamptz not null default now(),
  created_by    bigint references org.staff,
  updated_at    timestamptz not null default now(),
  updated_by    bigint references org.staff,
  primary key (shop_id, id),
  unique (shop_id, staff_id, role),
  constraint staff_shop_needs_licence foreign key (staff_id, needs_licence) references org.staff (id, licensed)
);
create index on org.staff_shop (staff_id);

create table org.staff_permission (
  shop_id       bigint not null references org.shop,
  id            bigint generated always as identity,
  staff_id      bigint not null references org.staff,
  permission    text not null check (permission ~ '^[a-z-]+$'),
  allowed       boolean not null, -- true: also this right. False: not this right, whatever the role
  -- The rights with note 1. A test compares them with rights.go.
  needs_licence boolean generated always as (case when allowed and permission in ('dispense-controlled', 'override-safety-gate',
    'classify-drugs', 'erase-locked-health', 'edit-drug-register', 'track-and-trace', 'enable-unverified-clinical', 'skip-second-pin') then true end) stored,
  created_at    timestamptz not null default now(),
  created_by    bigint references org.staff,
  updated_at    timestamptz not null default now(),
  updated_by    bigint references org.staff,
  primary key (shop_id, id),
  unique (shop_id, staff_id, permission),
  constraint staff_permission_needs_licence foreign key (staff_id, needs_licence) references org.staff (id, licensed)
);
create index on org.staff_permission (staff_id);

-- What a person was called, and their licence number, until somebody changed it. An entry of the audit log
-- does not hold them (document 05, rule 15).
create table org.staff_name_change (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references org.organization,
  staff_id        bigint not null references org.staff,
  name            text not null,
  license_no      text,
  created_at      timestamptz not null default now(),
  created_by      bigint references org.staff
);
create index on org.staff_name_change (staff_id);

create function org.today() returns date language sql stable
  return (now() at time zone 'Asia/Bangkok')::date;

-- Which shops a person may enter. Asked before a scope is set, because that needs a shop. Only ids.
create function org.shops_of(staff bigint) returns setof bigint language sql stable security definer set search_path = '' as $$
  select distinct p.shop_id from org.staff_shop p join org.staff s on s.id = p.staff_id
  where s.id = $1 and s.active and (p.valid_until is null or p.valid_until >= org.today()) order by p.shop_id
$$;

-- May the one who works in this transaction change what all shops share about a person: name, licence, active?
-- Only an owner of every other shop where that person still works. Yes or no, and no without a scope.
create function org.owns_other_shops_of(staff bigint) returns boolean language sql stable security definer set search_path = '' as $$
  select org.shop() is not null and not exists (
    select from org.staff_shop p where p.staff_id = $1 and p.shop_id <> org.shop() and (p.valid_until is null or p.valid_until >= org.today())
      and not exists (select from org.staff_shop o join org.staff s on s.id = o.staff_id
        where o.shop_id = p.shop_id and o.role = 'owner' and s.active and (o.valid_until is null or o.valid_until >= org.today())
          and s.id = nullif(current_setting('pf.staff_id', true), '')::pg_catalog.int8))
$$;

-- Each shop that has an owner keeps one: active, without a last day, and allowed to manage the shop. It runs as
-- the owner of the tables, because closing a person can take the owner of a shop that this transaction cannot see.
-- The lock lets one such change through at a time, or two owners who remove each other would both succeed.
-- +goose StatementBegin
create function org.keep_owner() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  person pg_catalog.int8 := case when tg_table_name = 'staff' then to_jsonb(old) ->> 'id' else to_jsonb(coalesce(old, new)) ->> 'staff_id' end;
  shop   pg_catalog.int8 := to_jsonb(coalesce(old, new)) ->> 'shop_id'; -- null for staff: every shop of that person
begin
  perform from org.organization for no key update;
  if exists (
    select from org.shop h where (h.id = shop or shop is null and exists (
        select from org.staff_shop p where p.shop_id = h.id and p.staff_id = person and p.role = 'owner'))
      and not exists (select from org.staff_shop p join org.staff s on s.id = p.staff_id
        where p.shop_id = h.id and p.role = 'owner' and p.valid_until is null and s.active
          and not exists (select from org.staff_permission c where c.shop_id = h.id and c.staff_id = s.id and c.permission = 'manage-shop' and not c.allowed))
  ) then
    raise exception 'a shop keeps an owner' using errcode = 'restrict_violation', constraint = 'shop_keeps_owner';
  end if;
  return null;
end $$;
-- +goose StatementEnd
create trigger keep_owner after update on org.staff for each row when (old.active and not new.active) execute function org.keep_owner();
create trigger keep_owner after update or delete on org.staff_shop for each row when (old.role = 'owner') execute function org.keep_owner();
create trigger keep_owner after insert or update on org.staff_permission for each row
  when (new.permission = 'manage-shop' and not new.allowed) execute function org.keep_owner();

-- Two active people of one shop never have the same name: nobody could tell them apart on a bill, and it stops a
-- request that is sent twice. A unique index cannot hold it, because the name is in org.staff and the shop in
-- org.staff_shop. So this looks after the same lock as above: two at the same moment come one after the other. It
-- looks in this shop, and in the others where the person still works: whoever changes the name owns those too
-- (org.owns_other_shops_of). Of a shop where the work has ended it says nothing, because its owner may be somebody else.
-- +goose StatementBegin
create function org.keep_name() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  person pg_catalog.int8 := to_jsonb(new) ->> case when tg_table_name = 'staff' then 'id' else 'staff_id' end;
begin
  perform from org.organization for no key update;
  if exists (
    select from org.staff s join org.staff_shop p on p.staff_id = s.id
      join org.staff_shop q on q.shop_id = p.shop_id and q.staff_id <> s.id join org.staff o on o.id = q.staff_id
    where s.id = person and s.active and o.active and o.name = s.name
      and (p.shop_id = org.shop() or (p.valid_until is null or p.valid_until >= org.today()) and (q.valid_until is null or q.valid_until >= org.today()))
  ) then
    raise exception 'two people of a shop are called the same' using errcode = 'unique_violation', constraint = 'staff_name_once';
  end if;
  return null;
end $$;
-- +goose StatementEnd
create trigger keep_name after update on org.staff for each row
  when (new.active and (not old.active or old.name is distinct from new.name)) execute function org.keep_name();
create trigger keep_name after insert or update on org.staff_shop for each row execute function org.keep_name();

create trigger trace after insert or update or delete on org.staff for each row execute function platform.trace('licensed', 'active', 'sales_scope');
create trigger trace after insert or update or delete on org.staff_shop for each row execute function platform.trace('staff_id', 'role', 'valid_until');
create trigger trace after insert or update or delete on org.staff_permission for each row execute function platform.trace('staff_id', 'permission', 'allowed');
create trigger trace after update or delete on org.staff_name_change for each row execute function platform.trace('staff_id');

alter table org.staff enable row level security;
alter table org.staff_shop enable row level security;
alter table org.staff_permission enable row level security;
alter table org.staff_name_change enable row level security;
create policy share on org.staff using (organization_id = (select org.organization()));
create policy share on org.staff_name_change using (organization_id = (select org.organization()));
create policy see on org.staff_shop for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.staff_shop for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on org.staff_shop for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy remove on org.staff_shop for delete using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on org.staff_permission for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.staff_permission for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on org.staff_permission for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy remove on org.staff_permission for delete using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));

grant select, insert, update on org.staff to pharmaflow_app; -- closed, never removed
grant select, insert, update, delete on org.staff_shop, org.staff_permission to pharmaflow_app;
grant insert on org.staff_name_change to pharmaflow_app;
grant execute on function org.today(), org.shops_of(bigint), org.owns_other_shops_of(bigint) to pharmaflow_app;

-- +goose Down
drop table org.staff_name_change, org.staff_permission, org.staff_shop, org.staff;
drop function org.keep_name(), org.keep_owner(), org.owns_other_shops_of(bigint), org.shops_of(bigint), org.today();
