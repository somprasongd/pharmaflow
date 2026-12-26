-- name: FindIngredients :many
-- By the number of a row, or by the number of the register that is the same in every shop.
select i.id, m.main_id, i.code, i.name_en from drugref.ingredient i join drugref.ingredient_main m on m.id = i.id
where i.id = any (sqlc.arg(ids)::bigint[]) or i.code = any (sqlc.arg(codes)::text[]);

-- name: ListCodes :many
select 'form'::text as list, f.code from drugref.dosage_form f
union all select 'unit', u.code from drugref.strength_unit u
union all select 'class', c.code from drugref.legal_class c;
