-- +goose Up
-- What happened to the cash of a device (PAY-03, docs/design/06 section 2). The device has the shifts and works without a server, and
-- a bill may come late, so nothing here is a sum: whoever reads makes the shifts out of these rows and the bills. Nothing here ever changes.
create table sale.shift_event (
  shop_id        bigint not null default org.shop() references org.shop,
  id             bigint generated always as identity,
  device_id      bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint,
  content        bytea not null, -- all that came, as it came
  why            text check (why in ('unreadable', 'other_content')), -- it is only here for people to look at, and is in no sum. other_content: the device used its event_id or device_seq for something else. Null: it counts
  event_id       uuid,
  shift_id       uuid, -- of the device, which made it
  series         text check (char_length(series) <= 20), -- device_seq counts within it together with the bills, as in sale.sale_sent. Null: the device had none
  device_seq     bigint check (device_seq between 1 and 9007199254740991),
  kind           text check (kind in ('open', 'count', 'cash_in', 'cash_out', 'close')),
  happened_at    timestamptz, -- by the clock of the device, which may be wrong. Null: it was no time
  staff_id       bigint, -- as the device said. No foreign key: there may be nobody with that number
  is_by_program  boolean, -- open: the program did it with the first bill, so nobody counted
  amount         bigint check (amount between 0 and 9007199254740991), -- satang. open: what was in the drawer, null when nobody knows. count and close: what was counted. Else what went in or out
  removed        bigint check (removed between 0 and 9007199254740991), -- close: taken out of what was counted
  reason         text, -- cash_in and cash_out: what for. close: why the count is another amount
  pieces         jsonb, -- count and close: how many of each note and coin, if it was counted so
  shown_expected bigint, -- close: what the device showed that there should be, and the cash of the shift without the float. Evidence: the server makes its own
  shown_cash     bigint,
  checks         text[] not null default '{}', -- why people have to look at one that counts. The constants in internal/modules/sale say what each means
  created_at     timestamptz not null default now(),
  primary key (shop_id, id),
  foreign key (shop_id, device_id) references org.device,
  constraint shift_event_whole check (num_nonnulls(event_id, shift_id, device_seq, kind) = case when why = 'unreadable' then 0 else 4 end),
  constraint shift_event_amount check (kind is null or case kind when 'open' then true when 'cash_in' then coalesce(amount, 0) > 0 when 'cash_out' then coalesce(amount, 0) > 0 else amount is not null end)
);
create unique index shift_event_once on sale.shift_event (shop_id, device_id, event_id) where why is null;
create unique index shift_event_order on sale.shift_event (shop_id, device_id, coalesce(series, ''), device_seq) where why is null;
create unique index shift_event_kept_once on sale.shift_event (shop_id, device_id, sha256(content)) where why is not null;
create index on sale.shift_event (shop_id, device_id, shift_id);
create trigger keep before update or delete on sale.shift_event for each row execute function sale.keep();
alter table sale.shift_event enable row level security;
create policy see on sale.shift_event for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.shift_event for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (content, why, event_id, shift_id, series, device_seq, kind, happened_at, staff_id, is_by_program, amount, removed, reason, pieces, shown_expected, shown_cash, checks)
  on sale.shift_event to pharmaflow_app;

-- +goose Down
drop table sale.shift_event;
