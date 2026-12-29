-- name: ListChoices :many
-- Of the legal entity of the transaction. No product: of all of them.
select l.product_id, l.audience, l.symptom, l.code::text as code, l.drug_key, l.label_key, l.version from label.product_label l
where l.code is not null and (cardinality(sqlc.arg(products)::bigint[]) = 0 or l.product_id = any (sqlc.arg(products)::bigint[])) order by l.product_id, l.symptom nulls first, l.audience, l.id;

-- name: ListDrugChanges :many
-- The last one of each of these products. One that never changed is not there.
select d.product_id, max(d.id)::bigint as last from label.drug_change d where d.product_id = any (sqlc.arg(products)::bigint[]) group by d.product_id;

-- name: AddDrugChange :exec
insert into label.drug_change (product_id, created_by) values (sqlc.arg(product), sqlc.arg(by));

-- name: Choose :execrows
-- No row: somebody else chose or stopped since this version. It is 0 where nothing is chosen.
insert into label.product_label as l (product_id, audience, symptom, code, drug_key, label_key, chosen_by)
values (sqlc.arg(product), sqlc.arg(audience), sqlc.narg(symptom), sqlc.arg(code)::text, sqlc.arg(drug_key), sqlc.arg(label_key), sqlc.arg(by))
on conflict on constraint product_label_one_each do update set code = excluded.code, drug_key = excluded.drug_key, label_key = excluded.label_key, version = l.version + 1, chosen_at = now(), chosen_by = excluded.chosen_by
where case when l.code is null then 0 else l.version end = sqlc.arg(version)::int;

-- name: StopChoosing :execrows
update label.product_label l set code = null, version = l.version + 1, chosen_at = now(), chosen_by = sqlc.arg(by)
where l.product_id = sqlc.arg(product) and l.audience = sqlc.arg(audience) and l.symptom is not distinct from sqlc.narg(symptom)::text and l.code is not null and l.version = sqlc.arg(version);
