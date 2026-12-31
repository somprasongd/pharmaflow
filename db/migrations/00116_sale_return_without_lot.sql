-- +goose Up
-- Goods that were sold before they came in can come back too (BIL-03/S2). They never were in a lot, so none moves: what still waits for one falls (stock.backorder_drop).
alter table sale.sale_return_line
  alter lot_id drop not null, -- null: it never had one
  drop constraint sale_return_line_once,
  add constraint sale_return_line_once unique nulls not distinct (shop_id, return_id, line_id, lot_id, condition);

-- +goose Down
-- Refused while there are such lines: nobody may make up a lot.
alter table sale.sale_return_line
  alter lot_id set not null,
  drop constraint sale_return_line_once,
  add constraint sale_return_line_once unique (shop_id, return_id, line_id, lot_id, condition);
