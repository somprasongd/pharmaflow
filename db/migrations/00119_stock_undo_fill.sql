-- +goose Up
-- What filled a backorder can be undone by another movement of the same backorder, lot and document, so that it waits again (BUY-04/S25). It never puts back more than was taken: internal/modules/stock/unfill.go.
drop index stock.stock_movement_filled_once;
create unique index stock_movement_filled_once on stock.stock_movement (shop_id, backorder_id, filled_by, type) where backorder_id is not null;
alter table stock.stock_movement
  drop constraint stock_movement_fills,
  add constraint stock_movement_fills check ((backorder_id is null) = (filled_by is null) and (backorder_id is null or type = 'sale' or type = 'void' and qty_delta > 0 and status = 'sellable'));

-- What came back into a lot is read before its receipt is voided.
create index sale_return_line_of_lot on sale.sale_return_line (shop_id, lot_id) where lot_id is not null;

-- +goose Down
-- Refused while something was undone: the version before would count it as filled.
drop index sale.sale_return_line_of_lot;
alter table stock.stock_movement
  drop constraint stock_movement_fills,
  add constraint stock_movement_fills check ((backorder_id is null) = (filled_by is null) and (backorder_id is null or type = 'sale'));
drop index stock.stock_movement_filled_once;
create unique index stock_movement_filled_once on stock.stock_movement (shop_id, backorder_id, filled_by) where backorder_id is not null;
