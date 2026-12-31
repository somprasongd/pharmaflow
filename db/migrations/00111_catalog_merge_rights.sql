-- +goose Up
-- Whether only somebody who may classify drugs could merge the two, and so only such a person splits them (POS-03). A row that does not say needs one.
alter table catalog.product_merge add column needs_classifier boolean not null default true;
drop trigger trace on catalog.product_merge;
create trigger trace after insert or update or delete on catalog.product_merge for each row
  execute function platform.trace('product_id', 'into_id', 'into_unit_id', 'factor', 'needs_classifier', 'undone_at', 'undone_by');
grant insert (needs_classifier) on catalog.product_merge to pharmaflow_app;

-- The shops of the group that sell a product but could not sell this unit of another one in place of it: it is not there, it is suspended, or it has no retail
-- price now. 0: one that the person of this transaction may not enter, without which. It runs as the owner, because a shop does not see the rows of the
-- others. By the clock, as catalog.has_price: the transaction may have waited for a lock.
create function catalog.shops_not_ready(product bigint, unit bigint) returns setof bigint language sql stable security definer set search_path = '' as $$
  select distinct case when s.shop_id in (select org.shops_of(nullif(current_setting('pf.staff_id', true), '')::pg_catalog.int8)) then s.shop_id else 0 end
  from catalog.shop_product s join catalog.product p on p.id = s.product_id join catalog.product_unit u on u.id = $2 join catalog.product m on m.id = u.product_id
    left join catalog.shop_product t on t.shop_id = s.shop_id and t.product_id = m.id
  where p.id = $1 and not s.suspended and p.organization_id = org.organization() and m.organization_id = org.organization()
    and (t.suspended is distinct from false or (select x.price_satang from (
        select distinct on (r.starts_at) r.starts_at, r.price_satang, r.is_cancelled from catalog.product_price r
        where r.shop_id = s.shop_id and r.product_unit_id = u.id and r.price_type = 'retail' and r.min_qty = 1 and r.starts_at <= clock_timestamp() order by r.starts_at desc, r.id desc) x
      where not x.is_cancelled order by x.starts_at desc limit 1) is null)
$$;
grant execute on function catalog.shops_not_ready(bigint, bigint) to pharmaflow_app;

-- +goose Down
drop function catalog.shops_not_ready(bigint, bigint);
drop trigger trace on catalog.product_merge;
alter table catalog.product_merge drop column needs_classifier;
create trigger trace after insert or update or delete on catalog.product_merge for each row
  execute function platform.trace('product_id', 'into_id', 'into_unit_id', 'factor', 'undone_at', 'undone_by');
