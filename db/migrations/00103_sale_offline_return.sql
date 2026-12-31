-- +goose Up
-- Returns that a device made while it had no server, and sent later (BIL-03, from S64 on). The customer has the money, so each is kept, with every reason why somebody has to look.
-- Its content says that it is one. Nobody stood there when it came, so it has no created_by, and what cannot be right is null, as in sale.sale.
alter table sale.sale_return
  alter created_by drop not null,
  alter reason drop not null, -- null: the device did not say one
  alter amount drop not null, -- null: nobody can tell what the customer got
  add column content bytea, -- every byte that the device sent. It has the reason, so nobody gets it. Null: it was made with the server
  add column happened_at timestamptz check (isfinite(happened_at)), -- by the clock of the device. Null: with the server, or it is no time that can be right
  add column returned_by bigint references org.staff, -- who gave the money, as the device said. Null: with the server (created_by), or nobody knows
  add column listed_at timestamptz not null generated always as (coalesce(happened_at, created_at)) stored,
  add constraint sale_return_made check (case when content is null then num_nulls(created_by, reason, amount) = 0 and num_nonnulls(happened_at, returned_by) = 0 else created_by is null end);
grant insert (content, happened_at, returned_by) on sale.sale_return to pharmaflow_app;
create index sale_return_listed on sale.sale_return (shop_id, listed_at);
create or replace trigger trace after insert or update or delete on sale.sale_return for each row execute function platform.trace('sale_id', 'n', 'amount', 'is_void', 'returned_by');
-- Null: nobody can tell. Only of a return that a device made alone.
alter table sale.sale_return_line alter amount drop not null;
alter table sale.sale_return_payment alter method drop not null, alter amount drop not null;
-- +goose StatementBegin
create function sale.keep_known() returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (select from sale.sale_return r where r.shop_id = new.shop_id and r.id = new.return_id and r.content is null) then
    raise exception 'a return with the server says every amount' using errcode = 'not_null_violation', constraint = 'sale_return_known';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger keep_known before insert on sale.sale_return_line for each row when (new.amount is null) execute function sale.keep_known();
create trigger keep_known before insert on sale.sale_return_payment for each row when (new.amount is null or new.method is null) execute function sale.keep_known();

-- Of a return too, and then it comes after the bill. Its words are its own, so that whoever asks for one of a bill never finds it.
alter table sale.sale_check
  add column return_id bigint, -- null: it is about the bill itself
  add column qty integer check (qty > 0), -- of how many of the base unit of the line, for a return
  add foreign key (shop_id, return_id) references sale.sale_return,
  drop constraint sale_check_once,
  add constraint sale_check_once unique nulls not distinct (shop_id, sale_id, line_id, why, return_id),
  add constraint sale_check_word check (starts_with(why, 'return_') = (return_id is not null) and (return_id is not null or qty is null));
grant insert (return_id, qty) on sale.sale_check to pharmaflow_app;
-- +goose StatementBegin
create function sale.keep_check() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' and (case when new.return_id is null then exists (select from sale.sale s where s.shop_id = new.shop_id and s.id = new.sale_id and s.created_at = now())
    else exists (select from sale.sale_return r where r.shop_id = new.shop_id and r.id = new.return_id and r.sale_id = new.sale_id and r.created_at = now()) end) then
    return new; -- a part of a bill or a return of this transaction
  end if;
  raise exception 'a bill stays as it is' using errcode = 'restrict_violation', constraint = 'sale_stays';
end $$;
-- +goose StatementEnd
create or replace trigger keep before insert or update or delete on sale.sale_check for each row execute function sale.keep_check();

create or replace view sale.queue_thing with (security_invoker = true) as
  select c.shop_id, s.event_id::text as entry, s.id as bill_id, s.seller_id, c.why, coalesce(r.created_at, s.created_at) as created_at, c.id as check_id, null::bigint as other_id, null::bigint as sent_id, d.closing_id
  from sale.sale_check c join sale.sale s on s.shop_id = c.shop_id and s.id = c.sale_id left join sale.sale_return r on r.shop_id = c.shop_id and r.id = c.return_id left join sale.queue_closed d on d.shop_id = c.shop_id and d.check_id = c.id
  union all select o.shop_id, s.event_id::text, s.id, s.seller_id, 'other_content', o.created_at, null, o.id, null, d.closing_id
  from sale.sale_other o join sale.sale s on s.shop_id = o.shop_id and s.id = o.sale_id left join sale.queue_closed d on d.shop_id = o.shop_id and d.other_id = o.id
  union all select t.shop_id, coalesce(t.event_id::text, t.id::text), s.id, s.seller_id, t.why, t.created_at, null, null, t.id, d.closing_id
  from sale.sale_sent t left join sale.sale s on s.shop_id = t.shop_id and s.event_id = t.event_id left join sale.queue_closed d on d.shop_id = t.shop_id and d.sent_id = t.id where t.why is not null;

-- As in 00084, by when the money really went out. created_at is that here, or when it came if nobody knows: then only its number can put it in a shift, as with a bill.
create or replace view sale.return_in_shift with (security_invoker = true) as
  select r.shop_id, r.device_id, r.id as return_id, r.listed_at as created_at, coalesce(r.series, '') as series, r.device_seq, o.id is null as is_by_time,
    exists (select from sale.bill_series g where g.shop_id = r.shop_id and g.device_id = r.device_id and g.name = r.series) as is_given,
    case when o.id is not null then (select o.id where not exists (select from sale.shift_event c where c.shop_id = r.shop_id and c.device_id = r.device_id and c.shift_id = o.shift_id and c.kind = 'close' and c.why is null
        and c.series = r.series and c.device_seq > o.device_seq and c.device_seq < r.device_seq))
      when r.device_seq is not null and (r.content is null or r.happened_at is not null) then (select w.id from (select e.id, e.shift_id from sale.shift_event e where e.shop_id = r.shop_id and e.device_id = r.device_id and e.kind = 'open' and e.why is null
          and e.series is distinct from r.series and e.happened_at <= r.listed_at order by e.happened_at desc, e.event_id desc limit 1) w
        where not exists (select from sale.shift_event c where c.shop_id = r.shop_id and c.device_id = r.device_id and c.shift_id = w.shift_id
          and c.kind = 'close' and c.why is null and case when c.series = r.series then c.device_seq < r.device_seq else c.happened_at <= r.listed_at end)) end as opened, r.amount
  from sale.sale_return r left join lateral (select e.id, e.shift_id, e.device_seq from sale.shift_event e where e.shop_id = r.shop_id and e.device_id = r.device_id and e.series = r.series
    and e.kind = 'open' and e.why is null and e.device_seq < r.device_seq order by e.device_seq desc limit 1) o on true;

-- +goose Down
-- Refused while there are returns that a device made alone: nobody may make up who gave the money, or how much.
drop view sale.queue_thing, sale.return_in_shift;
create view sale.queue_thing with (security_invoker = true) as
  select c.shop_id, s.event_id::text as entry, s.id as bill_id, s.seller_id, c.why, s.created_at, c.id as check_id, null::bigint as other_id, null::bigint as sent_id, d.closing_id
  from sale.sale_check c join sale.sale s on s.shop_id = c.shop_id and s.id = c.sale_id left join sale.queue_closed d on d.shop_id = c.shop_id and d.check_id = c.id
  union all select o.shop_id, s.event_id::text, s.id, s.seller_id, 'other_content', o.created_at, null, o.id, null, d.closing_id
  from sale.sale_other o join sale.sale s on s.shop_id = o.shop_id and s.id = o.sale_id left join sale.queue_closed d on d.shop_id = o.shop_id and d.other_id = o.id
  union all select t.shop_id, coalesce(t.event_id::text, t.id::text), s.id, s.seller_id, t.why, t.created_at, null, null, t.id, d.closing_id
  from sale.sale_sent t left join sale.sale s on s.shop_id = t.shop_id and s.event_id = t.event_id left join sale.queue_closed d on d.shop_id = t.shop_id and d.sent_id = t.id where t.why is not null;
create view sale.return_in_shift with (security_invoker = true) as
  select r.shop_id, r.device_id, r.id as return_id, r.created_at, coalesce(r.series, '') as series, r.device_seq, o.id is null as is_by_time,
    exists (select from sale.bill_series g where g.shop_id = r.shop_id and g.device_id = r.device_id and g.name = r.series) as is_given,
    case when o.id is not null then (select o.id where not exists (select from sale.shift_event c where c.shop_id = r.shop_id and c.device_id = r.device_id and c.shift_id = o.shift_id and c.kind = 'close' and c.why is null
        and c.series = r.series and c.device_seq > o.device_seq and c.device_seq < r.device_seq))
      when r.device_seq is not null then (select w.id from (select e.id, e.shift_id from sale.shift_event e where e.shop_id = r.shop_id and e.device_id = r.device_id and e.kind = 'open' and e.why is null
          and e.series is distinct from r.series and e.happened_at <= r.created_at order by e.happened_at desc, e.event_id desc limit 1) w
        where not exists (select from sale.shift_event c where c.shop_id = r.shop_id and c.device_id = r.device_id and c.shift_id = w.shift_id
          and c.kind = 'close' and c.why is null and case when c.series = r.series then c.device_seq < r.device_seq else c.happened_at <= r.created_at end)) end as opened
  from sale.sale_return r left join lateral (select e.id, e.shift_id, e.device_seq from sale.shift_event e where e.shop_id = r.shop_id and e.device_id = r.device_id and e.series = r.series
    and e.kind = 'open' and e.why is null and e.device_seq < r.device_seq order by e.device_seq desc limit 1) o on true;
grant select on sale.queue_thing, sale.return_in_shift to pharmaflow_app;
create or replace trigger keep before insert or update or delete on sale.sale_check for each row execute function sale.keep();
drop function sale.keep_check();
alter table sale.sale_check drop constraint sale_check_word, drop constraint sale_check_once, drop column return_id, drop column qty, add constraint sale_check_once unique nulls not distinct (shop_id, sale_id, line_id, why);
drop trigger keep_known on sale.sale_return_line;
drop trigger keep_known on sale.sale_return_payment;
drop function sale.keep_known();
alter table sale.sale_return_line alter amount set not null;
alter table sale.sale_return_payment alter method set not null, alter amount set not null;
create or replace trigger trace after insert or update or delete on sale.sale_return for each row execute function platform.trace('sale_id', 'n', 'amount', 'is_void');
alter table sale.sale_return alter created_by set not null, alter reason set not null, alter amount set not null, drop constraint sale_return_made, drop column listed_at, drop column content, drop column happened_at, drop column returned_by;
