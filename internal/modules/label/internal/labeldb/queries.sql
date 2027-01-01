-- name: ListChoices :many
-- Of the legal entity of the transaction. No product: of all of them.
select l.product_id, l.audience, l.symptom, coalesce(l.code, 'OWN-' || l.own_label_id)::text as code, l.drug_key, l.label_key, l.version, l.chosen_at, l.chosen_by from label.product_label l
where num_nonnulls(l.code, l.own_label_id) = 1 and (cardinality(sqlc.arg(products)::bigint[]) = 0 or l.product_id = any (sqlc.arg(products)::bigint[])) order by l.product_id, l.symptom nulls first, l.audience, l.id;

-- name: ListDrugChanges :many
-- The last one of each of these products. One that never changed is not there.
select d.product_id, max(d.id)::bigint as last from label.drug_change d where d.product_id = any (sqlc.arg(products)::bigint[]) group by d.product_id;

-- name: AddDrugChange :exec
insert into label.drug_change (product_id, created_by) values (sqlc.arg(product), sqlc.arg(by));

-- name: Choose :execrows
-- No row: somebody else chose or stopped since this version. It is 0 where nothing is chosen.
insert into label.product_label as l (product_id, audience, symptom, code, own_label_id, drug_key, label_key, chosen_by)
values (sqlc.arg(product), sqlc.arg(audience), sqlc.narg(symptom), sqlc.narg(code), sqlc.narg(own), sqlc.arg(drug_key), sqlc.arg(label_key), sqlc.arg(by))
on conflict on constraint product_label_one_each do update set code = excluded.code, own_label_id = excluded.own_label_id, drug_key = excluded.drug_key, label_key = excluded.label_key, version = l.version + 1, chosen_at = now(), chosen_by = excluded.chosen_by
where case when num_nonnulls(l.code, l.own_label_id) = 0 then 0 else l.version end = sqlc.arg(version)::int;

-- name: StopChoosing :execrows
update label.product_label l set code = null, own_label_id = null, version = l.version + 1, chosen_at = now(), chosen_by = sqlc.arg(by)
where l.product_id = sqlc.arg(product) and l.audience = sqlc.arg(audience) and l.symptom is not distinct from sqlc.narg(symptom)::text and num_nonnulls(l.code, l.own_label_id) = 1 and l.version = sqlc.arg(version);

-- name: ListMarks :many
-- For each product that has a label that was chosen, or that the shop wrote and a pharmacist accepted, a text that is another one whenever one of those is, or the drug. A draft changes nothing.
-- v2: how choicesFor makes the key of the drug. With another one there may be more to choose again, so every device asks once more.
select x.product_id, left(md5(string_agg(x.said, ' ' order by x.said)), 12)::text as mark from (
  select l.product_id, 'chosen v2 ' || l.id || ' ' || l.version as said, true as is_label from label.product_label l where num_nonnulls(l.code, l.own_label_id) = 1
  union all select w.product_id, 'own ' || max(r.id), true from label.own_label w join label.own_revision r on r.own_label_id = w.id and r.is_accepted where w.ended_at is null group by w.id
  union all select d.product_id, 'drug ' || max(d.id), false from label.drug_change d group by d.product_id) x
group by x.product_id having bool_or(x.is_label) order by x.product_id;

-- name: LockOwn :exec
-- Before a label of the shop for this product is read to be written or decided on, so that the same request that comes twice at once saves one.
select pg_advisory_xact_lock(hashtextextended('label.own ' || sqlc.arg(product)::bigint, 0));

-- name: ListOwn :many
-- Every revision of what the shop wrote for each of these products, the last one first. Of those in use, or only of those that nobody wants any more.
select w.product_id, w.id as label_id, w.version, r.id, r.number, r.drug_key, r.name, r.audience, r.min_age_months, r.max_age_months, r.written_at, r.is_accepted, r.reason, r.decided_at, r.copied_from, r.copied_version, r.copied_details, r.warned
from label.own_label w join label.own_revision r on r.own_label_id = w.id where (w.ended_at is not null) = sqlc.arg(is_ended)::boolean and w.product_id = any (sqlc.arg(products)::bigint[]) order by w.product_id, w.id, r.number desc;

-- name: ListOwnPeople :many
-- Who wrote and decided each revision of what the shop wrote for a product, and who ended it.
select w.id as label_id, r.number, r.written_by, r.decided_by, w.ended_at, w.ended_by from label.own_label w join label.own_revision r on r.own_label_id = w.id where w.product_id = sqlc.arg(product);

-- name: WasDecided :one
-- Whether this person said just this, with this version, and nothing came after it. What a pharmacist writes is accepted at that moment, and that is no decision on what was there before.
select exists (select from label.own_label w join label.own_revision r on r.own_label_id = w.id where w.id = sqlc.arg(id) and w.product_id = sqlc.arg(product) and w.version = sqlc.arg(version)::int + 1
  and case when sqlc.arg(is_end)::boolean then w.ended_by = sqlc.arg(by)::bigint else w.ended_at is null and r.decided_by = sqlc.arg(by)::bigint and r.decided_at > r.written_at and r.is_accepted = sqlc.arg(is_accepted)::boolean
    and r.reason is not distinct from sqlc.narg(reason) and not exists (select from label.own_revision o where o.own_label_id = w.id and o.number > r.number) end)::boolean;

-- name: ListOwnLines :many
select n.revision_id, n.field, coalesce(n.phrase_revision_id, 0)::bigint as phrase, n.numbers, n.text_th from label.own_label w join label.own_revision r on r.own_label_id = w.id join label.own_line n on n.revision_id = r.id
where (w.ended_at is not null) = sqlc.arg(is_ended)::boolean and w.product_id = any (sqlc.arg(products)::bigint[]) order by n.revision_id, n.position;

-- name: ListWaiting :many
-- The products with a last revision that waits for a pharmacist.
select w.product_id from label.own_label w join label.own_revision r on r.own_label_id = w.id
where w.ended_at is null and r.is_accepted is null and not exists (select from label.own_revision o where o.own_label_id = w.id and o.number > r.number) group by w.product_id order by w.product_id;

-- name: AddOwn :one
insert into label.own_label (product_id) values (sqlc.arg(product)) returning id;

-- name: ChangeOwn :execrows
-- Before a new revision or a decision. No row: somebody else was first, or ended it.
update label.own_label w set version = w.version + 1, ended_at = case when sqlc.arg(is_end)::boolean then now() end, ended_by = case when sqlc.arg(is_end)::boolean then sqlc.arg(by)::bigint end
where w.id = sqlc.arg(id) and w.version = sqlc.arg(version) and w.ended_at is null;

-- name: AddOwnRevision :one
-- is_accepted: true, or null for a draft.
insert into label.own_revision (own_label_id, number, drug_key, name, audience, min_age_months, max_age_months, written_by, copied_from, copied_version, copied_details, warned, is_accepted, decided_at, decided_by)
values (sqlc.arg(label), sqlc.arg(number), sqlc.arg(drug_key), sqlc.arg(name), sqlc.arg(audience), sqlc.narg(min_age), sqlc.narg(max_age), sqlc.arg(by)::bigint, sqlc.narg(copied_from), sqlc.narg(copied_version), sqlc.narg(copied_details), sqlc.narg(warned), case when sqlc.arg(is_accepted)::boolean then true end,
  case when sqlc.arg(is_accepted)::boolean then now() end, case when sqlc.arg(is_accepted)::boolean then sqlc.arg(by)::bigint end) returning id;

-- name: AddOwnLine :exec
insert into label.own_line (revision_id, position, field, phrase_revision_id, numbers, text_th) values (sqlc.arg(revision), sqlc.arg(position), sqlc.arg(field), sqlc.narg(phrase), sqlc.arg(numbers), sqlc.narg(text));

-- name: DecideOwn :exec
update label.own_revision r set is_accepted = sqlc.arg(is_accepted)::boolean, reason = sqlc.narg(reason), decided_at = now(), decided_by = sqlc.arg(by)::bigint where r.own_label_id = sqlc.arg(label) and r.number = sqlc.arg(number) and r.is_accepted is null;

-- name: ListWarnings :many
-- What the pharmacists of the legal entity keep to put on labels.
select w.id, w.text_th from label.own_warning w where w.ended_at is null order by w.id;

-- name: LockWarning :exec
-- Before somebody looks whether these words are there already, so that two who add them at once add one.
select pg_advisory_xact_lock(hashtextextended('label.own_warning ' || sqlc.arg(text)::text, 0));

-- name: FindWarning :one
select w.id from label.own_warning w where w.ended_at is null and w.text_th = sqlc.arg(text);

-- name: AddWarning :one
insert into label.own_warning (text_th, added_by) values (sqlc.arg(text), sqlc.arg(by)) returning id;

-- name: IsWarningEnded :one
-- Locked, so that it is ended once.
select (w.ended_at is not null)::boolean from label.own_warning w where w.id = sqlc.arg(id) for update;

-- name: EndWarning :exec
update label.own_warning w set ended_at = now(), ended_by = sqlc.arg(by)::bigint where w.id = sqlc.arg(id) and w.ended_at is null;
