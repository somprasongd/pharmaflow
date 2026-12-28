-- +goose Up
-- What a device did with its screen while it had no server (OFF-01/S191, docs/design/06 section 2): somebody unlocked it, or it was locked.
-- It opens nothing here: org.staff_unlock has who works on a device now.
create table org.device_event (
  shop_id     bigint not null default org.shop() references org.shop,
  id          bigint generated always as identity,
  device_id   bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint,
  event_id    uuid not null,
  series      text check (char_length(series) <= 20), -- device_seq counts within it, as in sale.sale_sent. Null: the device had none yet
  device_seq  bigint not null check (device_seq between 1 and 9007199254740991),
  kind        text not null check (kind in ('unlock', 'lock')),
  happened_at timestamptz not null, -- by the clock of the device, which may be wrong
  staff_id    bigint, -- as the device said. No foreign key: there may be nobody with that number
  content     bytea not null check (octet_length(content) = 32), -- SHA-256 of all that came
  result      text check (result in ('right', 'wrong', 'old', 'unknown', 'waiting')), -- old: the PIN of before. unknown: nobody can tell
  in_pause    boolean not null default false, -- it came while the PIN of this person was paused. The device never hears the result
  pin_key_id  uuid, -- both only while it waits
  sealed_pin  bytea,
  checked_at  timestamptz,
  created_at  timestamptz not null default now(),
  primary key (shop_id, id),
  foreign key (shop_id, device_id) references org.device,
  constraint device_event_once unique (shop_id, device_id, event_id),
  constraint device_event_unlock check (num_nonnulls(staff_id, result) = case kind when 'unlock' then 2 else 0 end),
  constraint device_event_seal check (num_nonnulls(pin_key_id, sealed_pin) = case when result = 'waiting' then 2 else 0 end and (in_pause or result is distinct from 'waiting'))
);
create unique index device_event_order on org.device_event (shop_id, device_id, coalesce(series, ''), device_seq);
create index device_event_waiting on org.device_event (id) where result = 'waiting';

-- What came and is not in org.device_event, for people to look at, without a PIN that was sealed.
create table org.device_event_other (
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  device_id  bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint,
  why        text not null check (why in ('unreadable', 'other_content')), -- other_content: the device used its event_id or device_seq for something else
  content    bytea not null check (octet_length(content) = 32),
  staff_id   bigint, -- as the device said, like in org.device_event
  body       bytea not null, -- the fields that an event has, but not the PIN
  created_at timestamptz not null default now(),
  primary key (shop_id, id),
  foreign key (shop_id, device_id) references org.device,
  constraint device_event_other_once unique (shop_id, device_id, content)
);

-- What was checked, or needs no check, stays as it is, and what waits can only be checked.
-- +goose StatementBegin
create function org.keep_device_event() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.result = 'waiting' and new.result <> 'waiting' then
    return new;
  end if;
  raise exception 'what a device did stays as it is' using errcode = 'restrict_violation', constraint = 'device_event_stays';
end $$;
-- +goose StatementEnd
create trigger keep before update or delete on org.device_event for each row execute function org.keep_device_event();

alter table org.device_event enable row level security;
alter table org.device_event_other enable row level security;
create policy see on org.device_event for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.device_event for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on org.device_event for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on org.device_event_other for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.device_event_other for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (event_id, series, device_seq, kind, happened_at, staff_id, content, result, in_pause, pin_key_id, sealed_pin, checked_at),
  update (result, pin_key_id, sealed_pin, checked_at) on org.device_event to pharmaflow_app;
grant select, insert (why, staff_id, content, body) on org.device_event_other to pharmaflow_app;

-- The PINs that wait, of every shop, for the job that checks them. Only which ones.
create function org.pins_waiting() returns table (shop_id bigint, id bigint, device_id bigint, staff_id bigint)
  language sql stable security definer set search_path = '' as $$
  select e.shop_id, e.id, e.device_id, e.staff_id from org.device_event e where e.result = 'waiting' order by e.id
$$;
grant execute on function org.pins_waiting() to pharmaflow_app;

-- +goose Down
drop function org.pins_waiting();
drop table org.device_event_other, org.device_event;
drop function org.keep_device_event();
