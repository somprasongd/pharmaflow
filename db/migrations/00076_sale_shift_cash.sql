-- +goose Up
-- In which shift each recorded bill is (PAY-03/S25). opened: the sale.shift_event that opened that, or null when none was open. The numbers of the device tell, as its
-- clock may have been set meanwhile. Only a bill that has no opening before it in its series, as after the device got another one during a shift, goes by
-- the time (is_by_time): to the last shift opened before that, unless the numbers say otherwise. So each bill is in one shift, or in none.
create view sale.bill_in_shift with (security_invoker = true) as
  select b.shop_id, b.device_id, b.id as sale_id, b.listed_at, b.sold_at, t.series is null or exists (select from sale.bill_series g where g.shop_id = t.shop_id and g.device_id = t.device_id and g.name = t.series) as is_given,
    coalesce(t.series, '') as series, t.device_seq, o.id is null as is_by_time,
    case when o.id is not null then (select o.id where not exists (select from sale.shift_event c where c.shop_id = t.shop_id and c.device_id = t.device_id and c.shift_id = o.shift_id and c.kind = 'close' and c.why is null
        and c.series is not distinct from t.series and c.device_seq > o.device_seq and c.device_seq < t.device_seq))
      when b.listed_at = b.sold_at then (select w.id from (select e.* from sale.shift_event e where e.shop_id = b.shop_id and e.device_id = b.device_id and e.kind = 'open' and e.why is null
          and e.happened_at <= b.sold_at order by e.happened_at desc, e.event_id desc limit 1) w
        where (t.device_seq is null or w.series is distinct from t.series) and not exists (select from sale.shift_event c where c.shop_id = b.shop_id and c.device_id = b.device_id and c.shift_id = w.shift_id
          and c.kind = 'close' and c.why is null and case when c.series is not distinct from t.series and t.device_seq is not null then c.device_seq < t.device_seq else c.happened_at <= b.sold_at end)) end as opened
  from sale.sale_sent t join sale.sale b on b.shop_id = t.shop_id and b.event_id = t.event_id and b.device_id = t.device_id
    left join lateral (select e.id, e.shift_id, e.device_seq from sale.shift_event e where e.shop_id = t.shop_id and e.device_id = t.device_id and e.series is not distinct from t.series
      and e.kind = 'open' and e.why is null and e.device_seq < t.device_seq order by e.device_seq desc limit 1) o on true
  where t.id = (select min(f.id) from sale.sale_sent f where f.shop_id = t.shop_id and f.device_id = t.device_id and f.event_id = t.event_id and coalesce(f.why, 'unknown_fields') = 'unknown_fields');
-- The last opening before a bill, by number and by time. Without the series: under row security nothing searches an index by coalesce.
create index shift_event_opened on sale.shift_event (shop_id, device_id, device_seq) where kind = 'open' and why is null;
create index shift_event_opened_at on sale.shift_event (shop_id, device_id, happened_at) where kind = 'open' and why is null;

-- What came of a device since a shift was opened.
create index sale_sent_came on sale.sale_sent (shop_id, device_id, created_at);

-- What each bill brought in cash. Null, and never 0: nobody can tell, because of an amount, a way to pay or all of it that is missing or cannot be right,
-- such as over 10,000 million baht for all of it. So no sum of them is too large.
create function sale.cash_of(shop bigint, sale bigint) returns bigint language sql stable set search_path = '' as $$
  select case when count(*) > 0 and bool_and(m.method is not null and (m.method <> 'cash' or coalesce(m.amount, -1) between 0 and 1000000000000)) and coalesce(sum(m.amount) filter (where m.method = 'cash'), 0) <= 1000000000000
    then coalesce(sum(m.amount) filter (where m.method = 'cash'), 0) end::bigint from sale.sale_payment m where m.shop_id = shop and m.sale_id = sale
$$;
revoke execute on function sale.cash_of(bigint, bigint) from public;
grant execute on function sale.cash_of(bigint, bigint) to pharmaflow_app;
grant select on sale.bill_in_shift to pharmaflow_app;

-- +goose Down
drop function sale.cash_of(bigint, bigint);
drop view sale.bill_in_shift;
drop index sale.shift_event_opened, sale.shift_event_opened_at, sale.sale_sent_came;
