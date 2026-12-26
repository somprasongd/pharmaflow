-- +goose Up
-- A group has one product of an item of the central data, also when two devices copy it at the same moment.
create unique index product_item_once on catalog.product (organization_id, item_id);

-- +goose Down
drop index catalog.product_item_once;
