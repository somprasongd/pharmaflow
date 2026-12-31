-- +goose Up
-- That somebody counted the drawer once for shifts that were cut before (PAY-08, from S76 on). It is a row of the shift that was open then: a count when that one goes on, and a close when
-- the shop was closed with it. So whoever asks for either finds it, as every other one.
alter table sale.shift_event
  add column settled uuid[], -- the shifts that were cut and are counted with this. Null: of no such count
  add constraint shift_event_settled check (settled is null or coalesce(cardinality(settled), 0) > 0 and kind in ('count', 'close') and kind is not null),
  drop constraint shift_event_check,
  add constraint shift_event_check check (unanswered is null or kind = 'count' or settled is not null);
create index shift_event_settled on sale.shift_event (shop_id, device_id) where settled is not null;
grant insert (settled) on sale.shift_event to pharmaflow_app;

-- +goose Down
-- The version before cannot read one, so it is kept as that version would have kept it.
alter table sale.shift_event disable trigger keep;
update sale.shift_event set why = 'unreadable', event_id = null, shift_id = null, series = null, device_seq = null, kind = null, happened_at = null, staff_id = null, amount = null, removed = null, reason = null, pieces = null, unanswered = null, user_check = null, checks = '{}', settled = null where settled is not null;
alter table sale.shift_event enable trigger keep;
drop index sale.shift_event_settled;
alter table sale.shift_event
  drop constraint shift_event_settled,
  drop constraint shift_event_check,
  add constraint shift_event_check check (unanswered is null or kind = 'count'),
  drop column settled;
