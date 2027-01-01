-- +goose Up
-- A till adds a customer also without the server, and sends it later, also when it is locked (CUS-02/S40, S43). Then the server knows nobody who did it: who it was
-- is only what the till says, as with catalog.till_product.
alter table customer.customer alter column created_by drop not null, alter column updated_by drop not null,
  add column said_by bigint references org.staff, -- who added it, as the till says. Nobody checked that. Null: not known, or created_by says it
  add column said_at timestamptz, -- by the clock of the till. Null: not known
  add constraint customer_by_one check (created_by is not null or device_id is not null),
  add constraint customer_said_by_till check (created_by is null or num_nonnulls(said_by, said_at) = 0),
  add constraint customer_updated_by_one check (updated_by is not null or created_by is null and version = 1);
grant insert (said_by, said_at) on customer.customer to pharmaflow_app;

-- +goose Down
-- Refused while there are customers from a till: nobody may make up who added them.
alter table customer.customer alter column created_by set not null, alter column updated_by set not null;
alter table customer.customer drop constraint customer_by_one, drop constraint customer_said_by_till, drop constraint customer_updated_by_one, drop column said_by, drop column said_at;
