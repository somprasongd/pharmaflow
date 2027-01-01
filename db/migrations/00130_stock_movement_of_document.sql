-- +goose Up
-- What one bill took from lots is read whenever some of it comes back or it is voided. Without this that goes through all that ever moved in the shop: the index on the same columns has only what filled no backorder.
create index stock_movement_of_document on stock.stock_movement (shop_id, ref);

-- Who says it of a receipt says it of each of its lots, also of those that filled nothing: what customers brought back may be of any of them (BUY-04, from S110 on).
alter table stock.backorder_fill add column is_whole boolean not null default false; -- true: of all that came in with the lot. False: of this lot, or from before this column
grant insert (is_whole) on stock.backorder_fill to pharmaflow_app;

-- +goose Down
alter table stock.backorder_fill drop column is_whole;
drop index stock.stock_movement_of_document;
