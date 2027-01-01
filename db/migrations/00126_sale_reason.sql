-- +goose Up
-- Why a pharmacist went past gate 6 or 7 (BIL-01 from S264 on, docs/design/04-legal.md section 5). It is health data, so it is not in the bill, and only who may see all health data reads it.
create table sale.sale_reason (
  shop_id       bigint not null default org.shop() references org.shop,
  id            bigint generated always as identity,
  bill_event_id uuid not null, -- of sale.sale, or for now only of sale.sale_sent, when nobody could read the bill. So no foreign key
  device_id     bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint, -- that sent it
  pin_event_id  uuid, -- of the approval in the bill. Null: it could not be read
  gates         integer[] not null check (gates <@ '{6,7}'),
  staff_id      bigint, -- who approved, as the bill says. No foreign key: there may be nobody with that number. Null: not known
  code          text, -- one of those that are ready
  words         text check (char_length(words) between 1 and 200), -- typed. With neither: something came, and nobody can read it
  is_late       boolean not null, -- it came when the bill was here already, so it is of something else with the same event
  created_at    timestamptz not null default now(),
  primary key (shop_id, id),
  foreign key (shop_id, device_id) references org.device,
  constraint sale_reason_once unique nulls not distinct (shop_id, bill_event_id, pin_event_id),
  constraint sale_reason_one check (num_nonnulls(code, words) <= 1)
);
create trigger keep before update or delete on sale.sale_reason for each row execute function sale.keep();
alter table sale.sale_reason enable row level security;
create policy see on sale.sale_reason for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_reason for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (bill_event_id, pin_event_id, gates, staff_id, code, words, is_late) on sale.sale_reason to pharmaflow_app;

-- +goose Down
drop table sale.sale_reason;
