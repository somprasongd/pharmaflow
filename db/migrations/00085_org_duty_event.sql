-- +goose Up
-- A pharmacist went on or off duty on a device (SYS-04/S50, docs/design/06 section 2). Both come as the unlocks do and have a place among them, but are nothing of the
-- screen. There is no table of who is on duty: that is read from these.
alter table org.device_event
  add duty_why text check (duty_why in ('not_here', 'no_right', 'not_in_charge', 'unknown')), -- why this duty does not count, whatever the PIN was, as of when it came. Null: nothing was wrong, or another kind
  add constraint device_event_duty check (kind = 'duty' or duty_why is null),
  drop constraint device_event_kind_check,
  add constraint device_event_kind_check check (kind in ('unlock', 'lock', 'approve', 'opened', 'duty', 'off_duty')),
  drop constraint device_event_person,
  add constraint device_event_person check ((staff_id is null) = (kind = 'lock') and (result is null) = (kind in ('lock', 'off_duty')));
create index device_event_duty_at on org.device_event (shop_id, happened_at) where kind in ('duty', 'off_duty');
grant insert (duty_why) on org.device_event to pharmaflow_app;

-- +goose Down
-- The version before cannot read them, so they go to where that version would have kept them.
insert into org.device_event_other (shop_id, device_id, why, content, staff_id, body)
  select shop_id, device_id, 'unreadable', content, staff_id, convert_to(json_build_object('eventId', event_id, 'series', series, 'seq', device_seq, 'kind', kind, 'at', happened_at, 'staffId', staff_id)::text, 'UTF8')
  from org.device_event where kind in ('duty', 'off_duty') on conflict do nothing;
alter table org.device_event disable trigger keep;
delete from org.device_event where kind in ('duty', 'off_duty');
alter table org.device_event enable trigger keep;
drop index org.device_event_duty_at;
alter table org.device_event
  drop column duty_why, -- and device_event_duty with it
  drop constraint device_event_kind_check,
  add constraint device_event_kind_check check (kind in ('unlock', 'lock', 'approve', 'opened')),
  drop constraint device_event_person,
  add constraint device_event_person check (num_nonnulls(staff_id, result) = case kind when 'lock' then 0 else 2 end);
