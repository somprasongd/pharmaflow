-- +goose Up
-- When a product from a till was first confirmed by a pharmacist, who may be the one that said its class there (POS-03). It stays when somebody changes the
-- product and it has to be confirmed again, so the bills that come later do not ask once more who said the class.
alter table catalog.till_product add column confirmed_at timestamptz; -- null: nobody has, or it was before this migration and catalog.product says it

drop trigger trace on catalog.till_product;
create trigger trace after insert or update or delete on catalog.till_product for each row
  execute function platform.trace('product_id', 'from_shop', 'from_device', 'name', 'unit_name', 'price_satang', 'barcode_id', 'said_by', 'said_at', 'class_said', 'class_by', 'class_at', 'confirmed_at', 'looked_at', 'looked_by');
grant insert (confirmed_at), update (confirmed_at) on catalog.till_product to pharmaflow_app;

-- +goose Down
drop trigger trace on catalog.till_product;
create trigger trace after insert or update or delete on catalog.till_product for each row
  execute function platform.trace('product_id', 'from_shop', 'from_device', 'name', 'unit_name', 'price_satang', 'barcode_id', 'said_by', 'said_at', 'class_said', 'class_by', 'class_at', 'looked_at', 'looked_by');
alter table catalog.till_product drop column confirmed_at;
