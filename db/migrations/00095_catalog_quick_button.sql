-- +goose Up
-- Whether a product is one of the quick buttons of the page to sell on, in one shop (PRD-01/S136). The server keeps them at 24 or fewer.
alter table catalog.shop_product add column is_quick boolean not null default false;
drop trigger trace on catalog.shop_product;
create trigger trace after insert or update or delete on catalog.shop_product for each row
  execute function platform.trace('product_id', 'storage_place', 'reorder_point', 'is_quick', 'suspended');
grant update (is_quick) on catalog.shop_product to pharmaflow_app;

-- +goose Down
drop trigger trace on catalog.shop_product;
create trigger trace after insert or update or delete on catalog.shop_product for each row
  execute function platform.trace('product_id', 'storage_place', 'reorder_point', 'suspended');
alter table catalog.shop_product drop column is_quick;
