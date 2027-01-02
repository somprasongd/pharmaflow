-- +goose Up
-- What the seal in the bill was made with, to show later that a prescription is the one that the bill was sold with (POS-07 from S60 on). Null: it came without one, or nobody could read it.
alter table sale.sale_prescription add column seal_salt text constraint sale_prescription_salt check (seal_salt is null or is_readable and seal_salt ~ '^[0-9a-f]{64}$');
grant insert (seal_salt) on sale.sale_prescription to pharmaflow_app;

-- +goose Down
alter table sale.sale_prescription drop column seal_salt;
