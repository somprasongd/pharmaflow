-- +goose Up
-- The picture of a product, one for the whole group (PRD-01/S48). Null: none. A file is never changed, so its number is also
-- the version of the picture, and saving one leaves the version of the product alone.
alter table catalog.product add column picture_file_id bigint,
  add constraint product_picture_of_group foreign key (organization_id, picture_file_id) references platform.file_object (organization_id, id);
create unique index product_picture_once on catalog.product (organization_id, picture_file_id);

drop trigger trace on catalog.product;
create trigger trace after insert or update or delete on catalog.product for each row
  execute function platform.trace('item_id', 'item_revision_id', 'seen_release_id', 'kind', 'kind_by', 'kind_at', 'was_drug', 'named_like_drug', 'needs_pharmacist', 'legal_class', 'class_by_registration', 'class_by_label', 'checked_by', 'checked_at',
    'trade_name', 'name_th', 'generic_name', 'strength_text', 'dosage_form', 'route', 'is_kit', 'has_ingredient', 'ingredients_complete', 'manufacturer', 'registration_no', 'picture_file_id');

-- +goose Down
drop trigger trace on catalog.product;
create trigger trace after insert or update or delete on catalog.product for each row
  execute function platform.trace('item_id', 'item_revision_id', 'seen_release_id', 'kind', 'kind_by', 'kind_at', 'was_drug', 'named_like_drug', 'needs_pharmacist', 'legal_class', 'class_by_registration', 'class_by_label', 'checked_by', 'checked_at',
    'trade_name', 'name_th', 'generic_name', 'strength_text', 'dosage_form', 'route', 'is_kit', 'has_ingredient', 'ingredients_complete', 'manufacturer', 'registration_no');
alter table catalog.product drop column picture_file_id;
