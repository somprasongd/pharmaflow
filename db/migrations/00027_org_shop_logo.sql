-- +goose Up
-- The logo of a shop (SYS-01/S23). Null: none. A file is never changed, so its number is also the version of the logo.
alter table org.shop add column logo_file_id bigint,
  add constraint shop_logo_of_shop foreign key (id, logo_file_id) references platform.file_object (shop_id, id);

drop trigger trace on org.shop;
create trigger trace after insert or update or delete on org.shop for each row
  execute function platform.trace('name', 'address_short', 'tax_address', 'province', 'phone', 'license_no', 'license_hours', 'tax_branch', 'logo_file_id');
grant update (logo_file_id) on org.shop to pharmaflow_app;

-- +goose Down
revoke update (logo_file_id) on org.shop from pharmaflow_app;
drop trigger trace on org.shop;
create trigger trace after insert or update or delete on org.shop for each row
  execute function platform.trace('name', 'address_short', 'tax_address', 'province', 'phone', 'license_no', 'license_hours', 'tax_branch');
alter table org.shop drop constraint shop_logo_of_shop, drop column logo_file_id;
