-- +goose Up
-- How much is in one bottle, for gate 26 (docs/design/02-flows-rules.md). Null: not known, as of every product from before. Nobody guesses it from a name.
alter table catalog.product add column bottle_ml integer constraint product_bottle_ml_known check (bottle_ml between 1 and 5000);

drop trigger trace on catalog.product;
create trigger trace after insert or update or delete on catalog.product for each row
  execute function platform.trace('item_id', 'item_revision_id', 'seen_release_id', 'kind', 'kind_by', 'kind_at', 'was_drug', 'named_like_drug', 'needs_pharmacist', 'legal_class', 'class_by_registration', 'class_by_label', 'checked_by', 'checked_at',
    'trade_name', 'name_th', 'generic_name', 'strength_text', 'dosage_form', 'bottle_ml', 'route', 'is_kit', 'has_ingredient', 'ingredients_complete', 'manufacturer', 'registration_no', 'picture_file_id', 'picture_to_check');

-- +goose Down
drop trigger trace on catalog.product;
create trigger trace after insert or update or delete on catalog.product for each row
  execute function platform.trace('item_id', 'item_revision_id', 'seen_release_id', 'kind', 'kind_by', 'kind_at', 'was_drug', 'named_like_drug', 'needs_pharmacist', 'legal_class', 'class_by_registration', 'class_by_label', 'checked_by', 'checked_at',
    'trade_name', 'name_th', 'generic_name', 'strength_text', 'dosage_form', 'route', 'is_kit', 'has_ingredient', 'ingredients_complete', 'manufacturer', 'registration_no', 'picture_file_id', 'picture_to_check');
alter table catalog.product drop column bottle_ml;
