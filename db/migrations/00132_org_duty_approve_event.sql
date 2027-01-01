-- +goose Up
-- A pharmacist approved a bill and went on duty with one PIN (SYS-04/S72): one event for both, so that one PIN that is wrong counts once, and neither is there without the other.
alter table org.device_event
  drop constraint device_event_kind_check,
  add constraint device_event_kind_check check (kind in ('unlock', 'lock', 'approve', 'opened', 'duty', 'off_duty', 'duty_approve')),
  drop constraint device_event_approved,
  add constraint device_event_approved check ((kind in ('approve', 'duty_approve')) = (approved_hash is not null)),
  drop constraint device_event_duty,
  add constraint device_event_duty check (kind in ('duty', 'duty_approve') or duty_why is null);
drop index org.device_event_duty_at;
create index device_event_duty_at on org.device_event (shop_id, happened_at) where kind in ('duty', 'off_duty', 'duty_approve');

-- +goose Down
-- The version before cannot read one, so it goes to where that version would have kept it.
insert into org.device_event_other (shop_id, device_id, why, content, staff_id, body)
  select shop_id, device_id, 'unreadable', content, staff_id, convert_to(json_build_object('eventId', event_id, 'series', series, 'seq', device_seq, 'kind', kind, 'at', happened_at, 'staffId', staff_id)::text, 'UTF8')
  from org.device_event where kind = 'duty_approve' on conflict do nothing;
alter table org.device_event disable trigger keep;
delete from org.device_event where kind = 'duty_approve';
alter table org.device_event enable trigger keep;
drop index org.device_event_duty_at;
create index device_event_duty_at on org.device_event (shop_id, happened_at) where kind in ('duty', 'off_duty');
alter table org.device_event
  drop constraint device_event_kind_check,
  add constraint device_event_kind_check check (kind in ('unlock', 'lock', 'approve', 'opened', 'duty', 'off_duty')),
  drop constraint device_event_approved,
  add constraint device_event_approved check ((kind = 'approve') = (approved_hash is not null)),
  drop constraint device_event_duty,
  add constraint device_event_duty check (kind = 'duty' or duty_why is null);
