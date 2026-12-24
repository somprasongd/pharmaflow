-- +goose Up
-- Who did what, when, before and after, and why (SYS-06). The server has no right at all on this table:
-- the functions below write it as its owner. What belongs to one shop has all three ids, what belongs to a
-- legal entity has two, and the rest belongs to the group.
create table platform.audit_log (
  id              bigint generated always as identity primary key,
  created_at      timestamptz not null default now(), -- when the transaction on the server began
  organization_id bigint not null references org.organization,
  legal_entity_id bigint references org.legal_entity,
  shop_id         bigint,
  staff_id        bigint, -- no foreign key: there is no table yet. One that is added later says "not valid"
  job             text,   -- or the name of a system job, which has no staff member
  device_id       bigint, -- null: not known. No foreign key, as with staff_id
  action          text not null,
  reason          text,
  change          text not null check (change in ('insert', 'update', 'delete', 'event')), -- event: no row changed
  entity          text,   -- the table: org.shop. Null: an event that is not about one row
  entity_id       bigint,
  before          jsonb,  -- the values of the columns that the trigger names. An update has only what changed
  after           jsonb,
  other_columns   text[], -- what else an update changed, without the values
  foreign key (legal_entity_id, shop_id) references org.shop (legal_entity_id, id),
  check (shop_id is null or legal_entity_id is not null),
  check (num_nonnulls(entity, entity_id) = 2 or num_nonnulls(entity, entity_id) = 0 and change = 'event')
);
-- No policy: the first screen that shows entries adds the right to read, a policy, and says who may.
alter table platform.audit_log enable row level security;

-- The functions run as the owner, so they write pg_catalog before every type and table of PostgreSQL. A name
-- without a schema may be something that the server created (SYS-06/S11).

-- The only place that writes an entry. It adds who did it, and refuses here what is wrong, because the
-- message of a constraint would show the whole entry.
-- +goose StatementBegin
create function platform.add_entry(e platform.audit_log) returns void language plpgsql security definer set search_path = '' as $$
begin
  e.staff_id := nullif(current_setting('pf.staff_id', true), '')::bigint;
  e.job := nullif(current_setting('pf.job', true), '');
  e.device_id := nullif(current_setting('pf.device_id', true), '')::bigint;
  e.reason := nullif(e.reason, '');
  if num_nonnulls(e.staff_id, e.job) <> 1 then
    raise exception 'an entry needs either a staff member or a system job';
  elsif e.action is null or e.action !~ '^[a-z_]+([.][a-z_]+)+$' then -- no room for names or numbers of people
    raise exception 'an action is written in small letters, such as shop.renamed';
  elsif e.reason !~ '\S' or char_length(e.reason) > 500 then
    raise exception 'the reason is blank or longer than 500 characters';
  elsif e.organization_id is null then
    raise exception 'an entry needs a shop, legal entity or organization';
  elsif num_nonnulls(e.entity, e.entity_id) = 1 or e.entity_id <= 0 or e.change <> 'event' and e.entity_id is null then
    raise exception 'an entry about a row needs its table and an id above 0';
  end if;
  insert into platform.audit_log (organization_id, legal_entity_id, shop_id, staff_id, job, device_id, action, reason, change, entity, entity_id, before, after, other_columns)
  values (e.organization_id, e.legal_entity_id, e.shop_id, e.staff_id, e.job, e.device_id, e.action, e.reason, e.change, e.entity, e.entity_id, e.before, e.after, e.other_columns);
end $$;
-- +goose StatementEnd

-- Every table gets this trigger, with the columns whose values an entry may hold:
--   create trigger trace after insert or update or delete on org.shop for each row execute function platform.trace('name');
-- It writes the entry from the row itself, and refuses the change when the transaction did not say what
-- it does (audit.Do). Only a migration need not say it: it runs as the owner of the tables, and for no shop.
-- +goose StatementBegin
create function platform.trace() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  -- a save changes these three every time, and they say nothing that the entry does not
  old_row pg_catalog.jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - array['updated_at', 'updated_by', 'version'] else '{}' end;
  new_row pg_catalog.jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - array['updated_at', 'updated_by', 'version'] else '{}' end;
  one     pg_catalog.jsonb := case when tg_op <> 'DELETE' then new_row else old_row end;
  shown   pg_catalog.text[] := coalesce(tg_argv, '{}'); -- null when no column is named
  own     pg_catalog.text := case when tg_table_schema = 'org' then tg_table_name else '' end; -- a shop, legal entity or group itself
  e       platform.audit_log;
begin
  e.action := nullif(current_setting('pf.action', true), '');
  if e.action is null and session_user = current_user and coalesce(current_setting('pf.shop_id', true), '') = '' then
    return null;
  end if;
  select n.nspname || '.' || c.relname into e.entity from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where c.oid = coalesce(pg_partition_root(tg_relid), tg_relid);
  if e.action is null then
    raise exception '% on %: say what is done with audit.Do first', lower(tg_op), e.entity;
  elsif tg_op = 'DELETE' and own in ('shop', 'legal_entity', 'organization') then
    raise exception '% is closed, not removed: its entries stay for ever', e.entity;
  elsif tg_op = 'UPDATE' and (old_row -> 'id', old_row -> 'shop_id', old_row -> 'legal_entity_id', old_row -> 'organization_id')
      is distinct from (new_row -> 'id', new_row -> 'shop_id', new_row -> 'legal_entity_id', new_row -> 'organization_id') then
    raise exception 'a row of % keeps its id and its shop', e.entity;
  elsif old_row = new_row then
    return null;
  end if;

  select jsonb_object_agg(key, old_row -> key) filter (where key = any (shown) and tg_op <> 'INSERT'),
    jsonb_object_agg(key, new_row -> key) filter (where key = any (shown) and tg_op <> 'DELETE'),
    array_agg(key order by key) filter (where key <> all (shown) and tg_op = 'UPDATE')
  into e.before, e.after, e.other_columns
  from jsonb_object_keys(one) key where old_row -> key is distinct from new_row -> key;

  e.change := lower(tg_op);
  e.reason := current_setting('pf.reason', true);
  e.entity_id := one ->> 'id';
  e.shop_id := one ->> case own when 'shop' then 'id' else 'shop_id' end;
  e.legal_entity_id := one ->> case own when 'legal_entity' then 'id' else 'legal_entity_id' end;
  e.organization_id := one ->> case own when 'organization' then 'id' else 'organization_id' end;
  if e.shop_id is not null then
    select s.organization_id, s.legal_entity_id into e.organization_id, e.legal_entity_id from org.scope_of(e.shop_id) s;
  elsif e.legal_entity_id is not null then
    e.organization_id := coalesce(e.organization_id, org.organization()); -- a database has one group
  end if;
  perform platform.add_entry(e);
  return null;
end $$;
-- +goose StatementEnd

-- What happened without a change of a row: a wrong PIN, a file that was opened, an export. It belongs to
-- the shop of the transaction and holds no values.
-- +goose StatementBegin
create function platform.trace_event(action text, reason text, entity text, entity_id bigint) returns void
  language plpgsql security definer set search_path = '' as $$
declare
  e platform.audit_log;
begin
  if $3 is not null and not exists (select from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and not c.relispartition and n.nspname || '.' || c.relname = $3) then
    raise exception 'an event is about a table with its schema, written as it is, or about no row';
  end if;
  e.change := 'event';
  e.action := $1;
  e.reason := $2;
  e.entity := $3;
  e.entity_id := $4;
  e.organization_id := org.organization();
  e.legal_entity_id := org.legal_entity();
  e.shop_id := org.shop();
  perform platform.add_entry(e);
end $$;
-- +goose StatementEnd
grant execute on function platform.trace_event(text, text, text, bigint) to pharmaflow_app;

-- +goose Down
drop function platform.trace_event(text, text, text, bigint), platform.trace(), platform.add_entry(platform.audit_log);
drop table platform.audit_log;
