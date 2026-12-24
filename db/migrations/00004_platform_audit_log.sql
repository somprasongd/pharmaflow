-- +goose Up
-- Who did what, when, before and after, and why (SYS-06). The server may only add. What belongs to one
-- shop has all three ids, what belongs to a legal entity has two, and the rest belongs to the group.
create table platform.audit_log (
  id              bigint generated always as identity primary key,
  created_at      timestamptz not null default now(), -- when the transaction began
  organization_id bigint not null references org.organization,
  legal_entity_id bigint references org.legal_entity,
  shop_id         bigint,
  staff_id        bigint, -- no foreign key: there is no table yet. One that is added later says "not valid"
  job             text,   -- or the name of a system job, which has no staff member
  device_id       bigint, -- null: not known. No foreign key, as with staff_id
  action          text not null check (action ~ '^[a-z_]+([.][a-z_]+)+$'), -- no room for names or numbers of people
  entity          text not null, -- the table: org.shop
  entity_id       bigint,        -- null: not about one row
  before          jsonb,         -- both hold only the columns that changed
  after           jsonb,
  reason          text check (reason ~ '\S'),
  foreign key (legal_entity_id, shop_id) references org.shop (legal_entity_id, id),
  check (shop_id is null or legal_entity_id is not null),
  check (num_nonnulls(staff_id, job) = 1)
);
create index on platform.audit_log (entity, entity_id, created_at);

-- No policy and no right to read, change or remove. The first screen that shows entries adds the right
-- to read and says who may.
alter table platform.audit_log enable row level security;
create policy add on platform.audit_log for insert with check (organization_id = (select org.organization())
  and (legal_entity_id is null or legal_entity_id = (select org.legal_entity()))
  and (shop_id is null or shop_id = (select org.shop()) and shop_id = any ((select org.shops())::bigint[])));
grant insert (organization_id, legal_entity_id, shop_id, staff_id, job, device_id, action, entity, entity_id,
  before, after, reason) on platform.audit_log to pharmaflow_app; -- not id and created_at

-- A deferred trigger on each table that needs a trace, with the columns whose values an entry may hold.
-- It runs when the transaction is saved, and refuses a changed row that has no entry. Both functions
-- read what the server may not, so they run as the owner. Work of the owner, such as a migration, is
-- not the work of a person in the shop and passes.
-- +goose StatementBegin
create function platform.needs_trace() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  changed jsonb := case tg_op when 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
begin
  if session_user = 'pharmaflow_app' and not exists (
    select from platform.audit_log l where l.entity = tg_table_schema || '.' || tg_table_name
      and l.entity_id = (changed ->> 'id')::bigint and l.created_at = now()) then
    raise exception '% of %.% % leaves no trace: call audit.Write for this row in the same transaction',
      lower(tg_op), tg_table_schema, tg_table_name, changed ->> 'id';
  end if;
  return null;
end $$;
-- +goose StatementEnd

-- An entry never leaves again, so a value goes in only when the migration of its table allows it.
-- +goose StatementBegin
create function platform.check_trace() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  refused text;
begin
  if session_user <> 'pharmaflow_app' then
    return new;
  end if;
  if to_regclass(new.entity) is null then
    raise exception 'an entry is about a table with its schema, and there is no %', new.entity;
  end if;
  select v.key into refused
  from (select * from jsonb_each(new.before) union all select * from jsonb_each(new.after)) v
  where jsonb_typeof(v.value) in ('object', 'array') or not exists (
    select from pg_catalog.pg_trigger t
    where t.tgrelid = to_regclass(new.entity) and t.tgfoid = 'platform.needs_trace()'::regprocedure
      and v.key <> '' and v.key = any (string_to_array(encode(t.tgargs, 'escape'), '\000'))) -- the last one is ''
  limit 1;
  if found then
    raise exception 'an entry may not hold the value of %.%: name the column in the trigger of the table, unless it is private', new.entity, refused;
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger check_trace before insert on platform.audit_log for each row execute function platform.check_trace();

-- +goose Down
drop table platform.audit_log;
drop function platform.check_trace(), platform.needs_trace();
