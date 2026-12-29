-- +goose Up
-- unanswered: only of a count, the returns, by event_id, whose cash was still in the drawer as nobody knew yet whether the server has them (PAY-03/S150).
alter table sale.shift_event add column unanswered uuid[] check (unanswered is null or kind = 'count');
grant insert (unanswered) on sale.shift_event to pharmaflow_app;

-- That the device used a number of its series for nothing (PAY-03/S145): it kept it for a return that the server then refused. It is no money, and of the shift that was open, or of none.
alter table sale.shift_event
  drop constraint shift_event_kind_check,
  add constraint shift_event_kind_check check (kind in ('open', 'count', 'cash_in', 'cash_out', 'close', 'unused')),
  drop constraint shift_event_whole,
  add constraint shift_event_whole check (num_nonnulls(event_id, shift_id, device_seq, kind) = case when why = 'unreadable' then 0 when kind = 'unused' and shift_id is null then 3 else 4 end),
  drop constraint shift_event_amount,
  add constraint shift_event_amount check (kind is null or case kind when 'open' then true when 'cash_in' then coalesce(amount, 0) > 0 when 'cash_out' then coalesce(amount, 0) > 0 when 'unused' then amount is null else amount is not null end);

-- +goose Down
-- The version before cannot read one, so it is kept as that version would have kept it.
alter table sale.shift_event disable trigger keep;
update sale.shift_event set why = 'unreadable', event_id = null, shift_id = null, series = null, device_seq = null, kind = null, happened_at = null, staff_id = null, checks = '{}' where kind = 'unused';
alter table sale.shift_event enable trigger keep;
alter table sale.shift_event
  drop column unanswered,
  drop constraint shift_event_kind_check,
  add constraint shift_event_kind_check check (kind in ('open', 'count', 'cash_in', 'cash_out', 'close')),
  drop constraint shift_event_whole,
  add constraint shift_event_whole check (num_nonnulls(event_id, shift_id, device_seq, kind) = case when why = 'unreadable' then 0 else 4 end),
  drop constraint shift_event_amount,
  add constraint shift_event_amount check (kind is null or case kind when 'open' then true when 'cash_in' then coalesce(amount, 0) > 0 when 'cash_out' then coalesce(amount, 0) > 0 else amount is not null end);
