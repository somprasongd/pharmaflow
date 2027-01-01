-- name: LockProduct :exec
select p.id from catalog.product p where p.id = sqlc.arg(id) for no key update;

-- name: IsMerged :one
-- Into another one, which it counts as. Lock the product first.
select exists (select from catalog.product_merge m where m.product_id = sqlc.arg(id) and m.undone_at is null)::boolean;

-- name: IsMain :one
-- Whether something is merged into it, or with a unit only into that one. Lock the product first.
select exists (select from catalog.product_merge m where m.into_id = sqlc.arg(id) and m.undone_at is null and m.into_unit_id = coalesce(sqlc.narg(unit)::bigint, m.into_unit_id))::boolean;

-- name: ReadToMerge :one
-- may_be_drug: it is one, may be one, or somebody said once that it is. That it waits only for its barcode does not count: barcode_drug asks who may say more. Only the first of those has a legal class that counts. can_be_sold: as PricedUnits.
select p.version, p.trade_name, p.kind, p.legal_class, t.class_said, t.name as till_name, (p.checked_at is not null)::boolean as is_checked,
  (coalesce(p.checked_at, t.confirmed_at) is not null)::boolean as was_checked, (t.id is not null)::boolean as from_till,
  (p.kind is null or p.kind = 'drug' or p.was_drug or p.needs_pharmacist and t.barcode_drug is null or p.named_like_drug or t.class_said is not null)::boolean as may_be_drug,
  (catalog.cannot_sell(p.kind, p.legal_class, p.needs_pharmacist, p.named_like_drug, false) = '{}' and coalesce(p.legal_class in ('general', 'dangerous', 'special'), true))::boolean as can_be_sold,
  exists (select from catalog.product_merge o where o.into_id = p.id and o.undone_at is null)::boolean as is_main, m.into_id, m.into_unit_id, t.barcode_drug
from catalog.product p left join catalog.till_product t on t.product_id = p.id left join catalog.product_merge m on m.product_id = p.id and m.undone_at is null where p.id = sqlc.arg(id);

-- name: ListUnitsWithBarcode :many
-- What each unit of a product is called that has a barcode and is not the base unit: nobody says how much of another product that is.
select u.name from catalog.product_unit u where u.product_id = sqlc.arg(product) and not u.is_base and exists (select from catalog.product_barcode b where b.product_unit_id = u.id and b.removed_at is null) order by u.id;

-- name: ListShopsNotReady :many
select x.shop::bigint as shop from catalog.shops_not_ready(sqlc.arg(product), sqlc.arg(unit)) x (shop) order by x.shop;

-- name: MergeProduct :exec
insert into catalog.product_merge (product_id, into_id, into_unit_id, factor, needs_classifier, created_by)
values (sqlc.arg(product), sqlc.arg(into_product), sqlc.arg(unit), sqlc.arg(factor), sqlc.arg(needs_classifier), sqlc.arg(by));

-- name: ReadMerge :one
select m.into_id, m.needs_classifier, (m.undone_at is not null)::boolean as is_undone from catalog.product_merge m where m.id = sqlc.arg(id) and m.product_id = sqlc.arg(product);

-- name: SplitProduct :exec
-- Another version, so who saw the two before this does not merge them again without a look. updated_at stays, as in SavePicture.
with undone as (update catalog.product_merge m set undone_at = now(), undone_by = sqlc.arg(by)::bigint where m.id = sqlc.arg(id) returning m.product_id)
update catalog.product p set version = p.version + 1 from undone where p.id = undone.product_id;

-- name: ListMergedInto :many
-- What counts as one of these products now.
select m.id, m.product_id, m.into_id, m.factor, u.name as unit, p.trade_name, p.strength_text, m.needs_classifier, p.needs_pharmacist,
  (p.kind <> 'drug' and catalog.cannot_sell(p.kind, p.legal_class, p.needs_pharmacist, p.named_like_drug, false) = '{}')::boolean as is_no_drug, m.created_at, m.created_by
from catalog.product_merge m join catalog.product_unit u on u.id = m.into_unit_id join catalog.product p on p.id = m.product_id
where m.into_id = any (sqlc.arg(products)::bigint[]) and m.undone_at is null order by m.id;

-- name: ListMergedEver :many
-- What counts or counted as one of these products. undone_at is null while it does.
select m.product_id, m.into_id, m.factor, m.created_at, m.undone_at from catalog.product_merge m where m.into_id = any (sqlc.arg(products)::bigint[]) order by m.id;

-- name: ReadProduct :one
-- With its base unit: every product has one. And what this shop does with it: shop_version is null when it does not sell it. checked_elsewhere: at the till of another shop.
select p.id, p.item_id, p.kind, p.was_drug, p.needs_pharmacist, p.legal_class, p.checked_at, p.checked_by, p.class_by_registration, p.class_by_label, p.trade_name, p.name_th, p.generic_name, p.strength_text, p.dosage_form, p.bottle_ml, p.route, p.is_kit,
  p.has_ingredient, p.ingredients_complete, p.manufacturer, p.registration_no, p.picture_file_id, p.picture_to_check, p.version, u.name as base_unit,
  s.version as shop_version, s.storage_place, s.reorder_point, coalesce(s.is_quick, false)::boolean as is_quick, s.suspended, s.suspended_reason,
  catalog.cannot_sell(p.kind, p.legal_class, p.needs_pharmacist, p.named_like_drug, s.suspended)::text[] as cannot_sell,
  (t.id is not null)::boolean as from_till, (t.id is not null and h.id is null)::boolean as till_elsewhere, (t.barcode_drug is not null)::boolean as is_barcode_of_drug, h.said_at, h.said_by, h.class_said, h.class_by, h.class_at,
  coalesce(h.id is null and p.checked_at = t.class_at and p.checked_by = t.class_by, false)::boolean as checked_elsewhere, (t.id is not null and t.looked_at is null)::boolean as waits_from_till,
  main.id as main_id, main.trade_name as main_name, main.strength_text as main_strength
from catalog.product p join catalog.product_unit u on u.product_id = p.id and u.is_base
  left join catalog.till_product t on t.product_id = p.id left join catalog.till_product h on h.id = t.id and h.from_shop = sqlc.arg(shop)::bigint -- another shop does not hear who added it
  left join catalog.product_merge m on m.product_id = p.id and m.undone_at is null left join catalog.product main on main.id = m.into_id
  left join catalog.shop_product s on s.product_id = p.id and s.shop_id = sqlc.arg(shop)::bigint where p.id = sqlc.arg(id);

-- name: ListIngredients :many
select i.product_id, i.ingredient_id, i.substance_name, coalesce(trim_scale(i.strength)::text, '')::text as strength, i.strength_unit, coalesce(trim_scale(i.per_amount)::text, '')::text as per_amount, i.per_unit
from catalog.product_ingredient i where i.product_id = any (sqlc.arg(products)::bigint[]) order by i.product_id, i.position;

-- name: ListToLabel :many
-- Of the group, or with only_sold only what this shop sells and has not suspended. No product: all of them.
select p.id, p.version, p.kind, p.is_kit, p.dosage_form, p.route, p.has_ingredient, p.ingredients_complete, p.trade_name, p.name_th, p.generic_name, p.registration_no, p.strength_text from catalog.product p
where (cardinality(sqlc.arg(products)::bigint[]) = 0 or p.id = any (sqlc.arg(products)::bigint[]))
  and (not sqlc.arg(only_sold)::boolean or exists (select from catalog.shop_product s where s.product_id = p.id and s.shop_id = sqlc.arg(shop)::bigint and not s.suspended)
    and not exists (select from catalog.product_merge m where m.product_id = p.id and m.undone_at is null)) order by p.id;

-- name: ListLabelKeys :many
-- Of what this shop sells and has not suspended: another key whenever something is another by which a label is looked for (ListToLabel), or the name and the strength that are printed with it.
select p.id, left(md5(jsonb_build_array(p.kind, p.is_kit, p.dosage_form, p.route, p.has_ingredient, p.ingredients_complete, p.generic_name, p.strength_text,
  array(select jsonb_build_array(i.ingredient_id, trim_scale(i.strength), i.strength_unit, trim_scale(i.per_amount), i.per_unit) from catalog.product_ingredient i where i.product_id = p.id order by i.position))::text), 12)::text as key
from catalog.product p join catalog.shop_product s on s.product_id = p.id and s.shop_id = sqlc.arg(shop)::bigint where not s.suspended and not exists (select from catalog.product_merge m where m.product_id = p.id and m.undone_at is null);

-- name: AddProduct :one
-- No row: the group has a product of this item of the central data already. by: 0 when a till sent it, here and in the four after it, as nobody was there.
-- said_by, said_at: then who confirmed its kind and class at the till, and when.
insert into catalog.product (item_id, item_revision_id, seen_release_id, kind, kind_by, kind_at, named_like_drug, needs_pharmacist, legal_class, class_by_registration, class_by_label, checked_by, checked_at, trade_name, name_th, generic_name, strength_text, dosage_form, bottle_ml, route, is_kit,
  has_ingredient, ingredients_complete, manufacturer, registration_no, created_by, updated_by)
values (sqlc.narg(item), sqlc.narg(item_revision), sqlc.narg(seen_release), sqlc.narg(kind)::text, case when sqlc.narg(kind)::text is not null then coalesce(nullif(sqlc.arg(by)::bigint, 0), sqlc.narg(said_by)) end, case when sqlc.narg(kind)::text is not null then now() end,
  sqlc.arg(named_like_drug), sqlc.arg(needs_pharmacist), sqlc.narg(legal_class), sqlc.narg(class_by_registration), sqlc.narg(class_by_label), case when sqlc.arg(checked)::boolean then coalesce(nullif(sqlc.arg(by)::bigint, 0), sqlc.narg(said_by)) end, case when sqlc.arg(checked)::boolean then coalesce(sqlc.narg(said_at)::timestamptz, now()) end,
  sqlc.arg(trade_name), sqlc.narg(name_th), sqlc.narg(generic_name), sqlc.narg(strength_text), sqlc.narg(dosage_form), sqlc.narg(bottle_ml), sqlc.narg(route), sqlc.arg(is_kit),
  sqlc.narg(has_ingredient), sqlc.arg(ingredients_complete), sqlc.narg(manufacturer), sqlc.narg(registration_no), nullif(sqlc.arg(by)::bigint, 0), nullif(sqlc.arg(by)::bigint, 0))
on conflict (organization_id, item_id) do nothing returning id;

-- name: SaveProduct :exec
-- checked: the one who saves confirms what is saved now. check_again: what a pharmacist confirmed before does not hold any more.
-- renamed: the picture may show something else now.
with confirmed as (update catalog.till_product t set confirmed_at = now() where sqlc.arg(checked)::boolean and t.product_id = sqlc.arg(id) and t.confirmed_at is null)
update catalog.product p set
  kind = sqlc.narg(kind)::text,
  kind_by = case when p.kind is not distinct from sqlc.narg(kind)::text then p.kind_by when sqlc.narg(kind)::text is not null then sqlc.arg(by)::bigint end,
  kind_at = case when p.kind is not distinct from sqlc.narg(kind)::text then p.kind_at when sqlc.narg(kind)::text is not null then now() end,
  was_drug = sqlc.arg(was_drug), named_like_drug = sqlc.arg(named_like_drug), needs_pharmacist = sqlc.arg(needs_pharmacist), legal_class = sqlc.narg(legal_class),
  class_by_registration = case when not sqlc.arg(checked)::boolean then p.class_by_registration end, class_by_label = case when not sqlc.arg(checked)::boolean then p.class_by_label end,
  checked_by = case when sqlc.arg(checked)::boolean then sqlc.arg(by)::bigint when not sqlc.arg(check_again)::boolean then p.checked_by end,
  checked_at = case when sqlc.arg(checked)::boolean then now() when not sqlc.arg(check_again)::boolean then p.checked_at end,
  trade_name = sqlc.arg(trade_name), name_th = sqlc.narg(name_th), generic_name = sqlc.narg(generic_name), strength_text = sqlc.narg(strength_text),
  dosage_form = sqlc.narg(dosage_form), bottle_ml = sqlc.narg(bottle_ml), route = sqlc.narg(route), is_kit = sqlc.arg(is_kit), has_ingredient = sqlc.narg(has_ingredient),
  ingredients_complete = sqlc.arg(ingredients_complete), manufacturer = sqlc.narg(manufacturer), registration_no = sqlc.narg(registration_no),
  picture_to_check = p.picture_to_check or sqlc.arg(renamed)::boolean and p.picture_file_id is not null,
  named_version = case when sqlc.arg(renamed)::boolean then p.version + 1 else p.named_version end,
  version = p.version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint
where p.id = sqlc.arg(id);

-- name: ReadPicture :one
-- 0: it has none.
select coalesce(p.picture_file_id, 0)::bigint as file, p.picture_to_check, p.version, p.named_version from catalog.product p where p.id = sqlc.arg(id);

-- name: SavePicture :exec
-- 0: none. to_check: who saves it has not seen what the product is called now. The version stays, so a form that is open can still be saved. So does
-- updated_at: PricedUnits takes it for a change of what was sold, and a bill that comes in late would lose its reasons. The audit log says who and when.
update catalog.product p set picture_file_id = nullif(sqlc.arg(file)::bigint, 0), picture_to_check = sqlc.arg(to_check)::boolean
where p.id = sqlc.arg(id);

-- name: FindSentPicture :one
-- The one that this person sent with this event.
select s.file_id, (s.outcome is null)::boolean as is_waiting from catalog.sent_picture s
where s.product_id = sqlc.arg(product) and s.created_by = sqlc.arg(by) and s.event_id = sqlc.arg(event);

-- name: ReadSentPicture :one
select s.id, s.outcome from catalog.sent_picture s where s.product_id = sqlc.arg(product) and s.file_id = sqlc.arg(file);

-- name: ReplaceWaiting :one
-- The one that waits gives its place to another. No row: none waits.
update catalog.sent_picture s set outcome = 'replaced', ended_at = now(), ended_by = sqlc.arg(by)::bigint
where s.product_id = sqlc.arg(product) and s.outcome is null returning s.file_id;

-- name: AddSentPicture :exec
insert into catalog.sent_picture (product_id, file_id, event_id, seen_file_id, created_by)
values (sqlc.arg(product), sqlc.arg(file), sqlc.arg(event), nullif(sqlc.arg(seen)::bigint, 0), sqlc.arg(by));

-- name: EndSentPicture :exec
update catalog.sent_picture s set outcome = sqlc.arg(outcome)::text, ended_at = now(), ended_by = sqlc.arg(by)::bigint where s.id = sqlc.arg(id);

-- name: RenameWaiting :exec
update catalog.sent_picture s set is_renamed = true where s.product_id = sqlc.arg(product) and s.outcome is null and not s.is_renamed;

-- name: IsPictureFor :one
-- Whether somebody who may not edit products sees this file: a product has it, or it waits and they sent it.
select (exists (select from catalog.product p where p.picture_file_id = sqlc.arg(file)::bigint)
  or exists (select from catalog.sent_picture s where s.file_id = sqlc.arg(file)::bigint and s.outcome is null and s.created_by = sqlc.arg(by)::bigint))::boolean;

-- name: ListWaitingPictures :many
-- Those that somebody sent from this shop, and those of what it sells. The first that came is the first. after: the last of the page before.
select s.id, s.product_id, s.file_id, s.is_renamed, s.seen_file_id is distinct from p.picture_file_id as is_picture_changed, s.created_at, s.created_by,
  p.trade_name, p.name_th, p.generic_name, p.strength_text, p.picture_file_id, p.version
from catalog.sent_picture s join catalog.product p on p.id = s.product_id
where s.outcome is null and not exists (select from catalog.product_merge m where m.product_id = s.product_id and m.undone_at is null)
  and (s.from_shop = sqlc.arg(shop)::bigint or exists (select from catalog.shop_product h where h.shop_id = sqlc.arg(shop)::bigint and h.product_id = s.product_id))
  and (sqlc.narg(after)::bigint is null or s.id > sqlc.narg(after)::bigint)
order by s.id limit sqlc.arg(most)::integer;

-- name: ListSentPictures :many
-- What one person sent from this shop, the last one first. product: only of this one. before: the last of the page before.
select s.id, s.product_id, s.file_id, coalesce(s.outcome, 'waiting') as outcome, s.created_at, s.ended_at, p.trade_name, p.name_th, p.generic_name, p.strength_text
from catalog.sent_picture s join catalog.product p on p.id = s.product_id
where s.created_by = sqlc.arg(by)::bigint and s.from_shop = sqlc.arg(shop)::bigint
  and (sqlc.narg(product)::bigint is null or s.product_id = sqlc.narg(product)::bigint) and (sqlc.narg(before)::bigint is null or s.id < sqlc.narg(before)::bigint)
order by s.id desc limit sqlc.arg(most)::integer;

-- name: CountWaitingPictures :one
-- As ListWaitingPictures.
select count(*) from catalog.sent_picture s
where s.outcome is null and not exists (select from catalog.product_merge m where m.product_id = s.product_id and m.undone_at is null)
  and (s.from_shop = sqlc.arg(shop)::bigint or exists (select from catalog.shop_product h where h.shop_id = sqlc.arg(shop)::bigint and h.product_id = s.product_id));

-- name: RemoveIngredients :exec
delete from catalog.product_ingredient i where i.product_id = sqlc.arg(product);

-- name: AddIngredient :exec
insert into catalog.product_ingredient (product_id, position, ingredient_id, substance_name, strength, strength_unit, per_amount, per_unit, created_by)
values (sqlc.arg(product), sqlc.arg(position), sqlc.narg(ingredient_id), sqlc.arg(substance_name), sqlc.narg(strength)::text::numeric, sqlc.narg(strength_unit),
  sqlc.narg(per_amount)::text::numeric, sqlc.narg(per_unit), sqlc.arg(by)::bigint);

-- name: AddBaseUnit :exec
insert into catalog.product_unit (product_id, name, factor, is_base, created_by, updated_by)
values (sqlc.arg(product), sqlc.arg(name), 1, true, nullif(sqlc.arg(by)::bigint, 0), nullif(sqlc.arg(by)::bigint, 0));

-- name: RenameBaseUnit :exec
-- Only while nothing is counted in it: see HasReorderPoint, HasPrice and what New is told about stock.
update catalog.product_unit u set name = sqlc.arg(name), updated_at = now(), updated_by = sqlc.arg(by)::bigint
where u.product_id = sqlc.arg(product) and u.is_base and u.name <> sqlc.arg(name);

-- name: HasReorderPoint :one
-- In any shop of the group. Lock the product first, as who sets one does.
select catalog.has_reorder_point(sqlc.arg(product))::boolean;

-- name: HasPrice :one
-- Now or later, in any shop of the group. Lock the product first, as who sets one does.
select catalog.has_price(sqlc.arg(product))::boolean;

-- name: HasProduct :one
select exists (select from catalog.product p where p.id = sqlc.arg(id));

-- name: FindByStrength :many
-- What has one of these words in its names or ingredients, looked up in the index, and which of them, from 1. No words:
-- all. Without has_strength only what may have the other words in its strength. The program compares the strengths.
with hit as (select h.id, array_agg(w.n)::bigint[] as found from unnest(sqlc.arg(words)::text[]) with ordinality w (word, n)
  cross join lateral (select catalog.find_products(array[w.word]) as id) h group by h.id)
select p.id, p.kind, p.strength_text, coalesce(hit.found, '{}')::bigint[] as found, concat_ws(e'\n', p.trade_name, p.name_th, p.generic_name,
  case when sqlc.arg(has_strength)::boolean then (select string_agg(i.substance_name, e'\n') from catalog.product_ingredient i where i.product_id = p.id) end)::text as names
from catalog.product p left join hit on hit.id = p.id
where case when cardinality(sqlc.arg(words)::text[]) = 0 then true when hit.id is null then false
  when cardinality(hit.found) = cardinality(sqlc.arg(words)::text[]) then sqlc.arg(has_strength)::boolean else p.strength_text is not null end;

-- name: ListProducts :many
-- A page of the products of this shop, or with the status not_in_shop of the others that the group has. Those whose name
-- begins with what was typed come first. same and maybe: what FindByStrength found, and names what was typed without the
-- strengths. With has_strength those of same come before all others. priced: products to leave out. ids: only these, or none for all but those that were merged into another, which only an old link names. from_till: only what CountFromTill counts. unchecked: only what no pharmacist has checked, first
-- those whose sources differ about the class, and in the order of strictest, the legal classes. after: the last product of the page before, and
-- after_place its place then, because a pharmacist may have confirmed it since.
with x as not materialized (
  select p.id, p.trade_name, p.name_th, p.generic_name, p.strength_text, p.kind, p.legal_class, p.checked_at is not null as is_checked, p.picture_file_id, p.picture_to_check, p.version, s.id is not null as in_shop, s.suspended, s.storage_place,
    catalog.cannot_sell(p.kind, p.legal_class, p.needs_pharmacist, p.named_like_drug, s.suspended)::text[] as cannot_sell,
    sqlc.arg(has_strength)::boolean and p.id not in (select unnest(sqlc.arg(same)::bigint[])) as is_other_strength,
    case when starts_with(lower(p.trade_name), lower(sqlc.arg(typed)::text)) or starts_with(lower(p.name_th), lower(sqlc.arg(typed)::text)) then 0
      when starts_with(lower(p.trade_name), sqlc.arg(names)::text) or starts_with(lower(p.name_th), sqlc.arg(names)::text) then 1 else 2 end as later,
    case when sqlc.arg(unchecked)::boolean then coalesce(array_position(sqlc.arg(strictest)::text[], p.legal_class), cardinality(sqlc.arg(strictest)::text[]) + 1)
      + case when p.class_by_label is null then cardinality(sqlc.arg(strictest)::text[]) + 1 else 0 end else 0 end as place
  from catalog.product p left join catalog.shop_product s on s.product_id = p.id and s.shop_id = sqlc.arg(shop)::bigint
)
select x.id, x.trade_name, x.name_th, x.generic_name, x.strength_text, x.kind, x.legal_class, x.storage_place, x.cannot_sell, x.is_checked::boolean as is_checked, x.picture_file_id, x.picture_to_check, x.version, x.place::integer as place, u.name as base_unit
from x join catalog.product_unit u on u.product_id = x.id and u.is_base
where (sqlc.arg(typed)::text = '' or x.id in (select catalog.find_products(sqlc.arg(words)::text[]))
    or x.id in (select unnest(sqlc.arg(same)::bigint[] || sqlc.arg(maybe)::bigint[]))
    or x.id in (select b.product_id from catalog.barcode_now b where b.gtin = catalog.gtin(replace(sqlc.arg(typed)::text, ' ', '')) and b.confirmed_at is not null))
  and not (sqlc.arg(unchecked)::boolean and x.is_checked)
  and not (sqlc.arg(no_picture)::boolean and x.picture_file_id is not null)
  and (not sqlc.arg(from_till)::boolean or x.id in (select t.product_id from catalog.till_product t left join catalog.product_barcode b on b.id = t.barcode_id where t.looked_at is null or b.confirmed_at is null and b.removed_at is null and b.id is not null))
  and x.id not in (select unnest(sqlc.arg(priced)::bigint[])) and case cardinality(sqlc.arg(ids)::bigint[]) when 0 then not exists (select from catalog.product_merge m where m.product_id = x.id and m.undone_at is null) else x.id = any (sqlc.arg(ids)::bigint[]) end
  and (sqlc.narg(kind)::text is null or x.kind = sqlc.narg(kind)::text)
  and case sqlc.arg(status)::text when '' then x.in_shop when 'not_in_shop' then not x.in_shop when 'suspended' then x.suspended
    when 'can_sell' then x.cannot_sell = '{}' when 'cannot_sell' then x.in_shop and not x.suspended and x.cannot_sell <> '{}' end
  and (sqlc.narg(after)::bigint is null or (x.is_other_strength, x.place, x.later, lower(x.trade_name), x.id) > (select a.is_other_strength, coalesce(sqlc.narg(after_place)::integer, a.place), a.later, lower(a.trade_name), a.id from x a where a.id = sqlc.narg(after)::bigint))
order by x.is_other_strength, x.place, x.later, lower(x.trade_name), x.id limit sqlc.arg(most)::integer;

-- name: CountPending :one
-- Of what this shop sells and has not suspended, each in one of these at most. waiting: it cannot be sold, and not only
-- because nobody said what kind it is, which takes no pharmacist. unchecked: it can be sold, also what is said not to be a drug.
select count(*) filter (where x.cannot_sell <> '{}' and x.cannot_sell <> '{kind_unknown}') as waiting,
  count(*) filter (where x.cannot_sell = '{kind_unknown}') as kind_unknown,
  count(*) filter (where x.cannot_sell = '{}' and x.checked_at is null) as unchecked
from (select p.checked_at, catalog.cannot_sell(p.kind, p.legal_class, p.needs_pharmacist, p.named_like_drug, s.suspended) as cannot_sell
  from catalog.shop_product s join catalog.product p on p.id = s.product_id where s.shop_id = sqlc.arg(shop)::bigint and not s.suspended
    and not exists (select from catalog.product_merge m where m.product_id = p.id and m.undone_at is null)) x;

-- name: SaveInShop :exec
-- Also begins to sell it here. updated_at stays with only another quick button, as in SavePicture.
insert into catalog.shop_product (product_id, storage_place, reorder_point, is_quick, created_by, updated_by)
values (sqlc.arg(product), sqlc.narg(storage_place), sqlc.narg(reorder_point), sqlc.arg(is_quick), sqlc.arg(by)::bigint, sqlc.arg(by)::bigint)
on conflict (shop_id, product_id) do update set storage_place = excluded.storage_place, reorder_point = excluded.reorder_point, is_quick = excluded.is_quick,
  version = shop_product.version + 1, updated_by = excluded.updated_by,
  updated_at = case when (shop_product.storage_place, shop_product.reorder_point) is distinct from (excluded.storage_place, excluded.reorder_point) then now() else shop_product.updated_at end;

-- name: LockQuick :exec
-- Nobody else adds a quick button to this shop until the end. Always after LockProduct.
select pg_advisory_xact_lock(hashtextextended('catalog.quick', sqlc.arg(shop)::bigint));

-- name: ListQuick :many
-- Also those that are suspended: the button says why.
select p.trade_name, p.strength_text, s.suspended from catalog.shop_product s join catalog.product p on p.id = s.product_id
where s.shop_id = sqlc.arg(shop)::bigint and s.is_quick and not exists (select from catalog.product_merge m where m.product_id = p.id and m.undone_at is null) order by lower(p.trade_name), p.id;

-- name: Suspend :exec
-- No reason: it is sold again.
update catalog.shop_product s set suspended = sqlc.narg(reason)::text is not null, suspended_reason = sqlc.narg(reason)::text,
  version = s.version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint
where s.shop_id = sqlc.arg(shop)::bigint and s.product_id = sqlc.arg(product);

-- name: FindCopies :many
-- The products of the group that were copied from these items of the central data.
select p.id, p.item_id::bigint as item_id from catalog.product p where p.item_id = any (sqlc.arg(central)::bigint[]);

-- name: AddUnit :one
insert into catalog.product_unit (product_id, name, factor, is_base, replaces_id, created_by, updated_by)
values (sqlc.arg(product), sqlc.arg(name), sqlc.arg(factor), false, sqlc.narg(replaces), sqlc.arg(by)::bigint, sqlc.arg(by)::bigint) returning id;

-- name: SellInShop :exec
-- What the shop says about one that it sells already stays.
insert into catalog.shop_product (product_id, created_by, updated_by) values (sqlc.arg(product), nullif(sqlc.arg(by)::bigint, 0), nullif(sqlc.arg(by)::bigint, 0))
on conflict (shop_id, product_id) do nothing;

-- name: ProductVersion :one
select p.version from catalog.product p where p.id = sqlc.arg(id);

-- name: NextVersion :exec
-- Of a product whose units or barcodes change, so a form that somebody has open does not save over it. holds: it changes what
-- a pharmacist confirmed with a drug. That stays only when the same person changes it and may still classify. It is sold as before,
-- unless waits: then it is not until a pharmacist confirms it.
update catalog.product p set
  checked_by = case when not sqlc.arg(holds)::boolean or p.kind is distinct from 'drug' or (sqlc.arg(may_classify)::boolean and p.checked_by = sqlc.arg(by)::bigint) then p.checked_by end,
  checked_at = case when not sqlc.arg(holds)::boolean or p.kind is distinct from 'drug' or (sqlc.arg(may_classify)::boolean and p.checked_by = sqlc.arg(by)::bigint) then p.checked_at end,
  needs_pharmacist = p.needs_pharmacist or sqlc.arg(waits)::boolean,
  version = p.version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint where p.id = sqlc.arg(id);

-- name: ListUnits :many
select u.id, u.name, u.factor, u.is_base, u.replaces_id from catalog.product_unit u
where u.product_id = sqlc.arg(product) and u.retired_at is null order by u.is_base desc, u.factor, u.id;

-- name: WasUnit :one
-- Whether the product had this unit, and nothing that came in place of it, also after more changes, is in use.
with recursive line as (
  select u.id, u.retired_at from catalog.product_unit u where u.id = sqlc.arg(id) and u.product_id = sqlc.arg(product)
  union all select n.id, n.retired_at from catalog.product_unit n join line on n.replaces_id = line.id)
select coalesce(bool_and(line.retired_at is not null), false)::boolean from line;

-- name: RenameUnit :exec
update catalog.product_unit u set name = sqlc.arg(name), updated_at = now(), updated_by = sqlc.arg(by)::bigint where u.id = sqlc.arg(id);

-- name: RetireUnit :exec
update catalog.product_unit u set retired_at = now(), retired_by = sqlc.arg(by)::bigint, updated_at = now(), updated_by = sqlc.arg(by)::bigint where u.id = sqlc.arg(id);

-- name: ListBarcodes :many
-- Also those that were taken off, for who sends that again.
select b.id, b.product_unit_id, b.barcode, b.gtin, b.confirmed_at, b.confirmed_by, (b.removed_at is not null)::boolean as is_removed,
  (b.confirmed_at is not null or catalog.scanned_by_till(b.id, sqlc.arg(shop)::bigint))::boolean as can_scan
from catalog.product_barcode b join catalog.product_unit u on u.id = b.product_unit_id where u.product_id = sqlc.arg(product) order by b.id;

-- name: FindBarcode :one
-- What it is on, and why this shop cannot sell the product. Only the whole number counts.
select b.id, b.barcode, (b.confirmed_at is not null)::boolean as is_confirmed, (b.confirmed_at is not null or catalog.scanned_by_till(b.id, sqlc.arg(shop)::bigint))::boolean as can_scan, u.id as unit_id, u.name as unit, u.factor, p.id as product_id, p.trade_name, p.name_th, p.generic_name, p.strength_text,
  p.kind, p.legal_class, (p.checked_at is not null)::boolean as is_checked, p.picture_file_id, p.picture_to_check, p.version, base.name as base_unit, s.storage_place,
  catalog.cannot_sell(p.kind, p.legal_class, p.needs_pharmacist, p.named_like_drug, s.suspended)::text[] as cannot_sell
from catalog.barcode_now b join catalog.product_unit u on u.id = b.unit_id join catalog.product p on p.id = b.product_id
  join catalog.product_unit base on base.product_id = p.id and base.is_base
  left join catalog.shop_product s on s.product_id = p.id and s.shop_id = sqlc.arg(shop)::bigint
where b.gtin = catalog.gtin(sqlc.arg(code)::text);

-- name: FindProductsByBarcode :many
-- The one of the group that has it, on whichever of its units, and those that were merged into that one. No row also when the text is no barcode.
with its as (select b.product_id from catalog.barcode_now b where b.gtin = catalog.gtin(sqlc.arg(code)::text))
select its.product_id::bigint as product_id from its union all select m.product_id from its join catalog.product_merge m on m.into_id = its.product_id and m.undone_at is null;

-- name: ListNamesByBarcode :many
-- The one that has each of these codes. position: of the code, from 1.
select c.position::bigint as position, p.trade_name, p.kind, p.legal_class from unnest(sqlc.arg(codes)::text[]) with ordinality c(code, position)
  join catalog.barcode_now b on b.gtin = catalog.gtin(c.code) join catalog.product p on p.id = b.product_id;

-- name: IsBarcode :one
select (catalog.gtin(sqlc.arg(code)::text) is not null)::boolean;

-- name: AddBarcode :one
-- Confirmed by who adds it, and by nobody when a till did. No row: the group uses the number already.
insert into catalog.product_barcode (product_unit_id, barcode, confirmed_by, confirmed_at, created_by, updated_by)
values (sqlc.arg(unit), sqlc.arg(barcode), nullif(sqlc.arg(by)::bigint, 0), case when sqlc.arg(by)::bigint <> 0 then now() end, nullif(sqlc.arg(by)::bigint, 0), nullif(sqlc.arg(by)::bigint, 0))
on conflict (organization_id, gtin) where removed_at is null do nothing returning id;

-- name: ConfirmBarcode :exec
update catalog.product_barcode b set confirmed_by = sqlc.arg(by)::bigint, confirmed_at = now(), updated_at = now(), updated_by = sqlc.arg(by)::bigint where b.id = sqlc.arg(id);

-- name: MoveBarcodes :exec
-- To the unit with another factor. Somebody saw them on a pack of the old one, so nobody has confirmed them now.
update catalog.product_barcode b set product_unit_id = sqlc.arg(new_unit), confirmed_by = null, confirmed_at = null, updated_at = now(), updated_by = sqlc.arg(by)::bigint
where b.product_unit_id = sqlc.arg(old_unit) and b.removed_at is null;

-- name: AskAgainForBarcodes :exec
-- Every unit is counted in the base unit, so with another base unit none of them is what somebody confirmed, or what a till scanned.
update catalog.product_barcode b set confirmed_by = null, confirmed_at = null, updated_at = now(), updated_by = sqlc.arg(by)::bigint
from catalog.product_unit u where u.id = b.product_unit_id and u.product_id = sqlc.arg(product) and b.removed_at is null and (b.confirmed_at is not null or b.updated_by is null);

-- name: RemoveBarcodes :exec
-- One, or all of a unit.
update catalog.product_barcode b set removed_by = sqlc.arg(by)::bigint, removed_at = now(), updated_at = now(), updated_by = sqlc.arg(by)::bigint
where (b.id = sqlc.narg(id) or b.product_unit_id = sqlc.narg(unit)) and b.removed_at is null;

-- name: Clock :one
-- Not when the transaction began: it may have waited for a lock.
select clock_timestamp()::timestamptz;

-- name: PricesFrom :many
-- Of these units in this shop: for each price what holds at a time, and all that begins later. One that was cancelled is
-- there only when it was to begin later. A price of null: from then on there is none.
with x as materialized (
  select distinct on (p.product_unit_id, p.price_type, p.min_qty, p.starts_at) p.id, p.product_unit_id, p.price_type, p.min_qty, p.price_satang, p.is_total, p.is_cancelled, p.starts_at, p.created_at, p.created_by
  from catalog.product_price p where p.shop_id = sqlc.arg(shop)::bigint and p.product_unit_id = any (sqlc.arg(units)::bigint[])
  order by p.product_unit_id, p.price_type, p.min_qty, p.starts_at, p.id desc)
select y.id, y.product_unit_id, y.price_type, y.min_qty, y.price_satang, y.is_total, y.is_cancelled, y.starts_at, y.created_at, y.created_by
from (select x.*, max(x.starts_at) filter (where not x.is_cancelled and x.starts_at <= sqlc.arg(at)::timestamptz) over (partition by x.product_unit_id, x.price_type, x.min_qty) as holds from x) y
where y.starts_at > sqlc.arg(at)::timestamptz or y.starts_at = y.holds
order by y.product_unit_id, y.price_type, y.min_qty, y.starts_at;

-- name: ProductsWithPrices :many
-- Those for which this shop ever set a price, whatever became of it.
select distinct u.product_id from catalog.product_unit u join catalog.product_price p on p.product_unit_id = u.id where p.shop_id = sqlc.arg(shop)::bigint;

-- name: RetailAdded :one
-- When the price began that a transaction added for one of a unit. created_at is when that transaction began.
select p.starts_at from catalog.product_price p where p.shop_id = sqlc.arg(shop)::bigint and p.product_unit_id = sqlc.arg(unit) and p.price_type = 'retail' and p.min_qty = 1 and p.created_at = sqlc.arg(added);

-- name: LastPrices :many
-- The last row of each unit in this shop, which tells whether somebody changed a price meanwhile.
select p.product_unit_id, max(p.id)::bigint as id from catalog.product_price p
where p.shop_id = sqlc.arg(shop)::bigint and p.product_unit_id = any (sqlc.arg(units)::bigint[]) group by p.product_unit_id;

-- name: ListPriceChanges :many
-- All that this shop set for a product, also for units that are not used any more, the last first. before: the last one of
-- the page before.
select p.id, p.product_unit_id, u.name as unit, u.factor, (u.retired_at is not null)::boolean as is_retired, p.price_type, p.min_qty, p.price_satang, p.is_total, p.is_cancelled, p.starts_at, p.created_at, p.created_by
from catalog.product_price p join catalog.product_unit u on u.id = p.product_unit_id
where p.shop_id = sqlc.arg(shop)::bigint and u.product_id = sqlc.arg(product) and (sqlc.narg(before)::bigint is null or p.id < sqlc.narg(before)::bigint)
order by p.id desc limit sqlc.arg(most)::integer;

-- name: AddPrice :exec
insert into catalog.product_price (product_unit_id, price_type, min_qty, price_satang, is_total, is_cancelled, starts_at, created_by)
values (sqlc.arg(unit), sqlc.arg(price_type), sqlc.arg(min_qty), sqlc.narg(price_satang), sqlc.arg(is_total), sqlc.arg(is_cancelled), sqlc.arg(starts_at), nullif(sqlc.arg(by)::bigint, 0));

-- name: PricedUnits :many
-- What the price of these units goes by, besides the prices, and why this shop cannot sell them. is_retired: at that time.
-- is_changed: somebody saved the product since, and nobody kept what it was. is_shop_changed: the same of what this shop
-- does with it. The documents say nothing about selling the classes that are not named here.
select u.id, p.kind, p.legal_class, p.has_ingredient, p.needs_pharmacist, p.named_like_drug, coalesce(s.updated_at > sqlc.arg(at)::timestamptz, false)::boolean as is_shop_changed,
  (catalog.cannot_sell(p.kind, p.legal_class, p.needs_pharmacist, p.named_like_drug, s.suspended)
    || case when p.legal_class not in ('general', 'dangerous', 'special') then array['class_without_rule'] end)::text[] as cannot_sell, (p.updated_at > sqlc.arg(at)::timestamptz)::boolean as is_changed, (u.retired_at is not null and u.retired_at <= sqlc.arg(at)::timestamptz)::boolean as is_retired
from catalog.product_unit u join catalog.product p on p.id = u.product_id
  left join catalog.shop_product s on s.product_id = p.id and s.shop_id = sqlc.arg(shop)::bigint and s.created_at <= sqlc.arg(at)::timestamptz
where u.id = any (sqlc.arg(units)::bigint[]);

-- name: KeepProducts :exec
-- Until the transaction ends nobody changes these, and so nobody renames their base unit: who does takes LockProduct first.
select p.id from catalog.product p where p.id = any (sqlc.arg(products)::bigint[]) order by p.id for share;

-- name: ListNamesOf :many
-- barcode_of: the drug that had the barcode that a bill sent for it.
select p.id, p.version, p.trade_name, p.strength_text, p.picture_file_id, p.kind, p.legal_class, d.trade_name as barcode_of
from catalog.product p left join catalog.till_product t on t.product_id = p.id left join catalog.product d on d.id = t.barcode_drug where p.id = any (sqlc.arg(products)::bigint[]) order by p.id;

-- name: ListOnShelf :many
select p.id, p.trade_name, p.strength_text, u.name as base_unit, s.storage_place
from catalog.product p join catalog.product_unit u on u.product_id = p.id and u.is_base
  left join catalog.shop_product s on s.product_id = p.id and s.shop_id = sqlc.arg(shop)::bigint where p.id = any (sqlc.arg(products)::bigint[]);

-- name: ListUnitsOf :many
-- Also those that are retired. needs_expiry: it is a medicine, a medical supply or food, or may be one.
select u.id, u.product_id, u.name, u.factor, b.name as base_unit, u.replaces_id, (u.retired_at is not null)::boolean as is_retired,
  (p.kind is null or p.kind in ('drug', 'herbal', 'medical_supply', 'supplement', 'food') or p.needs_pharmacist or p.named_like_drug)::boolean as needs_expiry,
  m.into_id, m.into_unit_id, m.factor as into_factor
from catalog.product_unit u join catalog.product_unit b on b.product_id = u.product_id and b.is_base join catalog.product p on p.id = u.product_id
  left join catalog.product_merge m on m.product_id = p.id and m.undone_at is null where u.product_id = any (sqlc.arg(products)::bigint[]);

-- name: ListToAskAbout :many
-- Those that are, or may be, a drug or a herbal, as ToPrice.AsDrug says it.
select p.id from catalog.product p where p.id = any (sqlc.arg(products)::bigint[]) and (p.kind is null or p.kind in ('drug', 'herbal') or p.needs_pharmacist or p.named_like_drug);

-- name: AddedAfter :many
-- Which of these products and units somebody added after a time. Of each row one number is not 0.
select p.id::bigint as product, 0::bigint as unit from catalog.product p where p.id = any (sqlc.arg(products)::bigint[]) and p.created_at > sqlc.arg(at)::timestamptz
union all select 0, u.id from catalog.product_unit u where u.id = any (sqlc.arg(units)::bigint[]) and u.created_at > sqlc.arg(at)::timestamptz;

-- name: ListForDevice :many
-- Every product of the group but those that were merged into another, for a device that sells without the server. is_sold: this shop sells it and has not suspended
-- it, whatever else is in the way. till_id: only when this device added it. in_it: the names by which catalog.find_products finds it too.
select p.id, p.trade_name, p.name_th, p.generic_name, p.strength_text, p.dosage_form, p.bottle_ml, p.kind, p.legal_class, p.needs_pharmacist, p.named_like_drug, p.has_ingredient,
  catalog.cannot_sell(p.kind, p.legal_class, p.needs_pharmacist, p.named_like_drug, s.suspended)::text[] as cannot_sell, coalesce(not s.suspended, false)::boolean as is_sold, p.picture_file_id, p.picture_to_check, coalesce(s.is_quick, false)::boolean as is_quick,
  array(select i.substance_name from catalog.product_ingredient i where i.product_id = p.id order by i.position)::text[] as in_it, t.till_id
from catalog.product p left join catalog.till_product t on t.product_id = p.id and t.from_shop = sqlc.arg(shop)::bigint and t.from_device = sqlc.arg(device)::bigint
  left join catalog.shop_product s on s.product_id = p.id and s.shop_id = sqlc.arg(shop)::bigint where not exists (select from catalog.product_merge m where m.product_id = p.id and m.undone_at is null) order by p.id;

-- name: ListMergedForDevice :many
-- Those that were. till_id: as in ListForDevice.
select m.product_id, m.into_id, m.into_unit_id, m.factor, u.id as base_unit, t.till_id
from catalog.product_merge m join catalog.product_unit u on u.product_id = m.product_id and u.is_base
  left join catalog.till_product t on t.product_id = m.product_id and t.from_shop = sqlc.arg(shop)::bigint and t.from_device = sqlc.arg(device)::bigint
where m.undone_at is null order by m.id;

-- name: ListUnitsForDevice :many
-- Of every product of the group, also those that are retired.
select u.id, u.product_id, u.name, u.factor, u.retired_at from catalog.product_unit u order by u.product_id, u.is_base desc, u.factor, u.id;

-- name: ListBarcodesForDevice :many
-- is_confirmed: it can be sold with, as can_scan of ListBarcodes.
select b.product_unit_id, b.barcode, (b.confirmed_at is not null or catalog.scanned_by_till(b.id, sqlc.arg(shop)::bigint))::boolean as is_confirmed
from catalog.product_barcode b
where b.removed_at is null order by b.product_unit_id, b.id;

-- name: ListContents :many
-- What is in these products, as ListDrugsForDevice says it, and what gate 26 counts them with.
select p.id, p.dosage_form, p.bottle_ml, coalesce((select u.name from catalog.product_unit u where u.product_id = p.id and u.is_base), '')::text as base_unit,
  coalesce(p.has_ingredient = false or p.has_ingredient and p.ingredients_complete and exists (select from catalog.product_ingredient i where i.product_id = p.id)
    and not exists (select from catalog.product_ingredient i where i.product_id = p.id and i.ingredient_id is null), false)::boolean as is_all_known,
  array(select i.ingredient_id from catalog.product_ingredient i where i.product_id = p.id and i.ingredient_id is not null order by i.position)::bigint[] as ingredient_ids
from catalog.product p where p.id = any (sqlc.arg(products)::bigint[]);

-- name: ListDrugsForDevice :many
-- Of what this shop sells and has not suspended. One that was merged has what is in its main one, also when the shop does not sell that: a device asks for this and for what it sells one after the other. all_matched: there is no substance that is not in the register.
select s.product_id as id, p.has_ingredient, p.ingredients_complete, p.is_kit, p.dosage_form, p.route, (p.checked_at is not null)::boolean as is_checked,
  array(select i.ingredient_id from catalog.product_ingredient i where i.product_id = p.id and i.ingredient_id is not null order by i.position)::bigint[] as ingredient_ids,
  exists (select from catalog.product_ingredient i where i.product_id = p.id) as has_any,
  not exists (select from catalog.product_ingredient i where i.product_id = p.id and i.ingredient_id is null) as all_matched
from catalog.shop_product s left join catalog.product_merge m on m.product_id = s.product_id and m.undone_at is null join catalog.product p on p.id = coalesce(m.into_id, s.product_id)
where s.shop_id = sqlc.arg(shop)::bigint and not s.suspended order by s.product_id;

-- name: LockTillProduct :exec
-- One request at a time for each product of a till, until the transaction ends, so that two that are the same see each other.
select pg_advisory_xact_lock(hashtextextended('catalog.till_product ' || sqlc.arg(shop)::bigint || ' ' || sqlc.arg(device)::bigint || ' ' || sqlc.arg(till_id)::uuid, 0));

-- name: FindTillProduct :one
-- The base unit is the one that came with it: another name does not make it another one. since: when the price of the till began, which stays when the shop sets another one. was_checked: also when it was merged into one that is, or when somebody who may classify drugs merged what the till called a drug into what is none. That ends with the merge.
select t.product_id, u.id as unit_id, t.name, t.unit_name, t.price_satang, t.class_said, (t.barcode_drug is not null and p.needs_pharmacist)::boolean as waits_for_barcode, p.named_like_drug, p.kind, p.legal_class, (coalesce(p.checked_at, t.confirmed_at, main.checked_at) is not null or coalesce(t.class_said is not null and m.needs_classifier and main.kind <> 'drug' and not main.named_like_drug and not main.needs_pharmacist, false))::boolean as was_checked, main.id as main_id, main.trade_name as main_name, into_unit.name as main_unit, m.factor as main_factor, main.kind as main_kind, main.legal_class as main_class,
  (select min(r.starts_at) from catalog.product_price r where r.product_unit_id = u.id and r.shop_id = t.from_shop and r.created_by is null)::timestamptz as since from catalog.till_product t join catalog.product p on p.id = t.product_id join catalog.product_unit u on u.product_id = p.id and u.is_base
  left join catalog.product_merge m on m.product_id = p.id and m.undone_at is null left join catalog.product main on main.id = m.into_id left join catalog.product_unit into_unit on into_unit.id = m.into_unit_id
where t.from_shop = sqlc.arg(shop)::bigint and t.from_device = sqlc.arg(device)::bigint and t.till_id = sqlc.arg(till_id);

-- name: AddTillProduct :exec
insert into catalog.till_product (from_device, made_for, barcode_drug, product_id, till_id, name, unit_name, price_satang, barcode_id, said_by, said_at, class_said, class_by, class_at, confirmed_at)
values (sqlc.arg(device), sqlc.narg(made_for), sqlc.narg(barcode_drug), sqlc.arg(product), sqlc.arg(till_id), sqlc.arg(name), sqlc.arg(unit_name), sqlc.arg(price_satang), sqlc.narg(barcode_id), sqlc.narg(said_by), sqlc.narg(said_at), sqlc.narg(class_said), sqlc.narg(class_by), sqlc.narg(class_at), case when sqlc.arg(checked)::boolean then sqlc.narg(class_at)::timestamptz end);

-- name: LookAtTillProduct :exec
update catalog.till_product t set looked_at = now(), looked_by = sqlc.arg(by)::bigint where t.product_id = sqlc.arg(product) and t.looked_at is null;

-- name: CountFromTill :one
-- As ListProducts with from_till: nobody has saved it, or its barcode waits for somebody to confirm it. Also what is suspended, as that is missing all the same.
select count(*) from catalog.till_product t join catalog.shop_product s on s.product_id = t.product_id and s.shop_id = sqlc.arg(shop)::bigint left join catalog.product_barcode b on b.id = t.barcode_id
where (t.looked_at is null or b.confirmed_at is null and b.removed_at is null and b.id is not null) and not exists (select from catalog.product_merge m where m.product_id = t.product_id and m.undone_at is null);

-- name: ListFromTill :many
-- Those of CountFromTill, what waits longest first. is_here: a till of this shop added it.
select p.id, p.trade_name, p.name_th, p.generic_name, coalesce(p.kind = 'drug', false)::boolean as is_drug, u.id as unit_id, u.name as unit, t.from_device, t.said_by, t.said_at, (t.from_shop = s.shop_id)::boolean as is_here
from catalog.till_product t join catalog.shop_product s on s.product_id = t.product_id and s.shop_id = sqlc.arg(shop)::bigint join catalog.product p on p.id = t.product_id join catalog.product_unit u on u.product_id = p.id and u.is_base left join catalog.product_barcode b on b.id = t.barcode_id
where (t.looked_at is null or b.confirmed_at is null and b.removed_at is null and b.id is not null) and not exists (select from catalog.product_merge m where m.product_id = t.product_id and m.undone_at is null) order by t.created_at, t.id limit sqlc.arg(most)::integer;

-- name: ListNamesOfDrugs :many
-- The names of the drugs that this shop has. The first of names is generic_name.
select p.id, p.trade_name, p.generic_name, p.strength_text, array[coalesce(p.generic_name, ''), p.trade_name, coalesce(p.name_th, '')]::text[] as names from catalog.product p join catalog.shop_product s on s.product_id = p.id and s.shop_id = sqlc.arg(shop)::bigint where p.kind = 'drug' and not exists (select from catalog.product_merge m where m.product_id = p.id and m.undone_at is null) order by p.id;

-- name: ReadTillProduct :one
-- waits: its barcode does. may_confirm: and it is on the unit that it came with, in this shop. is_theirs: this person confirmed it. price_at: the price of then is what somebody confirmed, or confirms now.
select p.version, t.looked_at, t.looked_by, coalesce(t.looked_at, clock_timestamp())::timestamptz as price_at, t.barcode_id, b.barcode, (b.id is not null and b.confirmed_at is null and b.removed_at is null)::boolean as waits,
  coalesce(b.confirmed_at is null and b.removed_at is null and catalog.scanned_by_till(b.id, sqlc.arg(shop)::bigint), false)::boolean as may_confirm,
  coalesce(b.removed_at is null and b.confirmed_by = sqlc.arg(staff)::bigint, false)::boolean as is_theirs
from catalog.till_product t join catalog.product p on p.id = t.product_id left join catalog.product_barcode b on b.id = t.barcode_id where t.product_id = sqlc.arg(product);

-- name: ListTillAdds :many
-- What the tills of this shop sent with this product, and after it with others that they called the same. One more than a page shows.
select t.product_id, t.from_device, t.said_at, t.said_by, t.name, t.unit_name, t.price_satang, b.barcode, t.class_said, t.class_by, t.class_at
from catalog.till_product its join catalog.till_product t on t.product_id = its.product_id or lower(t.name) = lower(its.name) left join catalog.product_barcode b on b.id = t.barcode_id
where its.product_id = sqlc.arg(product) and t.from_shop = sqlc.arg(shop)::bigint order by t.product_id <> its.product_id, t.id limit 21;
