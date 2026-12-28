-- +goose Up
-- Whether anything between two numbers of a series did not come yet (BIL-01/S186).
create index sale_sent_numbers on sale.sale_sent (shop_id, device_id, series, device_seq);

-- +goose Down
drop index sale.sale_sent_numbers;
