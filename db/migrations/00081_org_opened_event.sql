-- +goose Up
-- Somebody unlocked a device with the server, as the device numbered it (OFF-01/S307, docs/design/06 section 2), so that it has a place among its bills and locks.
-- There is no PIN in it: it counts when org.staff_unlock has that unlock, and each of those stands for one event only.
alter table org.device_event
  add staff_unlock_id bigint, -- the unlock that it tells of. Null: another kind, or none was found, and then nobody knows who has the screen
  add foreign key (shop_id, staff_unlock_id) references org.staff_unlock,
  drop constraint device_event_kind_check,
  add constraint device_event_kind_check check (kind in ('unlock', 'lock', 'approve', 'opened')),
  add constraint device_event_opened check (case kind when 'opened' then result = case when staff_unlock_id is null then 'unknown' else 'right' end else staff_unlock_id is null end);
create unique index device_event_of_unlock on org.device_event (shop_id, staff_unlock_id) where staff_unlock_id is not null;
drop index org.device_event_screen_at;
create index device_event_screen_at on org.device_event (shop_id, device_id, happened_at) where kind in ('unlock', 'lock', 'opened');
grant insert (staff_unlock_id) on org.device_event to pharmaflow_app;

-- +goose Down
-- The version before cannot read one, so it goes to where that version would have kept it.
insert into org.device_event_other (shop_id, device_id, why, content, staff_id, body)
  select shop_id, device_id, 'unreadable', content, staff_id, convert_to(json_build_object('eventId', event_id, 'series', series, 'seq', device_seq, 'kind', kind, 'at', happened_at, 'staffId', staff_id)::text, 'UTF8')
  from org.device_event where kind = 'opened' on conflict do nothing;
alter table org.device_event disable trigger keep;
delete from org.device_event where kind = 'opened';
alter table org.device_event enable trigger keep;
drop index org.device_event_screen_at;
create index device_event_screen_at on org.device_event (shop_id, device_id, happened_at) where kind in ('unlock', 'lock');
alter table org.device_event
  drop column staff_unlock_id,
  drop constraint device_event_kind_check,
  add constraint device_event_kind_check check (kind in ('unlock', 'lock', 'approve'));
