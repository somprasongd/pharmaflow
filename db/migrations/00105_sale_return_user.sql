-- +goose Up
-- Who used the device while it made a return alone, as its unlocks say. Whoever that was has a part in the entry of the queue, whomever the return names (BIL-03/S91).
alter table sale.sale_return
  add column used_by bigint[] not null default '{}', add column is_unproven boolean not null default false, -- used_by: when that was somebody else than returned_by. is_unproven: nobody can tell
  add constraint sale_return_used check (content is not null or used_by = '{}' and not is_unproven);
grant insert (used_by, is_unproven) on sale.sale_return to pharmaflow_app;
-- What was only kept, and then came again and was recorded, waits for nobody (BIL-03/S94). What somebody closed before that stays.
create or replace view sale.queue_thing with (security_invoker = true) as
  select c.shop_id, s.event_id::text as entry, s.id as bill_id, s.seller_id, c.why, coalesce(r.created_at, s.created_at) as created_at, c.id as check_id, null::bigint as other_id, null::bigint as sent_id, d.closing_id
  from sale.sale_check c join sale.sale s on s.shop_id = c.shop_id and s.id = c.sale_id left join sale.sale_return r on r.shop_id = c.shop_id and r.id = c.return_id left join sale.queue_closed d on d.shop_id = c.shop_id and d.check_id = c.id
  union all select o.shop_id, s.event_id::text, s.id, s.seller_id, 'other_content', o.created_at, null, o.id, null, d.closing_id
  from sale.sale_other o join sale.sale s on s.shop_id = o.shop_id and s.id = o.sale_id left join sale.queue_closed d on d.shop_id = o.shop_id and d.other_id = o.id
  union all select t.shop_id, coalesce(t.event_id::text, t.id::text), s.id, s.seller_id, t.why, t.created_at, null, null, t.id, d.closing_id
  from sale.sale_sent t left join sale.sale s on s.shop_id = t.shop_id and s.event_id = t.event_id left join sale.queue_closed d on d.shop_id = t.shop_id and d.sent_id = t.id where t.why is not null
    and (d.closing_id is not null or not exists (select from sale.sale_return r where r.shop_id = t.shop_id and r.event_id = t.event_id and r.content = t.body));

-- +goose Down
create or replace view sale.queue_thing with (security_invoker = true) as
  select c.shop_id, s.event_id::text as entry, s.id as bill_id, s.seller_id, c.why, coalesce(r.created_at, s.created_at) as created_at, c.id as check_id, null::bigint as other_id, null::bigint as sent_id, d.closing_id
  from sale.sale_check c join sale.sale s on s.shop_id = c.shop_id and s.id = c.sale_id left join sale.sale_return r on r.shop_id = c.shop_id and r.id = c.return_id left join sale.queue_closed d on d.shop_id = c.shop_id and d.check_id = c.id
  union all select o.shop_id, s.event_id::text, s.id, s.seller_id, 'other_content', o.created_at, null, o.id, null, d.closing_id
  from sale.sale_other o join sale.sale s on s.shop_id = o.shop_id and s.id = o.sale_id left join sale.queue_closed d on d.shop_id = o.shop_id and d.other_id = o.id
  union all select t.shop_id, coalesce(t.event_id::text, t.id::text), s.id, s.seller_id, t.why, t.created_at, null, null, t.id, d.closing_id
  from sale.sale_sent t left join sale.sale s on s.shop_id = t.shop_id and s.event_id = t.event_id left join sale.queue_closed d on d.shop_id = t.shop_id and d.sent_id = t.id where t.why is not null;
alter table sale.sale_return drop constraint sale_return_used, drop column used_by, drop column is_unproven;
