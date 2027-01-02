-- +goose Up
-- That two files with the same phone or name are of two people after all (CUS-03/S53), so that nobody is asked again. It holds for the two files as they were: by their
-- versions, as no name or phone may be here. A file that changed has another one, and the two are asked about again. Nobody changes or removes an answer.
create table customer.customer_different (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null default org.legal_entity() references org.legal_entity,
  customer_id     bigint not null, -- the lower number of the two, so that there is one way to say it
  version         integer not null,
  other_id        bigint not null,
  other_version   integer not null,
  said_at         timestamptz not null default now(),
  said_by         bigint not null default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff, -- the server cannot say another one
  said_at_shop_id bigint not null default org.shop(),
  device_id       bigint default nullif(current_setting('pf.device_id', true), '')::bigint, -- null: not known
  constraint customer_different_once unique (customer_id, other_id, version, other_version),
  constraint customer_different_lower_first check (customer_id < other_id),
  foreign key (legal_entity_id, customer_id) references customer.customer (legal_entity_id, id),
  foreign key (legal_entity_id, other_id) references customer.customer (legal_entity_id, id),
  foreign key (legal_entity_id, said_at_shop_id) references org.shop (legal_entity_id, id),
  foreign key (said_at_shop_id, device_id) references org.device (shop_id, id)
);
create trigger only_once before update on customer.customer_different for each row execute function customer.only_once();

alter table customer.customer_different enable row level security;
create policy share on customer.customer_different using (legal_entity_id = (select org.legal_entity()));
grant select, insert (customer_id, version, other_id, other_version) on customer.customer_different to pharmaflow_app;

-- +goose Down
drop table customer.customer_different;
