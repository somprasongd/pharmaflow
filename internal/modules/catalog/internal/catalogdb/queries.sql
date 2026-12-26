-- name: LockProduct :exec
select p.id from catalog.product p where p.id = sqlc.arg(id) for no key update;

-- name: ReadProduct :one
-- With its base unit: every product has one.
select p.id, p.kind, p.was_drug, p.named_like_drug, p.legal_class, p.checked_at, p.trade_name, p.name_th, p.generic_name, p.strength_text, p.dosage_form, p.route, p.is_kit,
  p.has_ingredient, p.ingredients_complete, p.manufacturer, p.registration_no, p.version, u.name as base_unit
from catalog.product p join catalog.product_unit u on u.product_id = p.id and u.is_base where p.id = sqlc.arg(id);

-- name: ListIngredients :many
select i.ingredient_id, i.substance_name, coalesce(trim_scale(i.strength)::text, '')::text as strength, i.strength_unit, coalesce(trim_scale(i.per_amount)::text, '')::text as per_amount, i.per_unit
from catalog.product_ingredient i where i.product_id = sqlc.arg(product) order by i.position;

-- name: AddProduct :one
insert into catalog.product (kind, kind_by, kind_at, named_like_drug, legal_class, checked_by, checked_at, trade_name, name_th, generic_name, strength_text, dosage_form, route, is_kit,
  has_ingredient, ingredients_complete, manufacturer, registration_no, created_by, updated_by)
values (sqlc.narg(kind)::text, case when sqlc.narg(kind)::text is not null then sqlc.arg(by)::bigint end, case when sqlc.narg(kind)::text is not null then now() end,
  sqlc.arg(named_like_drug), sqlc.narg(legal_class), case when sqlc.arg(checked)::boolean then sqlc.arg(by)::bigint end, case when sqlc.arg(checked)::boolean then now() end,
  sqlc.arg(trade_name), sqlc.narg(name_th), sqlc.narg(generic_name), sqlc.narg(strength_text), sqlc.narg(dosage_form), sqlc.narg(route), sqlc.arg(is_kit),
  sqlc.narg(has_ingredient), sqlc.arg(ingredients_complete), sqlc.narg(manufacturer), sqlc.narg(registration_no), sqlc.arg(by)::bigint, sqlc.arg(by)::bigint)
returning id;

-- name: SaveProduct :exec
-- checked: the one who saves confirms what is saved now. check_again: what a pharmacist confirmed before does not hold any more.
update catalog.product p set
  kind = sqlc.narg(kind)::text,
  kind_by = case when p.kind is not distinct from sqlc.narg(kind)::text then p.kind_by when sqlc.narg(kind)::text is not null then sqlc.arg(by)::bigint end,
  kind_at = case when p.kind is not distinct from sqlc.narg(kind)::text then p.kind_at when sqlc.narg(kind)::text is not null then now() end,
  was_drug = sqlc.arg(was_drug), named_like_drug = sqlc.arg(named_like_drug), legal_class = sqlc.narg(legal_class),
  checked_by = case when sqlc.arg(checked)::boolean then sqlc.arg(by)::bigint when not sqlc.arg(check_again)::boolean then p.checked_by end,
  checked_at = case when sqlc.arg(checked)::boolean then now() when not sqlc.arg(check_again)::boolean then p.checked_at end,
  trade_name = sqlc.arg(trade_name), name_th = sqlc.narg(name_th), generic_name = sqlc.narg(generic_name), strength_text = sqlc.narg(strength_text),
  dosage_form = sqlc.narg(dosage_form), route = sqlc.narg(route), is_kit = sqlc.arg(is_kit), has_ingredient = sqlc.narg(has_ingredient),
  ingredients_complete = sqlc.arg(ingredients_complete), manufacturer = sqlc.narg(manufacturer), registration_no = sqlc.narg(registration_no),
  version = p.version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint
where p.id = sqlc.arg(id);

-- name: RemoveIngredients :exec
delete from catalog.product_ingredient i where i.product_id = sqlc.arg(product);

-- name: AddIngredient :exec
insert into catalog.product_ingredient (product_id, position, ingredient_id, substance_name, strength, strength_unit, per_amount, per_unit, created_by)
values (sqlc.arg(product), sqlc.arg(position), sqlc.narg(ingredient_id), sqlc.arg(substance_name), sqlc.narg(strength)::text::numeric, sqlc.narg(strength_unit),
  sqlc.narg(per_amount)::text::numeric, sqlc.narg(per_unit), sqlc.arg(by)::bigint);

-- name: AddBaseUnit :exec
insert into catalog.product_unit (product_id, name, factor, is_base, created_by, updated_by)
values (sqlc.arg(product), sqlc.arg(name), 1, true, sqlc.arg(by)::bigint, sqlc.arg(by)::bigint);

-- name: RenameBaseUnit :exec
-- Nothing is counted in it yet. The job that adds stock must stop this once there is any (PRD-04).
update catalog.product_unit u set name = sqlc.arg(name), updated_at = now(), updated_by = sqlc.arg(by)::bigint
where u.product_id = sqlc.arg(product) and u.is_base and u.name <> sqlc.arg(name);
