-- name: FindIngredients :many
-- By the number of a row, or by the number of the register that is the same in every shop.
select i.id, m.main_id, i.code, i.name_en from drugref.ingredient i join drugref.ingredient_main m on m.id = i.id
where i.id = any (sqlc.arg(ids)::bigint[]) or i.code = any (sqlc.arg(codes)::text[]);

-- name: ListCodes :many
-- In the order to show them. No name in Thai: an empty text.
select 'form'::text as list, f.code, f.name_th::text as name_th, 0 as sort from drugref.dosage_form f
union all select 'unit', u.code, '', 0 from drugref.strength_unit u
union all select 'class', c.code, c.name_th, c.rank from drugref.legal_class c order by 1, sort, name_th, code;

-- name: SearchIngredients :many
-- By a part of any name. One that was merged is found as its main one. found_as is empty when it was one of the two names.
with names as (
    select i.id, i.name_en as name from drugref.ingredient i
    union all select i.id, i.name_th from drugref.ingredient i where i.name_th is not null
    union all select a.ingredient_id, a.alias from drugref.ingredient_alias a),
  found as (
    select distinct on (g.id) g.id, g.code, g.name_en, g.name_th, n.name, n.id = g.id and n.name in (g.name_en, coalesce(g.name_th, '')) as is_own,
      starts_with(lower(n.name), lower(sqlc.arg(typed)::text)) as is_first
    from names n join drugref.ingredient_main m on m.id = n.id join drugref.ingredient g on g.id = m.main_id
    where strpos(lower(n.name), lower(sqlc.arg(typed)::text)) > 0
    order by g.id, is_own desc, is_first desc, n.name)
select f.code, f.name_en, f.name_th, case when f.is_own then '' else f.name end::text as found_as from found f
order by f.is_first desc, lower(f.name_en), f.id limit sqlc.arg(most)::integer;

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
