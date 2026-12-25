-- +goose Up
-- What is known of each picture and PDF (docs/design/05-data-model.md, ADR 0017). The files themselves are in a folder
-- or in S3. The server has no right at all on this table: a row without a shop would vanish for it (docs/design/12-api-design.md
-- section 9), and the two functions below are the only way in and out. None gives a list.
create table platform.file_object (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references org.organization,
  legal_entity_id bigint references org.legal_entity,
  shop_id         bigint, -- null: of the legal entity. Without that too: of the group
  kind            text not null check (kind in ('product_picture', 'prescription', 'licence', 'receipt', 'logo', 'authority_answer', 'employment_document', 'medical_certificate')),
  storage_key     text not null check (storage_key ~ '^[0-9a-f]{64}$'), -- the SHA-256 of what is stored, so after sealing
  mime            text not null check (mime in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size            bigint not null check (size > 0),
  is_health_data  boolean not null generated always as (kind in ('prescription', 'medical_certificate')) stored,
  encryption_key  bytea check (octet_length(encryption_key) = 32), -- null: not sealed. Never in an entry, a log or an answer
  created_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  foreign key (legal_entity_id, shop_id) references org.shop (legal_entity_id, id),
  check (shop_id is null or legal_entity_id is not null),
  constraint file_object_of_the_group check (legal_entity_id is not null or kind = 'product_picture'), -- a new kind has to be named here
  constraint file_object_health_sealed check (encryption_key is not null or not is_health_data or deleted_at is not null) -- deleting takes the key away
);
-- No policy: nobody but the owner of the table sees a row.
alter table platform.file_object enable row level security;
-- An entry holds no value: the kind alone can say something about somebody's health.
create trigger trace after insert or update or delete on platform.file_object for each row execute function platform.trace();

-- Adds the row of a file that was just stored, for the shop of the transaction. What the table refuses is said here
-- without values, because PostgreSQL itself would write the whole row with its key into its own log.
-- It holds the name of the file until the end of the transaction. Whoever removes a file without a row takes the same lock.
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

-- Where one file is, for somebody who knows its number and expects this kind: at most one row, and none for a file that
-- belongs elsewhere or was deleted. Whether the person may see this kind is for the server: the database does not know.
create function platform.open_file(id bigint, kind text) returns table (storage_key text, mime text, encryption_key bytea)
  language sql stable security definer set search_path = '' as $$
  select f.storage_key, f.mime, f.encryption_key from platform.file_object f
  where f.id = $1 and f.kind = $2 and f.deleted_at is null and case
    when f.shop_id is not null then f.shop_id = any (org.shops())
    when f.legal_entity_id is not null then f.legal_entity_id = org.legal_entity()
    else f.organization_id = org.organization() end
$$;
grant execute on function platform.add_file(text, text, text, bigint, bytea), platform.open_file(bigint, text) to pharmaflow_app;

-- +goose Down
drop function platform.open_file(bigint, text), platform.add_file(text, text, text, bigint, bytea);
drop table platform.file_object;
