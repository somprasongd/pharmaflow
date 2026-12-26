-- +goose Up
-- Whether anything of a product was ever in stock in any shop of the group of this transaction, so that its base unit keeps
-- its name. It runs as the owner, because a shop does not see the lots of the others. So it says itself which group, and
-- not which shop. Nothing makes a lot without a movement.
create function stock.has_moved(product bigint) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from stock.lot l where l.product_id = $1 and (select s.organization_id from org.scope_of(l.shop_id) s) = org.organization())
$$;
grant execute on function stock.has_moved(bigint) to pharmaflow_app;

-- +goose Down
drop function stock.has_moved(bigint);
