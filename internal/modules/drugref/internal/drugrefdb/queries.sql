-- name: FindIngredients :many
-- By the number of a row, or by the number of the register that is the same in every shop.
select i.id, m.main_id, i.code, i.name_en from drugref.ingredient i join drugref.ingredient_main m on m.id = i.id
where i.id = any (sqlc.arg(ids)::bigint[]) or i.code = any (sqlc.arg(codes)::text[]);

-- name: ListCodes :many
select 'form'::text as list, f.code from drugref.dosage_form f
union all select 'unit', u.code from drugref.strength_unit u
union all select 'class', c.code from drugref.legal_class c;

-- name: IsDrugName :one
-- Whether one of these is the whole name of a drug or an ingredient, whatever the capitals and spaces.
with typed as (select lower(regexp_replace(btrim(n), '\s+', ' ', 'g')) as name from unnest(sqlc.arg(names)::text[]) n),
  known as (
    select r.trade_name as name from drugref.drug_registration r
    union all select r.name_th from drugref.drug_registration r
    union all select unnest(array[v.trade_name, v.name_th, v.generic_name]) from drugref.item_revision v join drugref.item i on i.id = v.item_id where i.kind = 'drug'
    union all select unnest(array[g.name_en, g.name_th]) from drugref.ingredient g
    union all select a.alias from drugref.ingredient_alias a)
select exists (select from known k join typed t on lower(regexp_replace(btrim(k.name), '\s+', ' ', 'g')) = t.name);
