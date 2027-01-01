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
insert into purchase.goods_receipt (request_key, replaces_id, is_of_others, created_by, updated_by) values (sqlc.arg(key), sqlc.narg(replaces), sqlc.arg(is_of_others)::boolean, sqlc.arg(by)::bigint, sqlc.arg(by)::bigint)
on conflict (shop_id, request_key) do nothing returning id;

-- name: FindStarted :one
select r.id, r.status, r.replaces_id from purchase.goods_receipt r where r.shop_id = sqlc.arg(shop)::bigint and r.request_key = sqlc.arg(key);

-- name: ReadLinked :many
-- The receipt that this one replaces, and the one that replaces this one: at most one of each that is not discarded.
select r.id, case when v.id is null then r.status else 'voided' end::text as status, r.receipt_no, (r.id < this.id)::boolean as is_before
from purchase.goods_receipt this join purchase.goods_receipt r on r.shop_id = this.shop_id
  and r.id in (this.replaces_id, (select n.id from purchase.goods_receipt n where n.shop_id = this.shop_id and n.replaces_id = this.id and n.status <> 'discarded'))
  left join purchase.goods_receipt_void v on v.shop_id = r.shop_id and v.receipt_id = r.id
where this.shop_id = sqlc.arg(shop)::bigint and this.id = sqlc.arg(id);

-- name: LockReceipt :exec
-- Before it is read to be changed.
select from purchase.goods_receipt r where r.shop_id = sqlc.arg(shop)::bigint and r.id = sqlc.arg(id) for no key update;

-- name: ReadReceipt :one
-- The status voided is not in the table: purchase.goods_receipt_void says it.
select r.id, case when v.id is null then r.status else 'voided' end::text as status, v.created_at as voided_at, v.created_by as voided_by, v.reason as void_reason, r.version, r.created_by, r.updated_by, r.replaces_id, r.is_rate_filled, r.is_of_others, r.receipt_no, r.supplier_id, r.bill_no, coalesce(to_char(r.received_date, 'YYYY-MM-DD'), '')::text as received_on, coalesce(to_char(r.due_date, 'YYYY-MM-DD'), '')::text as due_on,
  coalesce(r.tax_mode, 'unknown')::text as tax_mode, r.vat_rate, r.bill_discount, r.bill_total, purchase.is_future(r.received_date)::boolean as is_future
from purchase.goods_receipt r left join purchase.goods_receipt_void v on v.shop_id = r.shop_id and v.receipt_id = r.id where r.shop_id = sqlc.arg(shop)::bigint and r.id = sqlc.arg(id) and r.status <> 'discarded';

-- name: VoidReceipt :exec
insert into purchase.goods_receipt_void (receipt_id, reason) values (sqlc.arg(receipt), sqlc.arg(reason));

-- name: AddUnkept :exec
insert into purchase.goods_receipt_unkept (receipt_id, lot_id, status, qty)
select sqlc.arg(receipt)::bigint, unnest(sqlc.arg(lots)::bigint[]), unnest(sqlc.arg(statuses)::text[]), unnest(sqlc.arg(quantities)::integer[]);

-- name: ListUnkept :many
select u.receipt_id, u.lot_id, u.status, u.qty from purchase.goods_receipt_unkept u where u.shop_id = sqlc.arg(shop)::bigint and u.receipt_id = any (sqlc.arg(receipts)::bigint[]) order by u.receipt_id, u.lot_id, u.status;

-- name: ReceiptsOfLines :many
select l.id, l.receipt_id, r.receipt_no from purchase.goods_receipt_line l join purchase.goods_receipt r on r.shop_id = l.shop_id and r.id = l.receipt_id
where l.shop_id = sqlc.arg(shop)::bigint and l.id = any (sqlc.arg(lines)::bigint[]);

-- name: CorrectionsOfLines :many
-- The receipts of these lines that came in place of another one.
select distinct r.id, r.replaces_id::bigint as replaces_id from purchase.goods_receipt_line l join purchase.goods_receipt r on r.shop_id = l.shop_id and r.id = l.receipt_id
where l.shop_id = sqlc.arg(shop)::bigint and l.id = any (sqlc.arg(lines)::bigint[]) and r.replaces_id is not null order by r.id;

-- name: ListSetPrices :many
-- The new prices of a receipt that were set when it was confirmed, or decided after that: then decided_at is there.
-- Whether a decision changed a price is for catalog.RetailBefore to say: one that was declined did not.
select p.product_id, p.unit_id, p.unit_name, p.unit_factor, p.base_unit, p.seen_satang, p.price_satang, d.created_at as decided_at
from purchase.goods_receipt_price p left join purchase.goods_receipt_price_decision d on d.shop_id = p.shop_id and d.price_id = p.id
where p.shop_id = sqlc.arg(shop)::bigint and p.receipt_id = sqlc.arg(receipt) and (p.outcome = 'set' or d.id is not null) order by p.product_id, p.unit_factor, p.unit_id;

-- name: IsDiscarded :one
select exists (select from purchase.goods_receipt r where r.shop_id = sqlc.arg(shop)::bigint and r.id = sqlc.arg(id) and r.status = 'discarded');

-- name: ListReceiptLines :many
select l.receipt_id, l.id, l.product_id, l.unit_id, l.unit_name, l.unit_factor, l.base_unit, l.qty, l.free_qty, l.unit_price, l.line_total, l.line_discount, l.cost_net, l.is_cost_unusual, l.lot_no,
  coalesce(to_char(l.mfg_date, 'YYYY-MM-DD'), '')::text as made_on, coalesce(to_char(l.exp_date, 'YYYY-MM-DD'), '')::text as expires_on
from purchase.goods_receipt_line l where l.shop_id = sqlc.arg(shop)::bigint and l.receipt_id = any (sqlc.arg(receipts)::bigint[]) order by l.receipt_id, l.position;

-- name: SaveReceipt :exec
-- is_of_others stays null when nobody knows, unless it is somebody else now.
update purchase.goods_receipt r set supplier_id = sqlc.narg(supplier), bill_no = sqlc.narg(bill_no), received_date = sqlc.narg(received_on)::text::date, due_date = sqlc.narg(due_on)::text::date,
  tax_mode = nullif(sqlc.arg(tax_mode)::text, 'unknown'), vat_rate = sqlc.narg(vat_rate), bill_discount = sqlc.narg(bill_discount), bill_total = sqlc.narg(bill_total), is_of_others = r.is_of_others or r.created_by <> sqlc.arg(by)::bigint, version = r.version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint
where r.shop_id = sqlc.arg(shop)::bigint and r.id = sqlc.arg(id);

-- name: SaveReceiptLine :exec
insert into purchase.goods_receipt_line as l (receipt_id, position, product_id, unit_id, unit_name, unit_factor, base_unit, qty, free_qty, unit_price, line_total, line_discount, lot_no, mfg_date, exp_date, created_by, updated_by)
values (sqlc.arg(receipt), sqlc.arg(position), sqlc.arg(product), sqlc.narg(unit), sqlc.narg(unit_name), sqlc.narg(unit_factor), sqlc.narg(base_unit), sqlc.narg(qty), sqlc.narg(free_qty), sqlc.narg(unit_price), sqlc.narg(line_total), sqlc.narg(line_discount),
  sqlc.narg(lot_no), sqlc.narg(made_on)::text::date, sqlc.narg(expires_on)::text::date, sqlc.arg(by)::bigint, sqlc.arg(by)::bigint)
on conflict (shop_id, receipt_id, position) do update set product_id = excluded.product_id, unit_id = excluded.unit_id, unit_name = excluded.unit_name, unit_factor = excluded.unit_factor, base_unit = excluded.base_unit,
  qty = excluded.qty, free_qty = excluded.free_qty, unit_price = excluded.unit_price, line_total = excluded.line_total, line_discount = excluded.line_discount, lot_no = excluded.lot_no, mfg_date = excluded.mfg_date, exp_date = excluded.exp_date,
  updated_at = now(), updated_by = excluded.updated_by;

-- name: DropReceiptLines :exec
-- Those after the last one of a draft that got shorter.
delete from purchase.goods_receipt_line l where l.shop_id = sqlc.arg(shop)::bigint and l.receipt_id = sqlc.arg(receipt) and l.position > sqlc.arg(last)::integer;

-- name: ListReceiptPrices :many
select p.product_id, p.unit_id, p.unit_name, p.unit_factor, p.base_unit, p.seen_satang, p.price_satang, coalesce(p.outcome, '')::text as outcome
from purchase.goods_receipt_price p where p.shop_id = sqlc.arg(shop)::bigint and p.receipt_id = sqlc.arg(receipt) order by p.unit_id;

-- name: SaveReceiptPrice :exec
-- updated_by stays who typed it when somebody else saves the rest of the draft.
insert into purchase.goods_receipt_price as p (receipt_id, product_id, unit_id, unit_name, unit_factor, base_unit, seen_satang, price_satang, created_by, updated_by)
values (sqlc.arg(receipt), sqlc.arg(product), sqlc.arg(unit), sqlc.arg(unit_name), sqlc.arg(unit_factor), sqlc.arg(base_unit), sqlc.narg(seen), sqlc.arg(price), sqlc.arg(by)::bigint, sqlc.arg(by)::bigint)
on conflict (shop_id, receipt_id, unit_id) do update set unit_name = excluded.unit_name, unit_factor = excluded.unit_factor, base_unit = excluded.base_unit,
  seen_satang = excluded.seen_satang, price_satang = excluded.price_satang, updated_at = now(), updated_by = excluded.updated_by
where (p.unit_name, p.unit_factor, p.base_unit, p.seen_satang, p.price_satang) is distinct from (excluded.unit_name, excluded.unit_factor, excluded.base_unit, excluded.seen_satang, excluded.price_satang);

-- name: DropReceiptPrices :exec
-- Those that a draft does not have any more.
delete from purchase.goods_receipt_price p where p.shop_id = sqlc.arg(shop)::bigint and p.receipt_id = sqlc.arg(receipt) and p.unit_id <> all (sqlc.arg(but)::bigint[]);

-- name: SettleReceiptPrice :exec
-- What became of it when the receipt was confirmed. Who typed it stays.
update purchase.goods_receipt_price p set outcome = sqlc.arg(outcome)::text where p.shop_id = sqlc.arg(shop)::bigint and p.receipt_id = sqlc.arg(receipt) and p.unit_id = sqlc.arg(unit);

-- name: DiscardReceipt :exec
update purchase.goods_receipt r set status = 'discarded', updated_at = now(), updated_by = sqlc.arg(by)::bigint where r.shop_id = sqlc.arg(shop)::bigint and r.id = sqlc.arg(id);

-- name: SaveCost :exec
update purchase.goods_receipt_line l set cost_net = sqlc.narg(cost)::bigint, is_cost_unusual = sqlc.narg(is_cost_unusual)::boolean, updated_at = now(), updated_by = sqlc.arg(by)::bigint where l.shop_id = sqlc.arg(shop)::bigint and l.id = sqlc.arg(id);

-- name: ConfirmReceipt :one
-- The next number of this device: org.LockRights lets one command of a device go on at a time, and the table refuses a
-- number twice. The month is the one of the Thai day of today. The version stays: it is of what was confirmed.
-- confirmed_at is the moment after stock.Lock, not when the transaction began: ReceivedBefore needs the order of the stock.
with this as (select purchase.period_now()::text as period)
update purchase.goods_receipt r set status = 'confirmed', vat_registered = sqlc.narg(vat_registered), vat_rate = sqlc.narg(vat_rate), is_rate_filled = r.vat_rate is null and sqlc.narg(vat_rate)::integer is not null, device_code = sqlc.arg(device)::text, period = this.period,
  running_no = (select coalesce(max(o.running_no), 0) + 1 from purchase.goods_receipt o where o.shop_id = r.shop_id and o.device_code = sqlc.arg(device)::text and o.period = this.period),
  confirmed_at = clock_timestamp(), confirmed_by = sqlc.arg(by)::bigint, updated_at = now(), updated_by = sqlc.arg(by)::bigint
from this where r.shop_id = sqlc.arg(shop)::bigint and r.id = sqlc.arg(id) returning r.receipt_no::text;

-- name: ListReceipts :many
-- The newest first. before: the last one of the page before. incomplete_lines: those of confirmed receipts, as stock.Incomplete says.
select r.id, case when v.id is null then r.status else 'voided' end::text as status, r.receipt_no, s.name as supplier_name, r.bill_no, coalesce(to_char(r.received_date, 'YYYY-MM-DD'), '')::text as received_on
from purchase.goods_receipt r left join purchase.supplier s on s.id = r.supplier_id left join purchase.goods_receipt_void v on v.shop_id = r.shop_id and v.receipt_id = r.id
where r.shop_id = sqlc.arg(shop)::bigint and case when v.id is null then r.status else 'voided' end = any (sqlc.arg(statuses)::text[]) and (sqlc.narg(before)::bigint is null or r.id < sqlc.narg(before)::bigint)
  and (not sqlc.arg(lot_incomplete)::boolean or v.id is null and exists (select from purchase.goods_receipt_line l where l.shop_id = r.shop_id and l.receipt_id = r.id
    and case r.status when 'draft' then l.lot_no is null or l.exp_date is null else l.id = any (sqlc.arg(incomplete_lines)::bigint[]) end))
order by r.id desc limit sqlc.arg(most)::integer;

-- name: SameBills :many
-- Every other receipt that is confirmed, and not voided, with this number of this supplier, whatever its spaces and case.
select r.id, r.status, r.receipt_no, s.name as supplier_name, r.bill_no, coalesce(to_char(r.received_date, 'YYYY-MM-DD'), '')::text as received_on
from purchase.goods_receipt r join purchase.supplier s on s.id = r.supplier_id
where r.shop_id = sqlc.arg(shop)::bigint and r.status = 'confirmed' and r.id <> sqlc.arg(but) and r.supplier_id = sqlc.arg(supplier)::bigint and purchase.name_key(r.bill_no) = purchase.name_key(sqlc.arg(bill_no)::text)
  and not exists (select from purchase.goods_receipt_void v where v.shop_id = r.shop_id and v.receipt_id = r.id)
order by r.id desc;

-- name: ReceivedBefore :many
-- What this shop received of these products in receipts that it confirmed and did not void, from any supplier. No row: never. last is the
-- receipt confirmed last in which it was bought, and most the one with the most of it. Quantities are in the base unit. What
-- only came free cost nothing, so it says nothing about the cost. last_qty 0: never bought.
with one as materialized (
  select l.product_id, l.receipt_id, r.confirmed_at, sum((l.qty + l.free_qty)::bigint * l.unit_factor) as qty, array_agg(l.unit_id) as units,
    sum((l.qty + l.free_qty)::bigint * l.unit_factor) filter (where l.qty > 0 or l.cost_net > 0) as bought,
    sum(l.cost_net) filter (where l.qty > 0 or l.cost_net > 0) as cost, bool_and(l.cost_net is not null) filter (where l.qty > 0 or l.cost_net > 0) as is_known
  from purchase.goods_receipt_line l join purchase.goods_receipt r on r.shop_id = l.shop_id and r.id = l.receipt_id
  where l.shop_id = sqlc.arg(shop)::bigint and r.status = 'confirmed' and l.product_id = any (sqlc.arg(products)::bigint[])
    and not exists (select from purchase.goods_receipt_void v where v.shop_id = r.shop_id and v.receipt_id = r.id)
  group by l.product_id, l.receipt_id, r.confirmed_at)
select p.product_id, coalesce(last.receipt_id, 0)::bigint as last_id, coalesce(last.bought, 0)::bigint as last_qty, coalesce(last.cost, 0)::bigint as last_cost, coalesce(last.is_known, false)::boolean as is_cost_known,
  most.receipt_id as most_id, most.qty::bigint as most_qty, (select array_agg(distinct u.id) from one o, unnest(o.units) u (id) where o.product_id = p.product_id)::bigint[] as units
from (select distinct o.product_id from one o) p
  join lateral (select o.receipt_id, o.qty from one o where o.product_id = p.product_id order by o.qty desc, o.receipt_id limit 1) most on true
  left join lateral (select o.receipt_id, o.bought, o.cost, o.is_known from one o where o.product_id = p.product_id and o.bought > 0 order by o.confirmed_at desc, o.receipt_id desc limit 1) last on true;

-- name: ListAccepted :many
select a.id, a.line_id, a.kind, a.seen, a.created_at, a.created_by from purchase.goods_receipt_accepted a where a.shop_id = sqlc.arg(shop)::bigint and a.receipt_id = sqlc.arg(receipt) order by a.id;

-- name: Accept :exec
insert into purchase.goods_receipt_accepted (receipt_id, line_id, kind, seen, created_by) values (sqlc.arg(receipt), sqlc.narg(line), sqlc.arg(kind), sqlc.arg(seen), sqlc.arg(by)::bigint);

-- name: DropAccepted :exec
-- Those that do not hold any more when the receipt is confirmed. The audit log keeps them.
delete from purchase.goods_receipt_accepted a where a.shop_id = sqlc.arg(shop)::bigint and a.receipt_id = sqlc.arg(receipt) and a.id <> all (sqlc.arg(but)::bigint[]);

-- name: ListTold :many
-- What this person got to know about the costs of these products in the last 24 hours, in any draft.
select t.product_id, t.unit_costs from purchase.goods_receipt_told t
where t.shop_id = sqlc.arg(shop)::bigint and t.created_by = sqlc.arg(staff)::bigint and t.product_id = any (sqlc.arg(products)::bigint[]) and t.created_at > now() - interval '24 hours'
order by t.id;

-- name: Tell :exec
insert into purchase.goods_receipt_told (receipt_id, product_id, unit_costs, created_by) values (sqlc.arg(receipt), sqlc.arg(product), sqlc.arg(unit_costs), sqlc.arg(by)::bigint);

-- name: CountReceiptsOf :one
-- Without those that are voided.
select count(distinct l.receipt_id) from purchase.goods_receipt_line l where l.shop_id = sqlc.arg(shop)::bigint and l.id = any (sqlc.arg(lines)::bigint[])
  and not exists (select from purchase.goods_receipt_void v where v.shop_id = l.shop_id and v.receipt_id = l.receipt_id);

-- name: ListProposals :many
-- New prices of confirmed receipts, not voided, that nobody decided about, those of the receipt confirmed last first. before: the last one
-- of the page before, decided meanwhile or not. one: only that one.
select p.id, p.receipt_id, p.product_id, p.unit_id, p.unit_name, p.unit_factor, p.base_unit, p.seen_satang, p.price_satang, p.created_by, p.updated_by, r.receipt_no::text as receipt_no, r.confirmed_at
from purchase.goods_receipt_price p join purchase.goods_receipt r on r.shop_id = p.shop_id and r.id = p.receipt_id
where p.shop_id = sqlc.arg(shop)::bigint and p.outcome = 'proposed' and (sqlc.narg(one)::bigint is null or p.id = sqlc.narg(one)::bigint)
  and not exists (select from purchase.goods_receipt_price_decision d where d.shop_id = p.shop_id and d.price_id = p.id)
  and not exists (select from purchase.goods_receipt_void v where v.shop_id = p.shop_id and v.receipt_id = p.receipt_id)
  and (sqlc.narg(before)::bigint is null or (r.confirmed_at, p.id) < (select b.confirmed_at, sqlc.narg(before)::bigint from purchase.goods_receipt_price x
    join purchase.goods_receipt b on b.shop_id = x.shop_id and b.id = x.receipt_id where x.shop_id = sqlc.arg(shop)::bigint and x.id = sqlc.narg(before)::bigint))
order by r.confirmed_at desc, p.id desc limit sqlc.arg(most)::integer;

-- name: CountProposals :one
select count(*) from purchase.goods_receipt_price p where p.shop_id = sqlc.arg(shop)::bigint and p.outcome = 'proposed'
  and not exists (select from purchase.goods_receipt_price_decision d where d.shop_id = p.shop_id and d.price_id = p.id)
  and not exists (select from purchase.goods_receipt_void v where v.shop_id = p.shop_id and v.receipt_id = p.receipt_id);

-- name: ListPaid :many
-- What each line of these receipts cost with what came free, in the base unit. cost_net null: not known. What only came free
-- has no cost to compare a price with.
select l.receipt_id, l.product_id, l.cost_net, ((l.qty + l.free_qty)::bigint * l.unit_factor)::bigint as qty from purchase.goods_receipt_line l
where l.shop_id = sqlc.arg(shop)::bigint and l.receipt_id = any (sqlc.arg(receipts)::bigint[]) and (l.qty > 0 or l.cost_net > 0);

-- name: ProductOfProposal :one
-- Also of one that somebody decided about.
select p.product_id from purchase.goods_receipt_price p where p.shop_id = sqlc.arg(shop)::bigint and p.id = sqlc.arg(id) and p.outcome = 'proposed';

-- name: ReadDecision :one
select d.is_taken, d.reason, d.created_by from purchase.goods_receipt_price_decision d where d.shop_id = sqlc.arg(shop)::bigint and d.price_id = sqlc.arg(price);

-- name: Decide :exec
insert into purchase.goods_receipt_price_decision (price_id, is_taken, reason, created_by) values (sqlc.arg(price), sqlc.arg(is_taken), sqlc.narg(reason), sqlc.arg(by)::bigint);
