-- +goose Up
-- What was in the quarantine or waited to be destroyed when a receipt was voided, and has no place in the receipt that came instead (BUY-05):
-- no line that may be that lot has room for it. The next receipt in place of that one looks for it again.
create table purchase.goods_receipt_unkept (
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  receipt_id bigint not null, -- the one that came instead
  lot_id     bigint not null, -- where it was, in a receipt before
  status     text not null check (status in ('quarantined', 'to_destroy')),
  qty        integer not null check (qty > 0), -- in the base unit
  primary key (shop_id, id),
  unique (shop_id, receipt_id, lot_id, status),
  foreign key (shop_id, receipt_id) references purchase.goods_receipt,
  foreign key (shop_id, lot_id) references stock.lot
);
create trigger keep_receipt_unkept before insert or update or delete on purchase.goods_receipt_unkept for each row execute function purchase.keep_receipt_lines();
create trigger trace after insert or update or delete on purchase.goods_receipt_unkept for each row execute function platform.trace('receipt_id', 'lot_id', 'status', 'qty');
alter table purchase.goods_receipt_unkept enable row level security;
create policy see on purchase.goods_receipt_unkept for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on purchase.goods_receipt_unkept for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (receipt_id, lot_id, status, qty) on purchase.goods_receipt_unkept to pharmaflow_app;

-- +goose Down
drop table purchase.goods_receipt_unkept;
