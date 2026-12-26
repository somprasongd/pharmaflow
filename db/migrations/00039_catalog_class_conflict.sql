-- +goose Up
-- What the registration and the draft of the label said when the product was copied, while they differ. Both null: they did
-- not, or a pharmacist has confirmed the product since. The stricter of the two went into legal_class (docs/design/13 section 9).
alter table catalog.product add column class_by_registration text references drugref.legal_class,
  add column class_by_label text references drugref.legal_class,
  add constraint product_classes_differ check (num_nonnulls(class_by_registration, class_by_label) = 0
    or num_nonnulls(class_by_registration, class_by_label) = 2 and class_by_registration <> class_by_label and checked_at is null);

drop trigger trace on catalog.product;
create trigger trace after insert or update or delete on catalog.product for each row
  execute function platform.trace('item_id', 'item_revision_id', 'seen_release_id', 'kind', 'kind_by', 'kind_at', 'was_drug', 'named_like_drug', 'needs_pharmacist', 'legal_class', 'class_by_registration', 'class_by_label', 'checked_by', 'checked_at',
    'trade_name', 'name_th', 'generic_name', 'strength_text', 'dosage_form', 'route', 'is_kit', 'has_ingredient', 'ingredients_complete', 'manufacturer', 'registration_no');

-- +goose Down
drop trigger trace on catalog.product;
create trigger trace after insert or update or delete on catalog.product for each row
  execute function platform.trace('item_id', 'item_revision_id', 'seen_release_id', 'kind', 'kind_by', 'kind_at', 'was_drug', 'named_like_drug', 'needs_pharmacist', 'legal_class', 'checked_by', 'checked_at',
    'trade_name', 'name_th', 'generic_name', 'strength_text', 'dosage_form', 'route', 'is_kit', 'has_ingredient', 'ingredients_complete', 'manufacturer', 'registration_no');
alter table catalog.product drop column class_by_registration, drop column class_by_label;
