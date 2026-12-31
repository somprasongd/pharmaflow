-- +goose Up
-- Whether any shop of the group ever had a lot of a product, also one of a receipt that was voided: a bill may still name it (POS-03). Not a backorder, as
-- stock.has_moved does. It runs as the owner, because a shop does not see the lots of the others, and says not which shop.
create function stock.had_lot(product bigint) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from stock.lot l where l.product_id = $1 and (select s.organization_id from org.scope_of(l.shop_id) s) = org.organization())
$$;
grant execute on function stock.had_lot(bigint) to pharmaflow_app;

-- +goose Down
drop function stock.had_lot(bigint);
