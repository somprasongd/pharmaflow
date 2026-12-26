-- +goose Up
-- The step after the weekly comparison: files without a row are removed (docs/design/08-tech-stack.md section 11).
alter table platform.file_check
  add column removed          bigint,      -- files without a row that were removed after this comparison
  add column removal_ended_at timestamptz, -- null: not looked at yet, or it goes on
  add column marker           uuid,        -- the random number that this database wrote into the storage last
  add column alone            boolean,     -- and it was still there: nobody else compared since. Null: not known
  -- Why nothing may be removed after this comparison. Null: it may. The limits are in section 11.
  add column kept_because     text generated always as (case
    when outcome is null or finished_at is null and outcome <> 'unreachable' or files is null and outcome <> 'unreachable' then 'not_finished'
    when outcome in ('many_missing', 'unreachable') then outcome
    when alone is not true then 'other_database'
    when rows_checked = 0 then 'no_rows'
    when missing + damaged + unreadable > 5 or (missing + damaged + unreadable) * 10 > rows_checked then 'problems'
    when loose > 5 and loose * 10 > files then 'too_many'
  end) stored;

-- As in 00020. When the file is stored again, its 30 days begin again too.
create or replace function platform.claim_file(storage_key text) returns bigint
  language sql security definer set search_path = '' as $$
  with claimed as (select platform.new_claim($1, org.shop()) as id where org.shop() is not null),
    again as (delete from platform.file_loose l using claimed c where l.storage_key = $1 and c.id is not null)
  select c.id from claimed c $$;

-- The files that may go now, the oldest first. Only functions of the owner use it.
create function platform.removable() returns table (storage_key text) language sql stable set search_path = '' as $$
  select l.storage_key from platform.file_loose l join platform.file_check c on l.epoch = c.epoch and l.seen = c.started_at
  where (c.written::pg_catalog.text::pg_catalog.numeric % 4294967296)::pg_catalog.text = c.xmin::pg_catalog.text
    and c.finished_at is not null and c.kept_because is null and coalesce(c.removed, 0) < 100
    and l.times >= 4 and l.first_seen <= pg_catalog.clock_timestamp() - interval '30 days'
    and not exists (select from platform.file_object f where f.storage_key = l.storage_key and f.deleted_at is null)
  order by l.first_seen, l.storage_key $$;

-- As in 00020, with the conditions of removable(): the last comparison must allow it, and no more than 100 go after one.
-- +goose StatementBegin
create or replace function platform.claim_removal(storage_key text) returns bigint
  language plpgsql security definer set search_path = '' as $$
begin
  if org.shop() is not null then
    return null;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 14)); -- before the look at the rows
  if not exists (select from platform.removable() r where r.storage_key = $1) then
    return null;
  end if;
  return platform.new_claim($1, null);
end $$;
-- +goose StatementEnd

-- What the weekly job removes next. Nothing in the transaction of a shop.
create function platform.files_to_remove() returns table (storage_key text)
  language sql stable security definer set search_path = '' as $$
  select r.storage_key from platform.removable() r where org.shop() is null
  limit (select 100 - coalesce(c.removed, 0) from platform.file_check c) $$;

-- Takes the place of end_removal when the file is gone: it is counted once for each claim, its mark goes, and each row
-- that had it gets an entry in the audit log of its group, with the number of the row and not the name of the file.
-- Nothing happens without such a claim, and in the transaction of a shop. After a restore the row of file_check stays as
-- pg_restore wrote it, or nobody would know.
-- +goose StatementBegin
create function platform.file_removed(claim bigint) returns void
  language plpgsql security definer set search_path = '' as $$
declare
  gone pg_catalog.text;
  e    platform.audit_log;
begin
  delete from platform.file_claim c where c.id = $1 and c.removing and org.shop() is null returning c.storage_key into gone;
  if not found then
    return;
  end if;
  delete from platform.file_loose l where l.storage_key = gone;
  update platform.file_check c set removed = coalesce(c.removed, 0) + 1, written = pg_catalog.pg_current_xact_id()
    where (c.written::pg_catalog.text::pg_catalog.numeric % 4294967296)::pg_catalog.text = c.xmin::pg_catalog.text;
  e.change := 'event';
  e.action := 'file.removed';
  e.entity := 'platform.file_object';
  for e.entity_id, e.organization_id, e.legal_entity_id, e.shop_id in
    select o.id, o.organization_id, o.legal_entity_id, o.shop_id from platform.file_object o where o.storage_key = gone loop
    perform platform.add_entry(e);
  end loop;
end $$;
-- +goose StatementEnd

-- Forgets the marks of files that a complete list no longer had. Seen is the start of that comparison, or a time before
-- all of them to begin every count anew.
create function platform.forget_files(seen timestamptz) returns void language sql security definer set search_path = '' as $$
  delete from platform.file_loose l where l.seen <> $1 and org.shop() is null $$;
grant execute on function platform.files_to_remove(), platform.file_removed(bigint), platform.forget_files(timestamptz) to pharmaflow_app;

-- +goose Down
drop function platform.forget_files(timestamptz), platform.file_removed(bigint), platform.files_to_remove();
create or replace function platform.claim_file(storage_key text) returns bigint
  language sql security definer set search_path = '' as $$ select platform.new_claim($1, org.shop()) where org.shop() is not null $$;
-- +goose StatementBegin
create or replace function platform.claim_removal(storage_key text) returns bigint
  language plpgsql security definer set search_path = '' as $$
begin
  if org.shop() is not null then
    return null;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 14)); -- before the look at the rows
  if exists (select from platform.file_object f where f.storage_key = $1 and f.deleted_at is null)
    or not exists (select from platform.file_loose l join platform.file_check c on l.epoch = c.epoch and l.seen = c.started_at
      where (c.written::pg_catalog.text::pg_catalog.numeric % 4294967296)::pg_catalog.text = c.xmin::pg_catalog.text
      and l.storage_key = $1 and l.times >= 4 and l.first_seen <= pg_catalog.clock_timestamp() - interval '30 days') then
    return null;
  end if;
  return platform.new_claim($1, null);
end $$;
-- +goose StatementEnd
drop function platform.removable();
alter table platform.file_check drop column kept_because, drop column alone, drop column marker, drop column removal_ended_at, drop column removed;
