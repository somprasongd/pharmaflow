-- +goose Up
-- That somebody looked at what nobody can settle any more (PAY-03/S122): a shift that nobody can close, or something that is only kept for people.
-- What was looked at stays as it was in sale.shift_event, and nothing here ever changes.
create table sale.shift_ack (
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  event_id   bigint not null, -- of a shift: its first event that came, which is its number for people. Of what is kept: a row for each
  reason     text not null check (org.is_detail(reason, 200)),
  created_at timestamptz not null default now(),
  created_by bigint not null default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, event_id) references sale.shift_event,
  constraint shift_ack_once unique (shop_id, event_id)
);
create trigger keep before update or delete on sale.shift_ack for each row execute function sale.keep();
alter table sale.shift_ack enable row level security;
create policy see on sale.shift_ack for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.shift_ack for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (event_id, reason) on sale.shift_ack to pharmaflow_app;

-- +goose Down
drop table sale.shift_ack;
