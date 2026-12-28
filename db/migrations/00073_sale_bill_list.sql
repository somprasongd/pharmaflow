-- +goose Up
-- What the list of bills is sorted and searched by (BIL-01/S120, S125). Columns, because row security keeps an index on an expression from being used.
alter table sale.sale
  -- When it counts as sold: when it came, if nobody knows when it was sold or the clock of the device was more than 5 minutes ahead.
  add column listed_at timestamptz not null generated always as (case when sold_at - created_at <= interval '5 minutes' then sold_at else created_at end) stored,
  add column no_key text not null generated always as (reverse(upper(bill_no))) stored; -- people type the end of a number
create index sale_listed on sale.sale (shop_id, listed_at, id);
create index sale_no_key on sale.sale (shop_id, no_key text_pattern_ops);

-- +goose Down
alter table sale.sale drop column listed_at, drop column no_key;
