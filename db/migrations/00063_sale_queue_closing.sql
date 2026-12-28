-- +goose Up
-- What people looked at in the queue of bills and closed (BIL-01/S51). The bills, their reasons and what is kept stay as they were,
-- and nothing here ever changes. What comes later for the same bill has no row in sale.queue_closed, so it waits again.
create table sale.queue_closing (
  shop_id     bigint not null default org.shop() references org.shop,
  id          bigint generated always as identity,
  entry       text not null, -- as in sale.queue_thing
  reason      text not null check (org.is_detail(reason, 200)),
  is_by_party boolean not null, -- by who sold it, gave its discount or set a price in it, because nobody else in the shop could
  created_at  timestamptz not null default now(),
  created_by  bigint not null default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff,
  primary key (shop_id, id)
);
create index on sale.queue_closing (shop_id, entry);
create table sale.queue_closed ( -- each thing that the closing is about
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  closing_id bigint not null,
  check_id bigint, other_id bigint, sent_id bigint, -- one of the three
  primary key (shop_id, id),
  foreign key (shop_id, closing_id) references sale.queue_closing,
  foreign key (shop_id, check_id) references sale.sale_check,
  foreign key (shop_id, other_id) references sale.sale_other,
  foreign key (shop_id, sent_id) references sale.sale_sent,
  constraint queue_closed_one check (num_nonnulls(check_id, other_id, sent_id) = 1),
  constraint queue_closed_check_once unique (shop_id, check_id),
  constraint queue_closed_other_once unique (shop_id, other_id),
  constraint queue_closed_sent_once unique (shop_id, sent_id)
);
create index on sale.queue_closed (shop_id, closing_id);

-- Each thing that people have to look at, or had to. entry: its event, or its own number when it has none, so it stays when the event becomes a bill.
create view sale.queue_thing with (security_invoker = true) as
  select c.shop_id, s.event_id::text as entry, s.id as bill_id, s.seller_id, c.why, s.created_at, c.id as check_id, null::bigint as other_id, null::bigint as sent_id, d.closing_id
  from sale.sale_check c join sale.sale s on s.shop_id = c.shop_id and s.id = c.sale_id left join sale.queue_closed d on d.shop_id = c.shop_id and d.check_id = c.id
  union all select o.shop_id, s.event_id::text, s.id, s.seller_id, 'other_content', o.created_at, null, o.id, null, d.closing_id
  from sale.sale_other o join sale.sale s on s.shop_id = o.shop_id and s.id = o.sale_id left join sale.queue_closed d on d.shop_id = o.shop_id and d.other_id = o.id
  union all select t.shop_id, coalesce(t.event_id::text, t.id::text), s.id, s.seller_id, t.why, t.created_at, null, null, t.id, d.closing_id
  from sale.sale_sent t left join sale.sale s on s.shop_id = t.shop_id and s.event_id = t.event_id left join sale.queue_closed d on d.shop_id = t.shop_id and d.sent_id = t.id where t.why is not null;

-- Who sold a bill, gave its discount or set a price in it. The content is searched as text, because the functions for JSON refuse some.
-- The server wrote it, so it has no spaces, and a quote in what somebody typed has a \ before it.
create function sale.parties(seller bigint, content json) returns bigint[] language sql immutable
  return (select coalesce(array_agg(distinct x.staff), '{}') from (select seller as staff
    union all select m[1]::bigint from regexp_matches(content::text, '"(?:by|overrideBy)":([0-9]{1,19})[,}]', 'g') m) x where x.staff is not null);

create trigger keep before update or delete on sale.queue_closing for each row execute function sale.keep();
create trigger keep before update or delete on sale.queue_closed for each row execute function sale.keep();
-- Not the reason: it may name somebody, and the row keeps it.
create trigger trace after insert or update or delete on sale.queue_closing for each row execute function platform.trace('entry', 'is_by_party');
alter table sale.queue_closing enable row level security;
alter table sale.queue_closed enable row level security;
create policy see on sale.queue_closing for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.queue_closing for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on sale.queue_closed for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.queue_closed for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (entry, reason, is_by_party) on sale.queue_closing to pharmaflow_app;
grant select, insert (closing_id, check_id, other_id, sent_id) on sale.queue_closed to pharmaflow_app;
grant select on sale.queue_thing to pharmaflow_app;
grant execute on function sale.parties(bigint, json) to pharmaflow_app;

-- +goose Down
drop function sale.parties(bigint, json);
drop view sale.queue_thing;
drop table sale.queue_closed, sale.queue_closing;
