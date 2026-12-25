-- +goose Up
-- Who stores or removes a file at this moment. The storage can be slow, so no transaction is open while it works, and a
-- lock would be gone. A claim is saved first instead. It ends by itself: a program that was killed cannot give it up
-- (docs/design/08-tech-stack.md section 11).
create table platform.file_claim (
  id          bigint generated always as identity primary key,
  storage_key text not null check (storage_key ~ '^[0-9a-f]{64}$'),
  removing    boolean not null, -- false: storing. Many may store the same content at once
  until       timestamptz not null
);
create index on platform.file_claim (storage_key);
create index on platform.file_object (storage_key);
alter table platform.file_claim enable row level security; -- without a policy: only the functions below reach it

-- Claims a name before the storage is asked, for an hour, which is much longer than anything there may take. Null: not
-- now. Nobody stores while the file is being removed, and nobody removes it while somebody stores it or while a row of
-- any shop or group has it. The lock is the same as in add_file.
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

-- Gives up a claim after the storage said that the file is gone. Without that answer the claim stays: the file may still
-- be removed later, and must not be a new one then.
create function platform.end_removal(claim bigint) returns void
  language sql security definer set search_path = '' as $$ delete from platform.file_claim where id = $1 and removing $$;

-- Now add_file takes the claim under which the file was stored. Null: it is over, so the file may be gone.
drop function platform.add_file(text, text, text, bigint, bytea);
-- +goose StatementBegin
create function platform.add_file(claim bigint, kind text, storage_key text, mime text, size bigint, encryption_key bytea) returns bigint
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
grant execute on function platform.claim_file(text, boolean), platform.end_removal(bigint),
  platform.add_file(bigint, text, text, text, bigint, bytea) to pharmaflow_app;

-- +goose Down
drop function platform.add_file(bigint, text, text, text, bigint, bytea), platform.end_removal(bigint), platform.claim_file(text, boolean);
drop index platform.file_object_storage_key_idx;
drop table platform.file_claim;
-- +goose StatementBegin
create function platform.add_file(kind text, storage_key text, mime text, size bigint, encryption_key bytea) returns bigint
  language plpgsql security definer set search_path = '' as $$
declare
  added pg_catalog.int8;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($2, 14));
  insert into platform.file_object (organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size, encryption_key)
    values (org.organization(), org.legal_entity(), org.shop(), $1, $2, $3, $4, $5) returning id into added;
  return added;
exception when integrity_constraint_violation then
  raise exception 'a file breaks a rule of its table';
end $$;
-- +goose StatementEnd
grant execute on function platform.add_file(text, text, text, bigint, bytea) to pharmaflow_app;
