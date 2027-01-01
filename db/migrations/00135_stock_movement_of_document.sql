-- +goose Up
-- What one bill took from lots is read whenever some of it comes back or it is voided. Without this that goes through all that ever moved in the shop: the index on the same columns has only what filled no backorder.
create index stock_movement_of_document on stock.stock_movement (shop_id, ref);

-- Who says it of a receipt says it of each of its lots, also of those that filled nothing: what customers brought back may be of any of them (BUY-04, from S110 on).
alter table stock.backorder_fill add column is_whole boolean not null default false; -- true: of all that came in with the lot. False: of this lot, or from before this column
grant insert (is_whole) on stock.backorder_fill to pharmaflow_app;

-- The other lots of the product with the same number, which is known, and the same last day, of which all that is left is kept apart or waits to be destroyed (BUY-04/S89). Also one that has nothing left, as its receipt was voided
-- when that was so, until somebody releases what stayed apart in the receipt that came in its place (BUY-04/S114). Then it is not now.
-- +goose StatementBegin
create function stock.same_held(shop bigint, lot bigint) returns table (lot_id bigint, is_now boolean) language sql stable begin atomic
  with same as (
    select e.id from stock.lot l join stock.lot e on e.shop_id = l.shop_id and e.product_id = l.product_id and lower(replace(e.lot_no, ' ', '')) = lower(replace(l.lot_no, ' ', '')) and e.exp_date is not distinct from l.exp_date
    where l.shop_id = $1 and l.id = $2)
  select e.id, b.is_held is not null from same e cross join lateral (select bool_and(b.status <> 'sellable') as is_held from stock.stock_balance b where b.shop_id = $1 and b.lot_id = e.id and b.qty > 0) b
  where e.id <> $2 and coalesce(b.is_held, exists (
    select from (
      select v.created_at from stock.stock_movement v where v.shop_id = $1 and v.lot_id = e.id and v.type = 'void' group by v.created_at
      having bool_or(v.backorder_id is null) and coalesce(sum(v.qty_delta) filter (where v.status = 'sellable'), 0) = 0 and sum(v.qty_delta) < 0) v
    where not exists (
      select from same k join stock.stock_movement r on r.shop_id = $1 and r.lot_id = k.id and r.type = 'quarantine_out' and r.created_at > v.created_at
      where exists (select from stock.stock_movement c where c.shop_id = $1 and c.lot_id = k.id and c.status <> 'sellable' and c.qty_delta > 0 and starts_with(c.ref, 'purchase.goods_receipt_line:')))));
end;
-- +goose StatementEnd
grant execute on function stock.same_held(bigint, bigint) to pharmaflow_app;

-- +goose Down
drop function stock.same_held(bigint, bigint);
alter table stock.backorder_fill drop column is_whole;
drop index stock.stock_movement_of_document;
