-- name: AddCustomer :one
-- With the row that lets the legal entity use the file. by: null when only a till says who it was (said_by). No row: it has one with this key already, also when another request adds it at the same moment.
with added as (
  insert into customer.customer (key, name, phone, device_id, created_by, updated_by, said_by, said_at)
  values (sqlc.arg(key), sqlc.arg(name), sqlc.narg(phone), nullif(sqlc.arg(device)::bigint, 0), sqlc.narg(by)::bigint, sqlc.narg(by)::bigint, sqlc.narg(said_by), sqlc.narg(said_at))
  on conflict (legal_entity_id, key) do nothing returning id)
insert into customer.customer_access (customer_id) select id from added returning customer_id;

-- name: Now :one
-- By the clock of the database, as all times of a change.
select clock_timestamp()::timestamptz;

-- name: ReadCustomer :one
-- The file itself. into_key: it was merged, and counts as the file with that key.
select c.id, c.key, c.name, c.phone, c.version, c.created_at, c.created_by, c.said_by, c.said_at, main.key as into_key from customer.customer c
  left join customer.customer_merge m on m.customer_id = c.id and m.undone_at is null left join customer.customer main on main.id = m.into_id
where c.key = sqlc.arg(key);

-- name: LockCustomers :exec
-- Before they are read to be changed or merged. The lower number first, as customer.merge_is_right does.
select from customer.customer c where c.key = any (sqlc.arg(keys)::uuid[]) order by c.id for no key update;

-- name: ListMerged :many
-- The files that count as this one now, the first that was merged first. main_changed: somebody changed this one since.
select m.id, m.customer_id, c.key, c.name, c.phone, m.created_at, m.created_by, (main.version <> m.into_version)::boolean as main_changed
from customer.customer_merge m join customer.customer c on c.id = m.customer_id join customer.customer main on main.id = m.into_id
where m.into_id = sqlc.arg(id) and m.undone_at is null order by m.id;

-- name: CountMergeSteps :one
-- How often one of these was merged or split, or something merged into it or split from it. It only grows.
select (count(*) + count(m.undone_at))::bigint from customer.customer_merge m where m.customer_id = any (sqlc.arg(ids)::bigint[]) or m.into_id = any (sqlc.arg(ids)::bigint[]);

-- name: MergeCustomer :exec
insert into customer.customer_merge (customer_id, into_id, into_version, created_by) values (sqlc.arg(id), sqlc.arg(into_id), sqlc.arg(into_version), sqlc.arg(by));

-- name: ReadMerge :one
-- Lock both files and read it again before it is undone.
select c.id, main.id as into_id, main.key as into_key, (m.undone_at is not null)::boolean as is_undone
from customer.customer_merge m join customer.customer c on c.id = m.customer_id join customer.customer main on main.id = m.into_id where m.id = sqlc.arg(merge) and c.key = sqlc.arg(key);

-- name: SplitCustomer :exec
update customer.customer_merge m set undone_at = now(), undone_by = sqlc.arg(by)::bigint where m.id = sqlc.arg(merge);

-- name: ListAlike :many
-- Everybody of whom some file has the phone or the name of a file of somebody else. Who shares one has the same place: of the first file that has it. found_name and found_phone are of the file of this
-- person that has it, the main one when it does. Not by name when all files with that name have one phone: they are there by phone. It reads each file once and compares no pairs.
with file as (select c.id, coalesce(m.into_id, c.id) as main_id, c.phone, c.name_key from customer.customer c left join customer.customer_merge m on m.customer_id = c.id and m.undone_at is null),
has as (select f.*, false as by_name, f.phone as value from file f where f.phone is not null union all select f.*, true, f.name_key from file f),
shared as (select h.by_name, h.value, min(h.id) * 2 + h.by_name::integer as place from has h group by h.by_name, h.value
  having min(h.main_id) <> max(h.main_id) and not (h.by_name and count(h.phone) = count(*) and min(h.phone) = max(h.phone))),
person as (select s.place, s.by_name, h.main_id, (array_agg(h.id order by h.id <> h.main_id, h.id))[1] as file_id from shared s join has h on h.by_name = s.by_name and h.value = s.value group by s.place, s.by_name, h.main_id)
select p.place::bigint as place, p.by_name, main.id, main.key, main.version, main.name, main.phone, (found.id <> main.id)::boolean as is_merged, found.name as found_name, found.phone as found_phone
from person p join customer.customer main on main.id = p.main_id join customer.customer found on found.id = p.file_id order by p.place, main.id;

-- name: ListDifferent :many
-- Who was said to be two people, as long as nobody withdrew it and neither file changed since.
select d.customer_id, d.other_id from customer.customer_different d
  join customer.customer one on one.id = d.customer_id and one.version = d.version join customer.customer other on other.id = d.other_id and other.version = d.other_version
where not d.is_withdrawn and not exists (select from customer.customer_different w where (w.customer_id, w.other_id, w.version, w.other_version, w.nth) = (d.customer_id, d.other_id, d.version, d.other_version, d.nth + 1));

-- name: ListDifferentOf :many
-- The answers of ListDifferent about one main file, each with the other file, unless that one counts as another file now. before_merge: another file was merged into one of the two since.
select d.id, c.key, c.name, c.phone, d.said_at, d.said_by,
  exists (select from customer.customer_merge m where m.into_id in (d.customer_id, d.other_id) and m.undone_at is null and m.created_at > d.said_at) as before_merge
from customer.customer_different d
  join customer.customer one on one.id = d.customer_id and one.version = d.version join customer.customer other on other.id = d.other_id and other.version = d.other_version
  join customer.customer c on c.id = case when d.customer_id = sqlc.arg(id) then d.other_id else d.customer_id end
where (d.customer_id = sqlc.arg(id) or d.other_id = sqlc.arg(id)) and not exists (select from customer.customer_merge m where m.customer_id = c.id and m.undone_at is null)
  and not d.is_withdrawn and not exists (select from customer.customer_different w where (w.customer_id, w.other_id, w.version, w.other_version, w.nth) = (d.customer_id, d.other_id, d.version, d.other_version, d.nth + 1))
order by d.id desc limit sqlc.arg(most)::integer;

-- name: SaveDifferent :many
-- Each of these files with each other one, as they are now. Lock them first. Only what was not said before, or was withdrawn.
insert into customer.customer_different (customer_id, version, other_id, other_version, nth)
select one.id, one.version, other.id, other.version, coalesce(l.nth, 0) + 1 from customer.customer one join customer.customer other on other.id > one.id
  left join lateral (select max(d.nth) as nth from customer.customer_different d where (d.customer_id, d.other_id, d.version, d.other_version) = (one.id, other.id, one.version, other.version)) l on true
where one.id = any (sqlc.arg(ids)::bigint[]) and other.id = any (sqlc.arg(ids)::bigint[]) and coalesce(l.nth, 0) % 2 = 0 order by one.id, other.id on conflict do nothing returning id;

-- name: ListAnswers :many
-- Of which files these answers are. One that withdraws another is none.
select d.id, one.key, other.key as other_key from customer.customer_different d join customer.customer one on one.id = d.customer_id join customer.customer other on other.id = d.other_id
where d.id = any (sqlc.arg(ids)::bigint[]) and not d.is_withdrawn;

-- name: WithdrawDifferent :many
-- Lock the files first: who says now that they are different waits, and then says so again. Only what still holds: one that was withdrawn before has a row with the next number already.
insert into customer.customer_different (customer_id, version, other_id, other_version, nth)
select d.customer_id, d.version, d.other_id, d.other_version, d.nth + 1 from customer.customer_different d
  join customer.customer one on one.id = d.customer_id and one.version = d.version join customer.customer other on other.id = d.other_id and other.version = d.other_version
where d.id = any (sqlc.arg(ids)::bigint[]) and not d.is_withdrawn order by d.id on conflict do nothing returning customer_id, other_id;

-- name: SaveCustomer :exec
-- PostgreSQL keeps what was there, in customer.customer_change.
update customer.customer c set name = sqlc.arg(name), phone = sqlc.narg(phone), version = c.version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint where c.id = sqlc.arg(id);

-- name: ReadFirst :one
-- What was in a file that somebody changed since, when it was added. No row: nobody changed it.
select h.name, h.phone from customer.customer_change h where h.customer_id = sqlc.arg(id) order by h.id limit 1;

-- name: ReadChanges :many
-- What was there before each change, the last one first.
select h.name, h.phone, h.created_at, h.created_by from customer.customer_change h where h.customer_id = sqlc.arg(id) order by h.id desc limit sqlc.arg(most)::integer;

-- name: FindCustomers :many
-- By name. words: each is in the name, whatever its spaces. Instead of those, phones: one of these is the whole phone, or ending: its last 4 digits.
-- A file that was merged gives its main one, once. found_merged: only a merged one is like that, and found_name is of the first such.
with found as (
  select distinct on (case when m.id is null then c.id else m.into_id end) case when m.id is null then c.id else m.into_id end as main_id, m.id is not null as is_merged, c.name
  from customer.customer c left join customer.customer_merge m on m.customer_id = c.id and m.undone_at is null
  where case when cardinality(sqlc.arg(phones)::text[]) > 0 then c.phone = any (sqlc.arg(phones)::text[])
    when sqlc.arg(ending)::text <> '' then right(c.phone, 4) = sqlc.arg(ending)::text
    else not exists (select from unnest(sqlc.arg(words)::text[]) w where strpos(c.name_key, customer.name_key(w)) = 0) end
  order by 1, m.id nulls first)
select c.key, c.name, c.phone, f.is_merged::boolean as found_merged, f.name as found_name,
  array(select o.key from customer.customer_merge m join customer.customer o on o.id = m.customer_id where m.into_id = c.id and m.undone_at is null order by m.id)::uuid[] as merged_keys
from found f join customer.customer c on c.id = f.main_id
order by lower(c.name), c.id limit sqlc.arg(most)::integer;

-- name: CustomersForDevice :many
-- Those of keys, of which each was last in this shop at the same place of times, and who was added in this shop since then, each with all files that count as theirs: the main one, then
-- the others. most: of people, those who were here last with any of their files.
with file as (
  select c.key, c.name, c.phone, coalesce(m.into_id, c.id) as main_id, m.id as merge_id, greatest(b.at, case when c.created_shop_id = sqlc.arg(shop)::bigint and c.created_at >= sqlc.arg(since)::timestamptz then c.created_at end) as at
  from customer.customer c left join customer.customer_merge m on m.customer_id = c.id and m.undone_at is null
  left join (select unnest(sqlc.arg(keys)::uuid[]) as key, unnest(sqlc.arg(times)::timestamptz[]) as at) b on b.key = c.key),
person as (select f.main_id from file f group by f.main_id having max(f.at) is not null order by max(f.at) desc, f.main_id desc limit sqlc.arg(most)::integer)
select f.key, f.name, f.phone, (f.merge_id is not null)::boolean as is_merged from file f join person p on p.main_id = f.main_id
order by f.main_id, f.merge_id nulls first;

-- name: LogHealthOpened :exec
-- Before the rows are read, for every file. PostgreSQL adds who, when, where and on which device.
insert into customer.health_access_log (customer_id, about) select unnest(sqlc.arg(ids)::bigint[]), sqlc.arg(about)::text;

-- name: ListAsked :many
-- What was asked of these files about allergies, or about everything else. merged_at: since when the file counts as another one, or, of the main one, another counts as it.
select a.id, a.customer_id, a.about, a.is_yes, a.asked_at, a.asked_by, a.asked_at_shop_id, (a.confirmed_at is not null)::boolean as is_confirmed,
  (select min(m.created_at) from customer.customer_merge m where a.customer_id in (m.customer_id, m.into_id) and m.undone_at is null)::timestamptz as merged_at
from customer.customer_asked a where a.customer_id = any (sqlc.arg(ids)::bigint[]) and (a.about = 'allergy') = sqlc.arg(is_allergy)::boolean order by a.id;

-- name: ListAllergies :many
-- Also those that a pharmacist ended.
select a.asked_id, a.ingredient_id, a.drug_group, a.raw_text, (a.ended_at is not null)::boolean as is_ended
from customer.customer_allergy a where a.customer_id = any (sqlc.arg(ids)::bigint[]) order by a.id desc;

-- name: ListMedicines :many
select m.asked_id, m.ingredient_id, m.raw_text from customer.customer_medicine m where m.asked_id = any (sqlc.arg(asked)::bigint[]) order by m.id;
