-- +goose Up
-- What somebody said about a new price that waits since its receipt was confirmed: purchase.goods_receipt_price with the
-- outcome proposed (BUY-01, docs/design/02 section 4). One row for each, and it never changes. What was taken is in
-- catalog.product_price from the same transaction, unless the shop asked that already.
create table purchase.goods_receipt_price_decision (
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  price_id   bigint not null,
  is_taken   boolean not null,
  reason     text check (org.is_detail(reason, 200)),
  created_at timestamptz not null default now(),
  created_by bigint not null references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, price_id) references purchase.goods_receipt_price,
  constraint goods_receipt_price_decision_once unique (shop_id, price_id),
  constraint goods_receipt_price_decision_reason check (reason is null or not is_taken)
);
create index on purchase.goods_receipt_price (shop_id, id) where outcome = 'proposed'; -- for the pending work
-- +goose StatementBegin
create function purchase.only_proposals() returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select from purchase.goods_receipt_price p where p.shop_id = new.shop_id and p.id = new.price_id and p.outcome = 'proposed') then
    raise exception 'only a proposed price can be decided' using errcode = 'restrict_violation', constraint = 'goods_receipt_price_decision_proposed';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger only_proposals before insert on purchase.goods_receipt_price_decision for each row execute function purchase.only_proposals();
create trigger trace after insert or update or delete on purchase.goods_receipt_price_decision for each row execute function platform.trace('price_id', 'is_taken');
alter table purchase.goods_receipt_price_decision enable row level security;
create policy see on purchase.goods_receipt_price_decision for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on purchase.goods_receipt_price_decision for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (price_id, is_taken, reason, created_by) on purchase.goods_receipt_price_decision to pharmaflow_app;

-- +goose Down
drop table purchase.goods_receipt_price_decision;
drop function purchase.only_proposals();
drop index purchase.goods_receipt_price_shop_id_id_idx;
