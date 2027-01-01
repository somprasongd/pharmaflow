-- name: AddCustomer :one
-- With the row that lets the legal entity use the file. No row: it has one with this key already, also when another request adds it at the same moment.
with added as (
  insert into customer.customer (key, name, phone, device_id, created_by, updated_by)
  values (sqlc.arg(key), sqlc.arg(name), sqlc.narg(phone), nullif(sqlc.arg(device)::bigint, 0), sqlc.arg(by)::bigint, sqlc.arg(by)::bigint)
  on conflict (legal_entity_id, key) do nothing returning id)
insert into customer.customer_access (customer_id) select id from added returning customer_id;

-- name: ReadCustomer :one
select c.id, c.name, c.phone, c.created_at, c.created_by from customer.customer c where c.key = sqlc.arg(key);

-- name: FindCustomers :many
-- By name. words: each is in the name, whatever its spaces. digits: a part of the phone instead of those.
select c.key, c.name, c.phone from customer.customer c
where case when sqlc.arg(digits)::text <> '' then strpos(c.phone, sqlc.arg(digits)::text) > 0
  else not exists (select from unnest(sqlc.arg(words)::text[]) w where strpos(c.name_key, customer.name_key(w)) = 0) end
order by lower(c.name), c.id limit sqlc.arg(most)::integer;
