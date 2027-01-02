-- +goose Up
-- The prescription that came next to a bill (POS-07 from S51 on, docs/design/04-legal.md section 6). It tells of a person and their drugs, so it is not in the bill, which nobody can remove.
create table sale.sale_prescription (
  shop_id       bigint not null default org.shop() references org.shop,
  id            bigint generated always as identity,
  bill_event_id uuid not null, -- of sale.sale, or for now only of sale.sale_sent, when nobody could read the bill. So no foreign key
  device_id     bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint, -- that sent it
  staff_id      bigint, -- who sold, as the bill says. No foreign key: there may be nobody with that number. Null: not known
  is_readable   boolean not null, -- false: one came, and nothing of it could be kept
  content_hash  bytea not null, -- of all below, to tell the same one from another. It is made from names, so it never leaves this table
  lines         integer[] check (cardinality(lines) between 1 and 1000 and 0 < all (lines)), -- of the bill, from 1, that it is for
  -- Null: not known.
  patient_name  text check (char_length(patient_name) <= 200), patient_years integer check (patient_years between 0 and 150), patient_months integer check (patient_months between 0 and 11),
  patient_address       text check (char_length(patient_address) <= 500),
  prescriber_name       text check (char_length(prescriber_name) <= 200),
  prescriber_profession text check (prescriber_profession in ('physician', 'dentist', 'veterinarian')), -- the last: of the first class
  prescriber_place      text check (char_length(prescriber_place) <= 500), -- the address, or where they work
  prescription_no       text check (char_length(prescription_no) <= 100),
  is_late       boolean not null, -- it came when the bill was here already
  created_at    timestamptz not null default now(),
  primary key (shop_id, id),
  foreign key (shop_id, device_id) references org.device,
  constraint sale_prescription_once unique (shop_id, bill_event_id, content_hash),
  constraint sale_prescription_read check (is_readable = (lines is not null) and (is_readable or num_nonnulls(patient_name, patient_years, patient_months, patient_address, prescriber_name, prescriber_profession, prescriber_place, prescription_no) = 0))
);
create trigger keep before update or delete on sale.sale_prescription for each row execute function sale.keep();
alter table sale.sale_prescription enable row level security;
create policy see on sale.sale_prescription for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_prescription for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (bill_event_id, staff_id, is_readable, content_hash, lines, patient_name, patient_years, patient_months, patient_address, prescriber_name, prescriber_profession, prescriber_place, prescription_no, is_late) on sale.sale_prescription to pharmaflow_app;

-- +goose Down
drop table sale.sale_prescription;
