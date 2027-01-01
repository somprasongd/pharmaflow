-- name: AddCustomer :one
-- With the row that lets the legal entity use the file. No row: it has one with this key already, also when another request adds it at the same moment.
with added as (
  insert into customer.customer (key, name, phone, device_id, created_by, updated_by)
  values (sqlc.arg(key), sqlc.arg(name), sqlc.narg(phone), nullif(sqlc.arg(device)::bigint, 0), sqlc.arg(by)::bigint, sqlc.arg(by)::bigint)
  on conflict (legal_entity_id, key) do nothing returning id)
insert into customer.customer_access (customer_id) select id from added returning customer_id;

-- name: ReadCustomer :one
select c.id, c.name, c.phone, c.version, c.created_at, c.created_by from customer.customer c where c.key = sqlc.arg(key);

-- name: LockCustomer :exec
-- Before it is read to be changed.
select from customer.customer c where c.key = sqlc.arg(key) for no key update;

-- name: SaveCustomer :exec
-- PostgreSQL keeps what was there, in customer.customer_change.
update customer.customer c set name = sqlc.arg(name), phone = sqlc.narg(phone), version = c.version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint where c.id = sqlc.arg(id);

-- name: ReadChanges :many
-- What was there before each change, the last one first.
select h.name, h.phone, h.created_at, h.created_by from customer.customer_change h where h.customer_id = sqlc.arg(id) order by h.id desc limit sqlc.arg(most)::integer;

-- name: FindCustomers :many
-- By name. words: each is in the name, whatever its spaces. Instead of those, phones: one of these is the whole phone, or ending: its last 4 digits.
select c.key, c.name, c.phone from customer.customer c
where case when cardinality(sqlc.arg(phones)::text[]) > 0 then c.phone = any (sqlc.arg(phones)::text[])
  when sqlc.arg(ending)::text <> '' then right(c.phone, 4) = sqlc.arg(ending)::text
  else not exists (select from unnest(sqlc.arg(words)::text[]) w where strpos(c.name_key, customer.name_key(w)) = 0) end
order by lower(c.name), c.id limit sqlc.arg(most)::integer;

-- name: CustomersForDevice :many
-- Those of keys, of which each was last in this shop at the same place of times, and who was added in this shop since then. Who was here last comes first.
select c.key, c.name, c.phone from customer.customer c
left join (select unnest(sqlc.arg(keys)::uuid[]) as key, unnest(sqlc.arg(times)::timestamptz[]) as at) b on b.key = c.key
cross join lateral (select case when c.created_shop_id = sqlc.arg(shop)::bigint and c.created_at >= sqlc.arg(since)::timestamptz then c.created_at end as at) a
where b.at is not null or a.at is not null
order by greatest(a.at, b.at) desc, c.id desc limit sqlc.arg(most)::integer;
