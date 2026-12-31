-- +goose Up
-- The day on which goods came into the shop, as their receipt says. It may be typed days later, so created_at does not tell. Goods that came in after a sale were not what was sold (BUY-04/S20).
alter table stock.lot add column received_on date -- null: not known, as for every lot from before. Then it is the Thai day of created_at
  constraint lot_received_in_christian_year check (received_on >= '2000-01-01' and received_on < '2400-01-01');

-- Goods that came back without a lot and may not be sold are in no quarantine, and the receipt that brings them in counts them as for sale. So it says how many to move (BUY-04/S31).
alter table stock.backorder_drop add column apart integer check (apart between 0 and qty); -- of qty: nobody has checked it, or it may not be sold. Null: not known, as for every row from before

-- What came first has to be told apart later, and who comes second waits for a lock. now() is when a transaction began, which may be before that wait.
alter table stock.lot alter column created_at set default clock_timestamp();
alter table stock.backorder alter column created_at set default clock_timestamp();
alter table stock.backorder_drop alter column created_at set default clock_timestamp();

-- What waits for a lot of a product is read whenever some of it comes in.
create index backorder_of_product on stock.backorder (shop_id, product_id);
-- And what a receipt filled, whenever somebody opens it.
create index movement_that_filled on stock.stock_movement (shop_id, filled_by) where filled_by is not null;

-- +goose Down
drop index stock.backorder_of_product, stock.movement_that_filled;
alter table stock.backorder_drop alter column created_at set default now(), drop column apart;
alter table stock.backorder alter column created_at set default now();
alter table stock.lot alter column created_at set default now(), drop column received_on;
