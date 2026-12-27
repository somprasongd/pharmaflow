-- +goose Up
-- That a confirmed receipt does not hold any more (BUY-05, docs/design/05 rule 5). One row for each, and it never changes:
-- the receipt and its lines stay as they were confirmed. The goods go out of stock again in the same transaction.
create table purchase.goods_receipt_void (
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  receipt_id bigint not null,
  reason     text not null check (org.is_detail(reason, 200)),
  created_at timestamptz not null default now(),
  created_by bigint not null references org.staff, -- only purchase.void_receipt writes it
  primary key (shop_id, id),
  foreign key (shop_id, receipt_id) references purchase.goods_receipt,
  constraint goods_receipt_void_once unique (shop_id, receipt_id)
);
-- +goose StatementBegin
create function purchase.void_receipt() returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select from purchase.goods_receipt g where g.shop_id = new.shop_id and g.id = new.receipt_id and g.status = 'confirmed') then
    raise exception 'only a confirmed receipt can be voided' using errcode = 'restrict_violation', constraint = 'goods_receipt_void_confirmed';
  end if;
  new.created_by := nullif(current_setting('pf.staff_id', true), '')::pg_catalog.int8;
  return new;
end $$;
-- +goose StatementEnd
create trigger void_receipt before insert on purchase.goods_receipt_void for each row execute function purchase.void_receipt();
-- Not the reason: it may name somebody, and the row keeps it.
create trigger trace after insert or update or delete on purchase.goods_receipt_void for each row execute function platform.trace('receipt_id');
alter table purchase.goods_receipt_void enable row level security;
create policy see on purchase.goods_receipt_void for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on purchase.goods_receipt_void for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (receipt_id, reason) on purchase.goods_receipt_void to pharmaflow_app;

-- +goose Down
drop table purchase.goods_receipt_void;
drop function purchase.void_receipt();
