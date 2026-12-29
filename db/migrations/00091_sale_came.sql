-- +goose Up
-- The list for the owner is of the days when a bill was sold or came (BIL-01/S229). sale_listed has the first, and with only that one all bills of the shop are read.
create index sale_came on sale.sale (shop_id, created_at, id);

-- +goose Down
drop index sale.sale_came;
