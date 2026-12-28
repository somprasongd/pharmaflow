-- +goose Up
-- The name or the strength of a product changed after somebody put the picture there, and nobody has looked since (PRD-01/S54).
alter table catalog.product add column picture_to_check boolean not null default false,
  add constraint product_picture_there check (not picture_to_check or picture_file_id is not null);

drop trigger trace on catalog.product;
create trigger trace after insert or update or delete on catalog.product for each row
  execute function platform.trace('item_id', 'item_revision_id', 'seen_release_id', 'kind', 'kind_by', 'kind_at', 'was_drug', 'named_like_drug', 'needs_pharmacist', 'legal_class', 'class_by_registration', 'class_by_label', 'checked_by', 'checked_at',
    'trade_name', 'name_th', 'generic_name', 'strength_text', 'dosage_form', 'route', 'is_kit', 'has_ingredient', 'ingredients_complete', 'manufacturer', 'registration_no', 'picture_file_id', 'picture_to_check');

-- +goose Down
drop trigger trace on catalog.product;
create trigger trace after insert or update or delete on catalog.product for each row
  execute function platform.trace('item_id', 'item_revision_id', 'seen_release_id', 'kind', 'kind_by', 'kind_at', 'was_drug', 'named_like_drug', 'needs_pharmacist', 'legal_class', 'class_by_registration', 'class_by_label', 'checked_by', 'checked_at',
    'trade_name', 'name_th', 'generic_name', 'strength_text', 'dosage_form', 'route', 'is_kit', 'has_ingredient', 'ingredients_complete', 'manufacturer', 'registration_no', 'picture_file_id');
alter table catalog.product drop column picture_to_check;
