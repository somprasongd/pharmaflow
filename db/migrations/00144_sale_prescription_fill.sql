-- +goose Up
-- What a pharmacist filled in later of a prescription that lacks some of it, or that never came (POS-07 from S150 on, docs/design/04-legal.md section 6). What came with the bill stays as it was.
create table sale.sale_prescription_fill (
  shop_id          bigint not null default org.shop() references org.shop,
  id               bigint generated always as identity,
  sale_id          bigint not null,
  n                integer not null check (n > 0), -- from 1 in each bill. The last one counts, and has all that is filled in, so a mistake stays in the one before it
  -- Null: not known, or what came with the bill has it. The limits are those of sale.sale_prescription.
  patient_name     text check (char_length(patient_name) <= 200), patient_years integer check (patient_years between 0 and 150), patient_months integer check (patient_months between 0 and 11),
  patient_address  text check (char_length(patient_address) <= 500),
  prescriber_name  text check (char_length(prescriber_name) <= 200),
  prescriber_profession text check (prescriber_profession in ('physician', 'dentist', 'veterinarian')),
  prescriber_place text check (char_length(prescriber_place) <= 500),
  prescription_no  text check (char_length(prescription_no) <= 100),
  has_no_number    boolean not null default false check (not has_no_number or prescription_no is null), -- who filled it in saw that the paper has none, which is not the same as not known
  device_id        bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint,
  created_by       bigint not null default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff,
  created_at       timestamptz not null default now(),
  primary key (shop_id, id),
  foreign key (shop_id, sale_id) references sale.sale,
  foreign key (shop_id, device_id) references org.device,
  constraint sale_prescription_fill_once unique (shop_id, sale_id, n) -- of two people at once only one fills it in
);
create trigger keep before update or delete on sale.sale_prescription_fill for each row execute function sale.keep();
alter table sale.sale_prescription_fill enable row level security;
create policy see on sale.sale_prescription_fill for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_prescription_fill for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (sale_id, n, patient_name, patient_years, patient_months, patient_address, prescriber_name, prescriber_profession, prescriber_place, prescription_no, has_no_number) on sale.sale_prescription_fill to pharmaflow_app;

-- +goose Down
drop table sale.sale_prescription_fill;
