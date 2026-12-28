-- +goose Up
-- What the picture of a product needs (PRD-01/S48 to S59). It belongs to the whole group, as the product does.

-- So that a product can refer only to a file of its own group: a foreign key does not ask row security.
alter table platform.file_object add constraint file_object_of_organization unique (organization_id, id);
create index file_object_pictures on platform.file_object (organization_id, created_at) where kind = 'product_picture';

-- As in 00020, but the picture of a product has no shop and no legal entity.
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
    values (org.organization(), case when $2 <> 'product_picture' then org.legal_entity() end, case when $2 <> 'product_picture' then org.shop() end,
      $2, $3, $4, $5, $6) returning id into added;
  return added;
exception when integrity_constraint_violation then
  raise exception 'a file breaks a rule of its table'; -- without values, as before: the row has the key
end $$;
-- +goose StatementEnd

-- As in 00026, and also the picture of a product of the group of the transaction. No other kind.
create or replace function platform.drop_file(id bigint) returns void language sql security definer set search_path = '' as $$
  update platform.file_object f set deleted_at = pg_catalog.now()
  where f.id = $1 and f.deleted_at is null and (f.kind = 'logo' and f.shop_id = org.shop()
    or f.kind = 'product_picture' and f.organization_id = org.organization()) $$;

-- How many pictures of products the group of the transaction added in the last 24 hours, also those that were let go
-- since, and the seconds until the first of them is a day old. Only numbers.
create function platform.pictures_added() returns table (files bigint, seconds integer)
  language sql stable security definer set search_path = '' as $$
  select count(*), coalesce(ceil(extract(epoch from min(f.created_at) + interval '24 hours' - clock_timestamp())), 0)::pg_catalog.int4
  from platform.file_object f where f.kind = 'product_picture' and f.organization_id = org.organization()
    and f.created_at > clock_timestamp() - interval '24 hours' and f.created_at <= clock_timestamp() $$;
grant execute on function platform.pictures_added() to pharmaflow_app;

-- +goose Down
drop function platform.pictures_added();
create or replace function platform.drop_file(id bigint) returns void language sql security definer set search_path = '' as $$
  update platform.file_object f set deleted_at = pg_catalog.now()
  where f.id = $1 and f.kind = 'logo' and f.shop_id = org.shop() and f.deleted_at is null $$;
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
drop index platform.file_object_pictures;
alter table platform.file_object drop constraint file_object_of_organization;
