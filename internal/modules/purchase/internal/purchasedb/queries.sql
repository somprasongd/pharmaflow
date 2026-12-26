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

-- name: StartReceipt :one
-- No row: this shop has one of the same request already, also when another device sends it at the same moment.
insert into purchase.goods_receipt (request_key, created_by, updated_by) values (sqlc.arg(key), sqlc.arg(by)::bigint, sqlc.arg(by)::bigint)
on conflict (shop_id, request_key) do nothing returning id;

-- name: FindStarted :one
select r.id, r.status from purchase.goods_receipt r where r.shop_id = sqlc.arg(shop)::bigint and r.request_key = sqlc.arg(key);

-- name: LockReceipt :exec
-- Before it is read to be changed.
select from purchase.goods_receipt r where r.shop_id = sqlc.arg(shop)::bigint and r.id = sqlc.arg(id) for no key update;

-- name: ReadReceipt :one
select r.id, r.status, r.version, r.updated_by, r.receipt_no, r.supplier_id, r.bill_no, coalesce(to_char(r.received_date, 'YYYY-MM-DD'), '')::text as received_on, coalesce(to_char(r.due_date, 'YYYY-MM-DD'), '')::text as due_on,
  coalesce(r.tax_mode, 'unknown')::text as tax_mode, r.vat_rate, r.bill_discount, purchase.is_future(r.received_date)::boolean as is_future
from purchase.goods_receipt r where r.shop_id = sqlc.arg(shop)::bigint and r.id = sqlc.arg(id) and r.status <> 'discarded';

-- name: IsDiscarded :one
select exists (select from purchase.goods_receipt r where r.shop_id = sqlc.arg(shop)::bigint and r.id = sqlc.arg(id) and r.status = 'discarded');

-- name: ListReceiptLines :many
select l.id, l.product_id, l.unit_id, l.unit_name, l.unit_factor, l.base_unit, l.qty, l.free_qty, l.line_total, l.line_discount, l.cost_net, l.lot_no,
  coalesce(to_char(l.mfg_date, 'YYYY-MM-DD'), '')::text as made_on, coalesce(to_char(l.exp_date, 'YYYY-MM-DD'), '')::text as expires_on
from purchase.goods_receipt_line l where l.shop_id = sqlc.arg(shop)::bigint and l.receipt_id = sqlc.arg(receipt) order by l.position;

-- name: SaveReceipt :exec
update purchase.goods_receipt r set supplier_id = sqlc.narg(supplier), bill_no = sqlc.narg(bill_no), received_date = sqlc.narg(received_on)::text::date, due_date = sqlc.narg(due_on)::text::date,
  tax_mode = nullif(sqlc.arg(tax_mode)::text, 'unknown'), vat_rate = sqlc.narg(vat_rate), bill_discount = sqlc.narg(bill_discount), version = r.version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint
where r.shop_id = sqlc.arg(shop)::bigint and r.id = sqlc.arg(id);

-- name: SaveReceiptLine :exec
insert into purchase.goods_receipt_line as l (receipt_id, position, product_id, unit_id, unit_name, unit_factor, base_unit, qty, free_qty, line_total, line_discount, lot_no, mfg_date, exp_date, created_by, updated_by)
values (sqlc.arg(receipt), sqlc.arg(position), sqlc.arg(product), sqlc.narg(unit), sqlc.narg(unit_name), sqlc.narg(unit_factor), sqlc.narg(base_unit), sqlc.narg(qty), sqlc.narg(free_qty), sqlc.narg(line_total), sqlc.narg(line_discount),
  sqlc.narg(lot_no), sqlc.narg(made_on)::text::date, sqlc.narg(expires_on)::text::date, sqlc.arg(by)::bigint, sqlc.arg(by)::bigint)
on conflict (shop_id, receipt_id, position) do update set product_id = excluded.product_id, unit_id = excluded.unit_id, unit_name = excluded.unit_name, unit_factor = excluded.unit_factor, base_unit = excluded.base_unit,
  qty = excluded.qty, free_qty = excluded.free_qty, line_total = excluded.line_total, line_discount = excluded.line_discount, lot_no = excluded.lot_no, mfg_date = excluded.mfg_date, exp_date = excluded.exp_date,
  updated_at = now(), updated_by = excluded.updated_by;

-- name: DropReceiptLines :exec
-- Those after the last one of a draft that got shorter.
delete from purchase.goods_receipt_line l where l.shop_id = sqlc.arg(shop)::bigint and l.receipt_id = sqlc.arg(receipt) and l.position > sqlc.arg(last)::integer;

-- name: DiscardReceipt :exec
update purchase.goods_receipt r set status = 'discarded', updated_at = now(), updated_by = sqlc.arg(by)::bigint where r.shop_id = sqlc.arg(shop)::bigint and r.id = sqlc.arg(id);

-- name: SaveCost :exec
update purchase.goods_receipt_line l set cost_net = sqlc.narg(cost)::bigint, updated_at = now(), updated_by = sqlc.arg(by)::bigint where l.shop_id = sqlc.arg(shop)::bigint and l.id = sqlc.arg(id);

-- name: ConfirmReceipt :one
-- The next number of this device: org.LockRights lets one command of a device go on at a time, and the table refuses a
-- number twice. The month is the one of the Thai day of today. The version stays: it is of what was confirmed.
with this as (select purchase.period_now()::text as period)
update purchase.goods_receipt r set status = 'confirmed', vat_registered = sqlc.narg(vat_registered), vat_rate = sqlc.narg(vat_rate), device_code = sqlc.arg(device)::text, period = this.period,
  running_no = (select coalesce(max(o.running_no), 0) + 1 from purchase.goods_receipt o where o.shop_id = r.shop_id and o.device_code = sqlc.arg(device)::text and o.period = this.period),
  confirmed_at = now(), confirmed_by = sqlc.arg(by)::bigint, updated_at = now(), updated_by = sqlc.arg(by)::bigint
from this where r.shop_id = sqlc.arg(shop)::bigint and r.id = sqlc.arg(id) returning r.receipt_no::text;

-- name: ListReceipts :many
-- The newest first. before: the last one of the page before.
select r.id, r.status, r.receipt_no, s.name as supplier_name, r.bill_no, coalesce(to_char(r.received_date, 'YYYY-MM-DD'), '')::text as received_on
from purchase.goods_receipt r left join purchase.supplier s on s.id = r.supplier_id
where r.shop_id = sqlc.arg(shop)::bigint and r.status = any (sqlc.arg(statuses)::text[]) and (sqlc.narg(before)::bigint is null or r.id < sqlc.narg(before)::bigint)
order by r.id desc limit sqlc.arg(most)::integer;

-- name: SameBill :many
-- The first other receipt that is confirmed with this number of this supplier, whatever its spaces and case.
select r.id, r.status, r.receipt_no, s.name as supplier_name, r.bill_no, coalesce(to_char(r.received_date, 'YYYY-MM-DD'), '')::text as received_on
from purchase.goods_receipt r join purchase.supplier s on s.id = r.supplier_id
where r.shop_id = sqlc.arg(shop)::bigint and r.status = 'confirmed' and r.id <> sqlc.arg(but) and r.supplier_id = sqlc.arg(supplier)::bigint and purchase.name_key(r.bill_no) = purchase.name_key(sqlc.arg(bill_no)::text)
order by r.id limit 1;
