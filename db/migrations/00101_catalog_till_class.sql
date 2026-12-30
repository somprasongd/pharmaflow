-- +goose Up
-- That somebody said at a till that a new product is a drug, and of which legal class (POS-03). As the till sent it first, so a bill that says
-- another class later is seen. Whether that person might say so then is not here: catalog.product says who confirmed it, or that it waits.
alter table catalog.till_product add column class_said text references drugref.legal_class, -- null: nobody said that it is a drug
  add column class_by bigint references org.staff, -- who said it, as the till says. Null: not known
  add column class_at timestamptz, -- by the clock of the till. Null: not known
  add constraint till_product_class check (class_said <> 'unknown' and (class_said is not null or num_nonnulls(class_by, class_at) = 0));

drop trigger trace on catalog.till_product;
create trigger trace after insert or update or delete on catalog.till_product for each row
  execute function platform.trace('product_id', 'from_shop', 'from_device', 'name', 'unit_name', 'price_satang', 'barcode_id', 'said_by', 'said_at', 'class_said', 'class_by', 'class_at', 'looked_at', 'looked_by');
grant insert (class_said, class_by, class_at) on catalog.till_product to pharmaflow_app;

-- +goose Down
drop trigger trace on catalog.till_product;
create trigger trace after insert or update or delete on catalog.till_product for each row
  execute function platform.trace('product_id', 'from_shop', 'from_device', 'name', 'unit_name', 'price_satang', 'barcode_id', 'said_by', 'said_at', 'looked_at', 'looked_by');
alter table catalog.till_product drop constraint till_product_class, drop column class_said, drop column class_by, drop column class_at;
