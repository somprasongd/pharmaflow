-- +goose Up
-- That a device cut a shift at a time of its shop, and went on with the next one (PAY-08, from S21 on). One event of the device, and two rows with its event_id, number and content: the cut
-- of the one shift, and an open with cut_at of the next. So whoever asks for the last opening before a number finds the next shift, as after every other opening.
alter table sale.shift_event
  add column cut_at timestamptz, -- the time that the shop set, as the device knew it. happened_at is when the device did it, which is later when it was off. Null: not of a cut
  add column user_check text check (user_check in ('staff_not_unlocked', 'staff_pin_wrong', 'staff_in_pause', 'staff_unproven', 'waits')), -- cash_in and cash_out: why the unlocks of the device do not say that it was staff_id. waits: not all came that the device numbered before, so whoever reads it looks again. It hangs on a PIN, so not all who see checks see it
  drop constraint shift_event_kind_check,
  add constraint shift_event_kind_check check (kind in ('open', 'count', 'cash_in', 'cash_out', 'close', 'unused', 'cut')),
  drop constraint shift_event_amount,
  add constraint shift_event_amount check (kind is null or case kind when 'open' then true when 'cash_in' then coalesce(amount, 0) > 0 when 'cash_out' then coalesce(amount, 0) > 0 when 'unused' then amount is null when 'cut' then amount is null else amount is not null end),
  add constraint shift_event_cut check (case when kind = 'cut' then cut_at is not null and staff_id is null when cut_at is not null then coalesce(kind, '') = 'open' and why is null and is_by_program is true and num_nonnulls(staff_id, amount) = 0 else true end);
drop index sale.shift_event_once, sale.shift_event_order;
create unique index shift_event_once on sale.shift_event (shop_id, device_id, event_id, (kind = 'open' and cut_at is not null)) where why is null;
create unique index shift_event_order on sale.shift_event (shop_id, device_id, coalesce(series, ''), device_seq, (kind = 'open' and cut_at is not null)) where why is null;
grant insert (cut_at, user_check) on sale.shift_event to pharmaflow_app;

-- +goose Down
-- The version before cannot read a cut, so it is kept as that version would have kept it. The next shift stays open, so that its bills stay in it.
alter table sale.shift_event disable trigger keep;
alter table sale.shift_event drop constraint shift_event_cut;
update sale.shift_event set why = 'unreadable', event_id = null, shift_id = null, series = null, device_seq = null, kind = null, happened_at = null, is_by_program = null, checks = '{}' where kind = 'cut';
alter table sale.shift_event enable trigger keep;
drop index sale.shift_event_once, sale.shift_event_order;
alter table sale.shift_event
  drop column cut_at,
  drop column user_check,
  drop constraint shift_event_kind_check,
  add constraint shift_event_kind_check check (kind in ('open', 'count', 'cash_in', 'cash_out', 'close', 'unused')),
  drop constraint shift_event_amount,
  add constraint shift_event_amount check (kind is null or case kind when 'open' then true when 'cash_in' then coalesce(amount, 0) > 0 when 'cash_out' then coalesce(amount, 0) > 0 when 'unused' then amount is null else amount is not null end);
create unique index shift_event_once on sale.shift_event (shop_id, device_id, event_id) where why is null;
create unique index shift_event_order on sale.shift_event (shop_id, device_id, coalesce(series, ''), device_seq) where why is null;
