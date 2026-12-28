-- +goose Up
-- Somebody approved something with their PIN on a device (OFF-01/S269, docs/design/06 section 2). It comes as the unlocks do, but is nothing of the screen.
-- What was approved is not here, only its hash: the bill has it.
alter table org.device_event
  add approved_hash bytea check (octet_length(approved_hash) = 32),
  drop constraint device_event_kind_check,
  add constraint device_event_kind_check check (kind in ('unlock', 'lock', 'approve')),
  drop constraint device_event_unlock,
  add constraint device_event_person check (num_nonnulls(staff_id, result) = case kind when 'lock' then 0 else 2 end),
  add constraint device_event_approved check ((kind = 'approve') = (approved_hash is not null));
grant insert (approved_hash) on org.device_event to pharmaflow_app;

-- +goose Down
-- The version before cannot read an approval, so it goes to where that version would have kept it.
insert into org.device_event_other (shop_id, device_id, why, content, staff_id, body)
  select shop_id, device_id, 'unreadable', content, staff_id, convert_to(json_build_object('eventId', event_id, 'series', series, 'seq', device_seq, 'kind', kind, 'at', happened_at, 'staffId', staff_id)::text, 'UTF8')
  from org.device_event where kind = 'approve' on conflict do nothing;
alter table org.device_event disable trigger keep;
delete from org.device_event where kind = 'approve';
alter table org.device_event enable trigger keep;
alter table org.device_event
  drop column approved_hash,
  drop constraint device_event_kind_check,
  add constraint device_event_kind_check check (kind in ('unlock', 'lock')),
  drop constraint device_event_person,
  add constraint device_event_unlock check (num_nonnulls(staff_id, result) = case kind when 'unlock' then 2 else 0 end);
