-- +goose Up
-- A bill can be paid in several ways, and what is owed can be rounded (BIL-01/S72). What came before was all in cash. The content of a
-- bill has all that the device sent, and a column is null for what cannot be right.
alter table sale.sale add column rounding bigint; -- satang that were paid more than total, as the device said: below 0 when less was paid. Null: it did not say
alter table sale.sale_payment
  add column method text default 'cash' check (method in ('cash', 'promptpay', 'transfer', 'card', 'other')),
  add column channel text check (char_length(channel) <= 100), -- what the shop calls it
  add column reference text check (char_length(reference) <= 100), -- it may tell of a customer, so it is in no list and no log
  add column confirmed_by bigint; -- who saw that the money came in, as the device said. No foreign key, as with seller_id
alter table sale.sale_payment alter column method drop default; -- the rows that were there keep it
grant insert (rounding) on sale.sale to pharmaflow_app;
grant insert (method, channel, reference, confirmed_by) on sale.sale_payment to pharmaflow_app;

-- +goose Down
alter table sale.sale_payment drop column method, drop column channel, drop column reference, drop column confirmed_by;
alter table sale.sale drop column rounding;
