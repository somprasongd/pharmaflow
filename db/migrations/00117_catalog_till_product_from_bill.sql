-- +goose Up
-- A product that a till added and the server did not make, as when another one has its barcode, is made when somebody says from a bill what it is the same as
-- (POS-03). It is of the device that sent the bill, and not of the one that this person uses.
alter table catalog.till_product add column made_for text check (made_for ~ '^[a-z_]+\.[a-z_]+:[1-9][0-9]*$'); -- the line of that bill, as in stock.stock_movement. Null: it came with a bill
alter table catalog.till_product add column barcode_drug bigint references catalog.product; -- what had the barcode that the till sent, when it was made from a bill and that was a drug or could be one. It stays when the barcode moves. Null: no such thing

drop trigger trace on catalog.till_product;
create trigger trace after insert or update or delete on catalog.till_product for each row
  execute function platform.trace('product_id', 'from_shop', 'from_device', 'name', 'unit_name', 'price_satang', 'barcode_id', 'said_by', 'said_at', 'class_said', 'class_by', 'class_at', 'confirmed_at', 'looked_at', 'looked_by', 'made_for', 'barcode_drug');
grant insert (from_device, made_for, barcode_drug) on catalog.till_product to pharmaflow_app;
-- +goose StatementBegin
create function catalog.of_another_device() returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'only of a bill can a product be of another device than the one that sends it' using errcode = 'check_violation', constraint = 'till_product_its_device', schema = 'catalog', table = 'till_product';
end $$;
-- +goose StatementEnd
create trigger its_device before insert on catalog.till_product for each row -- without a shop it is no transaction of the server
  when (new.made_for is null and coalesce(current_setting('pf.shop_id', true), '') <> '' and new.from_device is distinct from nullif(current_setting('pf.device_id', true), '')::bigint) execute function catalog.of_another_device();

-- +goose Down
drop trigger its_device on catalog.till_product;
drop function catalog.of_another_device();
revoke insert (from_device) on catalog.till_product from pharmaflow_app;
drop trigger trace on catalog.till_product;
create trigger trace after insert or update or delete on catalog.till_product for each row
  execute function platform.trace('product_id', 'from_shop', 'from_device', 'name', 'unit_name', 'price_satang', 'barcode_id', 'said_by', 'said_at', 'class_said', 'class_by', 'class_at', 'confirmed_at', 'looked_at', 'looked_by');
alter table catalog.till_product drop column made_for, drop column barcode_drug;
