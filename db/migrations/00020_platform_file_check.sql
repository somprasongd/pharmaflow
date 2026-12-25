-- +goose Up
-- The weekly comparison of files with their rows, and who may claim the name of a file
-- (docs/design/08-tech-stack.md section 11).
alter table platform.file_claim add column shop_id bigint references org.shop; -- the shop that stores. Null: a removal

-- Files that had no row when the storage was last listed. The program may read it: it can list the storage too.
create table platform.file_loose (
  storage_key text primary key,
  modified    timestamptz not null, -- as the storage says. Stored again, the count begins again
  first_seen  timestamptz not null,
  times       integer not null,     -- in how many comparisons, so that a clock that is wrong for a day does not count as 30 days
  seen        timestamptz not null, -- the comparison that saw it last, by its start
  epoch       uuid not null         -- as in file_check
);
grant select on platform.file_loose to pharmaflow_app;
alter table platform.file_loose enable row level security;
create policy job on platform.file_loose using (org.shop() is null); -- not for the transaction of a shop

-- The last comparison, for the page with the health of the system (OPS-04): one row. Null: not known.
create table platform.file_check (
  only_one     boolean primary key default true check (only_one),
  epoch        uuid,                      -- another one after a backup was restored
  written      xid8,                      -- who wrote the row. Differs from xmin when pg_restore did
  turn         bigint not null default 0, -- goes up when a program begins or goes on, so that one that was overtaken saves nothing
  busy_until   timestamptz,               -- nobody else goes on before this
  started_at   timestamptz,
  finished_at  timestamptz,               -- null: not finished, the next one goes on after the row after_id
  outcome      text check (outcome in ('good', 'problems', 'many_missing', 'unreachable')), -- null: it goes on, or it broke off
  after_id     bigint not null default 0,
  files        bigint,
  loose        bigint, -- of these, files without a row
  rows_checked bigint,
  missing      bigint, -- of these, rows without their file
  damaged      bigint,
  unreadable   bigint  -- the storage works, but not for this file
);
insert into platform.file_check default values;
grant select, update on platform.file_check to pharmaflow_app;
alter table platform.file_check enable row level security;
create policy job on platform.file_check using (org.shop() is null);

-- The part that both sides share. The number of a claim cannot be guessed, so only its maker can end it. Shop null: a
-- removal. A claim lasts an hour, also when the clock was set back after it was made: from the first look after that.
drop function platform.claim_file(text, boolean);
-- +goose StatementBegin
create function platform.new_claim(storage_key text, shop bigint) returns bigint
  language plpgsql set search_path = '' as $$
declare
  claimed pg_catalog.int8;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 14));
  delete from platform.file_claim where id in
    (select c.id from platform.file_claim c where c.until <= pg_catalog.clock_timestamp() for update skip locked);
  update platform.file_claim c set until = pg_catalog.clock_timestamp() + interval '1 hour'
    where c.storage_key = $1 and c.until > pg_catalog.clock_timestamp() + interval '1 hour';
  if exists (select from platform.file_claim c where c.storage_key = $1 and (c.removing or $2 is null) and c.until > pg_catalog.clock_timestamp()) then
    return null;
  end if;
  insert into platform.file_claim (id, storage_key, removing, shop_id, until) overriding system value
    values (('x0' || pg_catalog.right(pg_catalog.replace(pg_catalog.gen_random_uuid()::pg_catalog.text, '-', ''), 15))::pg_catalog.bit(64)::pg_catalog.int8,
      $1, $2 is null, $2, pg_catalog.clock_timestamp() + interval '1 hour') returning id into claimed;
  return claimed;
end $$;
-- +goose StatementEnd

-- For the shop of the transaction, before it stores a file. Null: the file is being removed.
create function platform.claim_file(storage_key text) returns bigint
  language sql security definer set search_path = '' as $$ select platform.new_claim($1, org.shop()) where org.shop() is not null $$;

-- For the weekly job only. Null: not now, and always null in the transaction of a shop, so that no request learns or
-- blocks anything with it. A file can go only when no row of any shop or group has it, nobody stores it, it was without a
-- row for 30 days and in at least four comparisons, and the last one saw it too. Until the first comparison after a
-- restore nothing can go, because the marks are as old as the backup.
-- Somebody who has the database account of the program can open a transaction without a shop. With the hash of a file
-- that is not secret, such a person can find out here and in note_files whether anybody has it, and after telling
-- note_files about it for 30 days keep it from being stored, an hour at a time.
-- +goose StatementBegin
create function platform.claim_removal(storage_key text) returns bigint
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

-- +goose StatementBegin
create or replace function platform.add_file(claim bigint, kind text, storage_key text, mime text, size bigint, encryption_key bytea) returns bigint
  language plpgsql security definer set search_path = '' as $$
declare
  added pg_catalog.int8;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($3, 14));
  delete from platform.file_claim c
    where c.id = $1 and c.storage_key = $3 and c.shop_id = org.shop() and not c.removing and c.until > pg_catalog.clock_timestamp();
  if not found then
    return null;
  end if;
  insert into platform.file_object (organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size, encryption_key)
    values (org.organization(), org.legal_entity(), org.shop(), $2, $3, $4, $5, $6) returning id into added;
  return added;
exception when integrity_constraint_violation then
  raise exception 'a file breaks a rule of its table'; -- without values, as before: the row has the key
end $$;
-- +goose StatementEnd

-- Remembers which of these files, which are in the storage, have no row of any shop or group, and says how many. Seen is
-- the start of the comparison. A folder that changes meanwhile can give a name twice. Nothing happens in the transaction of a shop.
create function platform.note_files(names text[], modified timestamptz[], seen timestamptz, epoch uuid) returns bigint
  language sql security definer set search_path = '' as $$
  with listed as (
    select l.file, pg_catalog.max(l.modified) as modified, exists (select from platform.file_object f where f.storage_key = l.file and f.deleted_at is null) as used
    from unnest($1, $2) l (file, modified) where org.shop() is null group by l.file
  ), found as (delete from platform.file_loose o using listed l where o.storage_key = l.file and l.used), noted as (
    insert into platform.file_loose as o (storage_key, modified, first_seen, times, seen, epoch)
      select l.file, l.modified, pg_catalog.clock_timestamp(), 1, $3, $4 from listed l where not l.used
    on conflict (storage_key) do update set modified = excluded.modified, seen = excluded.seen, epoch = excluded.epoch,
      first_seen = case when o.modified = excluded.modified and o.epoch = excluded.epoch then o.first_seen else excluded.first_seen end,
      times = case when o.modified = excluded.modified and o.epoch = excluded.epoch then o.times + (o.seen <> excluded.seen)::pg_catalog.int4 else 1 end
    returning 1
  ) select pg_catalog.count(*) from noted $$;

-- The next files that must be there, of all shops and groups, few at a time because a slow storage takes minutes for each. No row in the transaction of a shop. It shows no kind and no key.
create function platform.files_to_check(after bigint) returns table (id bigint, storage_key text)
  language sql stable security definer set search_path = '' as $$
  select f.id, f.storage_key from platform.file_object f where f.id > $1 and f.deleted_at is null and org.shop() is null order by f.id limit 5 $$;

grant execute on function platform.claim_file(text), platform.claim_removal(text),
  platform.note_files(text[], timestamptz[], timestamptz, uuid), platform.files_to_check(bigint) to pharmaflow_app;

-- +goose Down
drop function platform.files_to_check(bigint), platform.note_files(text[], timestamptz[], timestamptz, uuid),
  platform.claim_removal(text), platform.claim_file(text), platform.new_claim(text, bigint);
drop table platform.file_check, platform.file_loose;
alter table platform.file_claim drop column shop_id;
-- +goose StatementBegin
create function platform.claim_file(storage_key text, removing boolean) returns bigint
  language plpgsql security definer set search_path = '' as $$
declare
  claimed pg_catalog.int8;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 14));
  delete from platform.file_claim where id in
    (select c.id from platform.file_claim c where c.until <= pg_catalog.clock_timestamp() for update skip locked);
  if exists (select from platform.file_claim c where c.storage_key = $1 and (c.removing or $2) and c.until > pg_catalog.clock_timestamp())
    or $2 and exists (select from platform.file_object f where f.storage_key = $1 and f.deleted_at is null) then
    return null;
  end if;
  insert into platform.file_claim (storage_key, removing, until)
    values ($1, $2, pg_catalog.clock_timestamp() + interval '1 hour') returning id into claimed;
  return claimed;
end $$;
-- +goose StatementEnd
-- +goose StatementBegin
create or replace function platform.add_file(claim bigint, kind text, storage_key text, mime text, size bigint, encryption_key bytea) returns bigint
  language plpgsql security definer set search_path = '' as $$
declare
  added pg_catalog.int8;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($3, 14));
  delete from platform.file_claim c where c.id = $1 and c.storage_key = $3 and not c.removing and c.until > pg_catalog.clock_timestamp();
  if not found then
    return null;
  end if;
  insert into platform.file_object (organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size, encryption_key)
    values (org.organization(), org.legal_entity(), org.shop(), $2, $3, $4, $5, $6) returning id into added;
  return added;
exception when integrity_constraint_violation then
  raise exception 'a file breaks a rule of its table'; -- without values, as before: the row has the key
end $$;
-- +goose StatementEnd
grant execute on function platform.claim_file(text, boolean) to pharmaflow_app;
