-- name: AddSupplier :one
-- No row: the group has one with this name already, also when another device adds it at the same moment.
insert into purchase.supplier (name, tax_id, phone, contact, address, fda_partner_type, fda_partner_code, created_by, updated_by)
values (sqlc.arg(name), sqlc.narg(tax_id), sqlc.narg(phone), sqlc.narg(contact), sqlc.narg(address), sqlc.narg(fda_partner_type), sqlc.narg(fda_partner_code), sqlc.arg(by)::bigint, sqlc.arg(by)::bigint)
on conflict (organization_id, name_key) do nothing returning id;

-- name: FindSupplier :one
select s.id, (s.retired_at is not null)::boolean as is_retired from purchase.supplier s where s.name_key = purchase.name_key(sqlc.arg(name)::text);

-- name: LockSupplier :exec
-- Before it is read to be changed. A document that points at it need not wait.
select from purchase.supplier s where s.id = sqlc.arg(id) for no key update;

-- name: ReadSupplier :one
select s.name, s.tax_id, s.phone, s.contact, s.address, s.credit_days, s.fda_partner_type, s.fda_partner_code, (s.retired_at is not null)::boolean as is_retired, s.version,
  purchase.license_status(s.id)::text as license_status
from purchase.supplier s where s.id = sqlc.arg(id);

-- name: SaveSupplier :exec
update purchase.supplier s set name = sqlc.arg(name), tax_id = sqlc.narg(tax_id), phone = sqlc.narg(phone), contact = sqlc.narg(contact), address = sqlc.narg(address),
  fda_partner_type = sqlc.narg(fda_partner_type), fda_partner_code = sqlc.narg(fda_partner_code), version = s.version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint
where s.id = sqlc.arg(id);

-- name: SaveCreditDays :exec
update purchase.supplier s set credit_days = sqlc.narg(credit_days), version = s.version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint where s.id = sqlc.arg(id);

-- name: RetireSupplier :exec
-- Or take it back into use. The version stays: nothing that a form holds changes.
update purchase.supplier s set retired_at = case when sqlc.arg(retire)::boolean then now() end, retired_by = case when sqlc.arg(retire)::boolean then sqlc.arg(by)::bigint end,
  updated_at = now(), updated_by = sqlc.arg(by)::bigint
where s.id = sqlc.arg(id);

-- name: ListSuppliers :many
-- A page by name. words: each is in the name, whatever its spaces. statuses: any when empty. after: the
-- last supplier of the page before.
select s.id, s.name, s.phone, s.credit_days, (s.retired_at is not null)::boolean as is_retired, purchase.license_status(s.id)::text as license_status
from purchase.supplier s
where (s.retired_at is not null) = sqlc.arg(retired)::boolean
  and not exists (select from unnest(sqlc.arg(words)::text[]) w where strpos(s.name_key, purchase.name_key(w)) = 0)
  and (cardinality(sqlc.arg(statuses)::text[]) = 0 or purchase.license_status(s.id) = any (sqlc.arg(statuses)::text[]))
  and (sqlc.narg(after)::bigint is null or (lower(s.name), s.id) > (select lower(a.name), a.id from purchase.supplier a where a.id = sqlc.narg(after)::bigint))
order by lower(s.name), s.id limit sqlc.arg(most)::integer;

-- name: CountSuppliers :one
-- Those in use whose licences have one of these statuses.
select count(*) from purchase.supplier s where s.retired_at is null and purchase.license_status(s.id) = any (sqlc.arg(statuses)::text[]);

-- name: ListLicenses :many
-- First those in use, then those that last longest.
select l.id, l.license_no, coalesce(to_char(l.expires_on, 'YYYY-MM-DD'), '')::text as expires_on, coalesce(purchase.is_expired(l.expires_on), false)::boolean as is_expired, (l.retired_at is not null)::boolean as is_retired
from purchase.supplier_license l where l.supplier_id = sqlc.arg(supplier) order by l.retired_at is not null, l.expires_on desc nulls first, l.id desc;

-- name: FindLicense :one
select l.id from purchase.supplier_license l
where l.supplier_id = sqlc.arg(supplier) and lower(l.license_no) = lower(sqlc.arg(license_no)::text) and l.expires_on is not distinct from sqlc.narg(expires_on)::text::date and l.retired_at is null;

-- name: AddLicense :one
insert into purchase.supplier_license (supplier_id, license_no, expires_on, created_by, updated_by)
values (sqlc.arg(supplier), sqlc.arg(license_no), sqlc.narg(expires_on)::text::date, sqlc.arg(by)::bigint, sqlc.arg(by)::bigint) returning id;

-- name: RetireUndated :exec
-- The same number without a day, when somebody says the day.
update purchase.supplier_license l set retired_at = now(), retired_by = sqlc.arg(by)::bigint, updated_at = now(), updated_by = sqlc.arg(by)::bigint
where l.supplier_id = sqlc.arg(supplier) and lower(l.license_no) = lower(sqlc.arg(license_no)::text) and l.expires_on is null and l.retired_at is null;

-- name: IsLicenseRetired :one
select (l.retired_at is not null)::boolean from purchase.supplier_license l where l.id = sqlc.arg(id) and l.supplier_id = sqlc.arg(supplier);

-- name: RetireLicense :exec
update purchase.supplier_license l set retired_at = now(), retired_by = sqlc.arg(by)::bigint, updated_at = now(), updated_by = sqlc.arg(by)::bigint where l.id = sqlc.arg(id);
