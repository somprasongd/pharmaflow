-- +goose Up
-- Which numbers of bills each store of a browser gives (OFF-01, docs/design/06 section 2), such as RX-2569-12-A2-000001 in series A2.
-- A store that is new to a device gets a series that nobody had, so nobody has to know what an older one did not send.
create table sale.bill_series (
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  device_id  bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint,
  n          integer not null check (n > 0), -- counts those of the device
  name       text not null, -- the code of the device, with n after it from 2 on. A code has only letters, so no two devices share a name
  store      uuid not null, -- the store made it. It has more than one series when the server forgot some, as after it was restored
  epoch      text, -- of the database that chose the name (db.Point). Null: the store had it already, and the server did not know
  created_at timestamptz not null default now(),
  created_by bigint default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, device_id) references org.device,
  constraint bill_series_once unique (shop_id, name)
);
create index on sale.bill_series (shop_id, device_id);
create trigger keep before update or delete on sale.bill_series for each row execute function sale.keep();
alter table sale.bill_series enable row level security;
create policy see on sale.bill_series for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.bill_series for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (n, name, store, epoch) on sale.bill_series to pharmaflow_app;

-- device_seq counts within a series.
alter table sale.sale_sent add column series text check (char_length(series) <= 20); -- as the device said, also one that is not in bill_series. Null: it did not say one
grant insert (series) on sale.sale_sent to pharmaflow_app;
drop index sale.sale_sent_shop_id_device_id_device_seq_idx;
drop index sale.sale_sent_kept_once;
create unique index sale_sent_kept_once on sale.sale_sent (shop_id, device_id, event_id, series, device_seq, why, sha256(body)) nulls not distinct where body is not null;
create index sale_sent_order on sale.sale_sent (shop_id, device_id, coalesce(series, ''), device_seq);

-- +goose Down
drop index sale.sale_sent_order, sale.sale_sent_kept_once;
alter table sale.sale_sent drop column series;
create index on sale.sale_sent (shop_id, device_id, device_seq);
create unique index sale_sent_kept_once on sale.sale_sent (shop_id, device_id, event_id, device_seq, why, sha256(body)) nulls not distinct where body is not null;
drop table sale.bill_series;
