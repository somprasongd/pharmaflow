-- +goose Up
-- In which shift the money of each return went out (PAY-03/S133), as sale.bill_in_shift says it for bills: the numbers of the device tell. Only one of a series
-- without an opening before it goes by the time, which is that of the server here. One without a number is in none, as nobody can tell from which drawer it was paid.
-- An opening of its own series is then after it, also when the return came later.
create view sale.return_in_shift with (security_invoker = true) as
  select r.shop_id, r.device_id, r.id as return_id, r.created_at, coalesce(r.series, '') as series, r.device_seq, o.id is null as is_by_time,
    exists (select from sale.bill_series g where g.shop_id = r.shop_id and g.device_id = r.device_id and g.name = r.series) as is_given,
    case when o.id is not null then (select o.id where not exists (select from sale.shift_event c where c.shop_id = r.shop_id and c.device_id = r.device_id and c.shift_id = o.shift_id and c.kind = 'close' and c.why is null
        and c.series = r.series and c.device_seq > o.device_seq and c.device_seq < r.device_seq))
      when r.device_seq is not null then (select w.id from (select e.* from sale.shift_event e where e.shop_id = r.shop_id and e.device_id = r.device_id and e.kind = 'open' and e.why is null
          and e.series is distinct from r.series and e.happened_at <= r.created_at order by e.happened_at desc, e.event_id desc limit 1) w
        where not exists (select from sale.shift_event c where c.shop_id = r.shop_id and c.device_id = r.device_id and c.shift_id = w.shift_id
          and c.kind = 'close' and c.why is null and case when c.series = r.series then c.device_seq < r.device_seq else c.happened_at <= r.created_at end)) end as opened
  from sale.sale_return r left join lateral (select e.id, e.shift_id, e.device_seq from sale.shift_event e where e.shop_id = r.shop_id and e.device_id = r.device_id and e.series = r.series
    and e.kind = 'open' and e.why is null and e.device_seq < r.device_seq order by e.device_seq desc limit 1) o on true;
grant select on sale.return_in_shift to pharmaflow_app;
create index sale_return_numbers on sale.sale_return (shop_id, device_id, device_seq);
create index sale_return_came on sale.sale_return (shop_id, created_at);

-- +goose Down
drop index sale.sale_return_numbers, sale.sale_return_came;
drop view sale.return_in_shift;
