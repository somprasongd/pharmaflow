-- +goose Up
-- A name and a phone can be corrected (CUS-01/S16). What a customer was called before, and the phone that was there, stay with the file. An entry of the
-- audit log does not hold them, because it stays for ever and the customer may ask to be forgotten (ADR 0018). Only customer.keep_old_customer writes it.
create table customer.customer_change (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null references org.legal_entity,
  customer_id     bigint not null,
  name            text not null,
  phone           text, -- null: it was not known
  created_at      timestamptz not null default now(),
  created_by      bigint references org.staff, -- who changed it. Null: a system job, or somebody with the account of the owner
  foreign key (legal_entity_id, customer_id) references customer.customer (legal_entity_id, id)
);
create index on customer.customer_change (legal_entity_id, customer_id, id);

-- +goose StatementBegin
create function customer.keep_old_customer() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into customer.customer_change
  values (default, old.legal_entity_id, old.id, old.name, old.phone, default, nullif(current_setting('pf.staff_id', true), '')::pg_catalog.int8);
  return null;
end $$;
-- +goose StatementEnd
create trigger keep_old_customer after update on customer.customer for each row
  when ((old.name, old.phone) is distinct from (new.name, new.phone)) execute function customer.keep_old_customer();
create trigger trace after update or delete on customer.customer_change for each row execute function platform.trace();

alter table customer.customer_change enable row level security;
create policy share on customer.customer_change using (legal_entity_id = (select org.legal_entity()));
grant select on customer.customer_change to pharmaflow_app;
grant update (name, phone, version, updated_at, updated_by) on customer.customer to pharmaflow_app;

-- +goose Down
revoke update (name, phone, version, updated_at, updated_by) on customer.customer from pharmaflow_app;
drop trigger keep_old_customer on customer.customer;
drop table customer.customer_change;
drop function customer.keep_old_customer();
