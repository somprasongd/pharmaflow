-- +goose Up
-- The pictures of a prescription (POS-07 from S170 on). pictures: one value for each, in the order of the prescription, as test/cases/prescription-seal.json says. It is made with
-- seal_salt and the picture, and never of the picture alone, which would tell who has that picture whose it is. Null: it has none, or one from before.
alter table sale.sale_prescription add column pictures text[] constraint sale_prescription_pictures
  check (pictures is null or seal_salt is not null and array_position(pictures, null) is null and array_to_string(pictures, ',') ~ '^[0-9a-f]{64}(,[0-9a-f]{64}){0,3}$');
grant insert (pictures) on sale.sale_prescription to pharmaflow_app;

-- Those that came. Each comes after its bill, in a request of its own.
create table sale.sale_prescription_picture (
  shop_id         bigint not null default org.shop() references org.shop,
  id              bigint generated always as identity,
  prescription_id bigint not null,
  n               integer not null check (n between 1 and 4), -- which one of pictures
  file_id         bigint not null,
  device_id       bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint, -- that sent it, the same as of the prescription
  created_at      timestamptz not null default now(),
  primary key (shop_id, id),
  foreign key (shop_id, prescription_id) references sale.sale_prescription,
  foreign key (shop_id, file_id) references platform.file_object (shop_id, id),
  foreign key (shop_id, device_id) references org.device,
  constraint sale_prescription_picture_once unique (shop_id, prescription_id, n), -- of two requests at once only one adds it
  constraint sale_prescription_picture_file unique (shop_id, file_id)
);
create trigger keep before update or delete on sale.sale_prescription_picture for each row execute function sale.keep();
alter table sale.sale_prescription_picture enable row level security;
create policy see on sale.sale_prescription_picture for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_prescription_picture for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (prescription_id, n, file_id) on sale.sale_prescription_picture to pharmaflow_app;

-- +goose Down
drop table sale.sale_prescription_picture;
alter table sale.sale_prescription drop column pictures;
