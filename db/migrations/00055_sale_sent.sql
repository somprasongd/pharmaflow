-- +goose Up
-- What each device sent (BIL-01, docs/design/06 section 2), so that a gap in its numbers shows, and all of what the program
-- could not read or record, or read only in part. That is as it came, for people to look at. Nothing here ever changes.
create table sale.sale_sent (
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  device_id  bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint,
  device_seq bigint check (device_seq between 1 and 9007199254740991), -- counts what the device made, from 1. Null: it did not say one
  event_id   uuid, -- null: it did not say one
  why        text, -- null: all of it is in sale.sale or sale.sale_other. The constants in internal/modules/sale say what each means
  body       bytea, -- not json: it may be none
  created_at timestamptz not null default now(),
  primary key (shop_id, id),
  foreign key (shop_id, device_id) references org.device,
  constraint sale_sent_kept check ((why is null) = (body is null))
);
create unique index sale_sent_once on sale.sale_sent (shop_id, device_id, event_id) where body is null;
create unique index sale_sent_kept_once on sale.sale_sent (shop_id, device_id, event_id, device_seq, why, sha256(body)) nulls not distinct where body is not null;
create index on sale.sale_sent (shop_id, device_id, device_seq);
create index on sale.sale_sent (shop_id, event_id) where why = 'unknown_fields';
create index on sale.sale_other (shop_id, device_id);
create trigger keep before update or delete on sale.sale_sent for each row execute function sale.keep();
alter table sale.sale_sent enable row level security;
create policy see on sale.sale_sent for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_sent for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (device_seq, event_id, why, body) on sale.sale_sent to pharmaflow_app;

-- +goose Down
drop table sale.sale_sent;
drop index sale.sale_other_shop_id_device_id_idx;
