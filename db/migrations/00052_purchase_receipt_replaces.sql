-- +goose Up
-- Correcting a confirmed receipt voids it and begins a draft in its place (BUY-05, docs/design/05 rule 5). The new one says
-- which it came for, from the start and for good. One that was discarded came for nothing, so another may.
-- The other two are for that draft, and null for receipts of before: nobody knows. is_rate_filled: nobody typed vat_rate, and
-- confirming filled in the one of the shop. is_of_others: somebody else than created_by saved this one, or the one that it
-- replaces, so its amounts are not only of who began it.
alter table purchase.goods_receipt add column replaces_id bigint, add column is_rate_filled boolean, add column is_of_others boolean,
  add foreign key (shop_id, replaces_id) references purchase.goods_receipt;
create unique index goods_receipt_replaced_once on purchase.goods_receipt (shop_id, replaces_id) where status <> 'discarded';
grant insert (replaces_id, is_of_others), update (is_rate_filled, is_of_others) on purchase.goods_receipt to pharmaflow_app;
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
alter table purchase.goods_receipt drop column replaces_id, drop column is_rate_filled, drop column is_of_others;
