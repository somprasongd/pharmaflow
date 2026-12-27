-- +goose Up
-- Correcting a confirmed receipt voids it and begins a draft in its place (BUY-05, docs/design/05 rule 5). The new one says
-- which it came for, from the start and for good. One that was discarded came for nothing, so another may.
alter table purchase.goods_receipt add column replaces_id bigint,
  add foreign key (shop_id, replaces_id) references purchase.goods_receipt;
create unique index goods_receipt_replaced_once on purchase.goods_receipt (shop_id, replaces_id) where status <> 'discarded';
grant insert (replaces_id) on purchase.goods_receipt to pharmaflow_app;
-- +goose StatementBegin
create function purchase.replace_receipt() returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select from purchase.goods_receipt_void v where v.shop_id = new.shop_id and v.receipt_id = new.replaces_id) then
    raise exception 'only a voided receipt can be replaced' using errcode = 'restrict_violation', constraint = 'goods_receipt_replaces_voided';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger replace_receipt before insert on purchase.goods_receipt for each row when (new.replaces_id is not null) execute function purchase.replace_receipt();

-- +goose Down
drop trigger replace_receipt on purchase.goods_receipt;
drop function purchase.replace_receipt();
alter table purchase.goods_receipt drop column replaces_id;
