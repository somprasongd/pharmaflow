-- +goose Up
-- A group has one product of an item of the central data, also when two devices copy it at the same moment.
create unique index product_item_once on catalog.product (organization_id, item_id);

-- Whether it waits for a pharmacist and cannot be sold is no longer the same as whether one has checked it (ADR 0038).
-- checked_at is null: not checked, which the program only says. needs_pharmacist: it cannot be sold until one confirms it.
-- That holds for a drug that somebody typed or changed in what matters, for one without a legal class, for what was a drug,
-- and for a copy of what the registration lets only some places sell. Only a pharmacist who confirms it takes it away.
alter table catalog.product add column needs_pharmacist boolean not null default true;
-- What is there already keeps the stricter rule that it was saved under. This way no row is updated, so the log gets no entry.
alter table catalog.product alter column needs_pharmacist type boolean using (checked_at is null and (kind is not distinct from 'drug' or was_drug)),
  add constraint product_needs_pharmacist check (not needs_pharmacist or checked_at is null),
  add constraint product_needs_class check (needs_pharmacist or kind is distinct from 'drug' or legal_class is not null),
  add constraint product_was_drug_waits check (needs_pharmacist or not was_drug);

-- Why a shop cannot sell a product, empty when it can. The only place with this rule. suspended is that of
-- catalog.shop_product, and null without a row there.
drop function catalog.cannot_sell(text, text, boolean, boolean, timestamptz, boolean);
create function catalog.cannot_sell(kind text, legal_class text, needs_pharmacist boolean, named_like_drug boolean, suspended boolean) returns text[]
  language sql immutable parallel safe
  return array_remove(array[
    case when kind is null then 'kind_unknown' end,
    case when kind = 'drug' and legal_class is null then 'legal_class_unknown' end,
    case when needs_pharmacist then 'not_confirmed' end,
    case when named_like_drug then 'named_like_drug' end,
    case when suspended is null then 'not_in_shop' when suspended then 'suspended' end], null);
grant execute on function catalog.cannot_sell(text, text, boolean, boolean, boolean) to pharmaflow_app;

drop trigger trace on catalog.product;
create trigger trace after insert or update or delete on catalog.product for each row
  execute function platform.trace('item_id', 'item_revision_id', 'seen_release_id', 'kind', 'kind_by', 'kind_at', 'was_drug', 'named_like_drug', 'needs_pharmacist', 'legal_class', 'checked_by', 'checked_at',
    'trade_name', 'name_th', 'generic_name', 'strength_text', 'dosage_form', 'route', 'is_kit', 'has_ingredient', 'ingredients_complete', 'manufacturer', 'registration_no');

-- +goose Down
drop trigger trace on catalog.product;
create trigger trace after insert or update or delete on catalog.product for each row
  execute function platform.trace('item_id', 'item_revision_id', 'seen_release_id', 'kind', 'kind_by', 'kind_at', 'was_drug', 'named_like_drug', 'legal_class', 'checked_by', 'checked_at',
    'trade_name', 'name_th', 'generic_name', 'strength_text', 'dosage_form', 'route', 'is_kit', 'has_ingredient', 'ingredients_complete', 'manufacturer', 'registration_no');
drop function catalog.cannot_sell(text, text, boolean, boolean, boolean);
create function catalog.cannot_sell(kind text, legal_class text, was_drug boolean, named_like_drug boolean, checked_at timestamptz, suspended boolean) returns text[]
  language sql immutable parallel safe
  return array_remove(array[
    case when kind is null then 'kind_unknown' end,
    case when kind = 'drug' and legal_class is null then 'legal_class_unknown' end,
    case when (kind is not distinct from 'drug' or was_drug) and checked_at is null then 'not_confirmed' end,
    case when named_like_drug then 'named_like_drug' end,
    case when suspended is null then 'not_in_shop' when suspended then 'suspended' end], null);
grant execute on function catalog.cannot_sell(text, text, boolean, boolean, timestamptz, boolean) to pharmaflow_app;
alter table catalog.product drop column needs_pharmacist;
drop index catalog.product_item_once;
