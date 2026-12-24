-- +goose Up
-- Who did what, when, before and after, and why (SYS-06). The server has no right at all on this table:
-- the two functions below write it as its owner. What belongs to one shop has all three ids, what
-- belongs to a legal entity has two, and the rest belongs to the group.
create table platform.audit_log (
  id              bigint generated always as identity primary key,
  created_at      timestamptz not null default now(), -- when the transaction on the server began
  organization_id bigint not null references org.organization,
  legal_entity_id bigint references org.legal_entity,
  shop_id         bigint,
  staff_id        bigint, -- no foreign key: there is no table yet. One that is added later says "not valid"
  job             text,   -- or the name of a system job, which has no staff member
  device_id       bigint, -- null: not known. No foreign key, as with staff_id
  action          text not null check (action ~ '^[a-z_]+([.][a-z_]+)+$'), -- no room for names or numbers of people
  reason          text check (reason ~ '\S'),
  entity          text,   -- the table: org.shop. Null: an event that is not about one row
  entity_id       bigint check (entity_id > 0),
  before          jsonb,  -- the values of the columns that the trigger names. An update has only what changed
  after           jsonb,
  other_columns   text[], -- what else an update changed, without the values
  foreign key (legal_entity_id, shop_id) references org.shop (legal_entity_id, id),
  check (shop_id is null or legal_entity_id is not null),
  check ((entity is null) = (entity_id is null)),
  check (num_nonnulls(staff_id, job) = 1)
);
-- No policy: the first screen that shows entries adds the right to read, a policy, and says who may.
alter table platform.audit_log enable row level security;

-- Every table gets this trigger, with the columns whose values an entry may hold:
--   create trigger trace after insert or update or delete on org.shop for each row execute function platform.trace('name');
-- It writes the entry from the row itself, and refuses the change when the transaction did not say what
-- it does (audit.Do). A migration, which runs as the owner of the tables, need not say it.
-- +goose StatementBegin
create function platform.trace() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  old_row jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) else '{}' end;
  new_row jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) else '{}' end;
  one     jsonb := case when tg_op <> 'DELETE' then new_row else old_row end;
  shown   text[] := coalesce(tg_argv, '{}'); -- null when the trigger names no column
  e       platform.audit_log;
begin
  e.action := nullif(current_setting('pf.action', true), '');
  if e.action is null then
    if session_user = current_user then
      return null;
    end if;
    raise exception '% on %.%: say what is done with audit.Do first', lower(tg_op), tg_table_schema, tg_table_name;
  end if;
  if tg_op = 'UPDATE' and (old_row -> 'id', old_row -> 'shop_id', old_row -> 'legal_entity_id', old_row -> 'organization_id')
      is distinct from (new_row -> 'id', new_row -> 'shop_id', new_row -> 'legal_entity_id', new_row -> 'organization_id') then
    raise exception 'a row of %.% keeps its id and its shop', tg_table_schema, tg_table_name;
  end if;
  if old_row = new_row then
    return null;
  end if;

  select jsonb_object_agg(key, old_row -> key) filter (where key = any (shown) and tg_op <> 'INSERT'),
    jsonb_object_agg(key, new_row -> key) filter (where key = any (shown) and tg_op <> 'DELETE'),
    array_agg(key order by key) filter (where key <> all (shown) and tg_op = 'UPDATE')
  into e.before, e.after, e.other_columns
  from jsonb_object_keys(one) key where old_row -> key is distinct from new_row -> key;

  e.entity_id := one ->> 'id';
  e.shop_id := one ->> case when tg_table_schema = 'org' and tg_table_name = 'shop' then 'id' else 'shop_id' end;
  e.legal_entity_id := one ->> case when tg_table_schema = 'org' and tg_table_name = 'legal_entity' then 'id' else 'legal_entity_id' end;
  e.organization_id := one ->> case when tg_table_schema = 'org' and tg_table_name = 'organization' then 'id' else 'organization_id' end;
  if e.shop_id is not null then
    select s.organization_id, s.legal_entity_id into e.organization_id, e.legal_entity_id from org.scope_of(e.shop_id) s;
  elsif e.legal_entity_id is not null then
    e.organization_id := coalesce(e.organization_id, org.organization()); -- a database has one group
  end if;
  if e.entity_id is null or e.organization_id is null then
    raise exception '%.% needs an id, and a shop, legal entity or organization', tg_table_schema, tg_table_name;
  end if;
  select n.nspname || '.' || c.relname into e.entity from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where c.oid = coalesce(pg_partition_root(tg_relid), tg_relid);

  insert into platform.audit_log (organization_id, legal_entity_id, shop_id, staff_id, job, device_id, action, reason, entity, entity_id, before, after, other_columns)
  values (e.organization_id, e.legal_entity_id, e.shop_id, nullif(current_setting('pf.staff_id', true), '')::bigint,
    nullif(current_setting('pf.job', true), ''), nullif(current_setting('pf.device_id', true), '')::bigint,
    e.action, nullif(current_setting('pf.reason', true), ''), e.entity, e.entity_id, e.before, e.after, e.other_columns);
  return null;
end $$;
-- +goose StatementEnd

-- What happened without a change of a row: a wrong PIN, a file that was opened, an export. It belongs to
-- the shop of the transaction and holds no values.
-- +goose StatementBegin
create function platform.trace_event(action text, reason text, entity text, entity_id bigint) returns void
  language plpgsql security definer set search_path = '' as $$
begin
  if $3 is not null and not exists (select from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and not c.relispartition and n.nspname || '.' || c.relname = $3) then
    raise exception 'an event is about a table with its schema, written as it is, or about no row';
  end if;
  insert into platform.audit_log (organization_id, legal_entity_id, shop_id, staff_id, job, device_id, action, reason, entity, entity_id)
  values (org.organization(), org.legal_entity(), org.shop(), nullif(current_setting('pf.staff_id', true), '')::bigint,
    nullif(current_setting('pf.job', true), ''), nullif(current_setting('pf.device_id', true), '')::bigint, $1, $2, $3, $4);
end $$;
-- +goose StatementEnd
grant execute on function platform.trace_event(text, text, text, bigint) to pharmaflow_app;

-- +goose Down
drop function platform.trace_event(text, text, text, bigint), platform.trace();
drop table platform.audit_log;
