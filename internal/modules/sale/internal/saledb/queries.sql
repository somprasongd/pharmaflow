-- name: LockDevice :exec
-- One bill at a time from each device, until the transaction ends, so that two with the same number see each other.
select pg_advisory_xact_lock(hashtextextended('sale.device ' || sqlc.arg(shop)::bigint || ' ' || sqlc.arg(device)::bigint, 0));

-- name: AddBill :one
-- No row: this shop has this event already, also when another device sends it at the same moment.
insert into sale.sale (event_id, content, bill_no, sold_at, seller_id, total, shop_name, legal_name, address_short, tax_address, phone, license_no, tax_id, tax_branch, vat_registered, vat_rate)
values (sqlc.arg(event), sqlc.arg(content), sqlc.arg(bill_no), sqlc.narg(sold_at), sqlc.narg(seller), sqlc.narg(total), sqlc.narg(shop_name), sqlc.narg(legal_name), sqlc.narg(address_short), sqlc.narg(tax_address),
  sqlc.narg(phone), sqlc.narg(license_no), sqlc.narg(tax_id), sqlc.narg(tax_branch), sqlc.narg(vat_registered), sqlc.narg(vat_rate))
on conflict (shop_id, event_id) do nothing
returning id, exists (select from sale.sale s where s.shop_id = sale.shop_id and s.device_id = sale.device_id and s.bill_no = sale.bill_no and s.id <> sale.id) as is_number_used;

-- name: FindBill :one
select s.id, s.content from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.event_id = sqlc.arg(event);

-- name: AddLine :one
insert into sale.sale_line (sale_id, position, product_id, printed_name, unit_name, factor, qty, qty_base, total, discount)
values (sqlc.arg(sale), sqlc.arg(position), sqlc.narg(product), sqlc.arg(name), sqlc.arg(unit_name), sqlc.arg(factor), sqlc.arg(qty), sqlc.narg(qty_base), sqlc.narg(total), sqlc.narg(discount)) returning id;

-- name: AddLineLot :exec
insert into sale.sale_line_lot (line_id, lot_id, qty_base, unit_cost) values (sqlc.arg(line), sqlc.arg(lot), sqlc.arg(qty), sqlc.narg(unit_cost)::text::numeric);

-- name: AddCash :exec
insert into sale.sale_payment (sale_id, amount, tendered, change) values (sqlc.arg(sale), sqlc.narg(amount), sqlc.narg(tendered), sqlc.narg(change));

-- name: AddChecks :exec
-- In their order. Line 0: the whole bill. The same reason twice, such as of two lots of a line, is one.
insert into sale.sale_check (sale_id, line_id, why) select sqlc.arg(sale)::bigint, nullif((sqlc.arg(lines)::bigint[])[i], 0), (sqlc.arg(whys)::text[])[i]
from generate_subscripts(sqlc.arg(lines)::bigint[], 1) i order by i on conflict do nothing;

-- name: AddPriced :exec
-- Line 0: the whole bill. The parts of a discount are only known when all of the bill is.
insert into sale.sale_priced (sale_id, line_id, total, discount) select sqlc.arg(sale)::bigint, nullif((sqlc.arg(lines)::bigint[])[i], 0), (sqlc.arg(totals)::bigint[])[i],
  case when sqlc.arg(is_whole)::boolean and (sqlc.arg(lines)::bigint[])[i] <> 0 then (sqlc.arg(discounts)::bigint[])[i] end from generate_subscripts(sqlc.arg(lines)::bigint[], 1) i;

-- name: AddOther :exec
insert into sale.sale_other (sale_id, content, content_hash) values (sqlc.arg(sale), sqlc.arg(content), sha256(convert_to(sqlc.arg(content)::json::text, 'UTF8'))) on conflict do nothing;

-- name: LineCosts :many
-- What all of each line cost, in satang. An empty text: the cost of a part of it is not known, such as of what the lots lacked.
select coalesce(case when sum(t.qty_base) filter (where t.unit_cost is not null) = l.qty_base then trim_scale(sum(t.qty_base * t.unit_cost)) end::text, '')::text as cost
from sale.sale_line l left join sale.sale_line_lot t on t.shop_id = l.shop_id and t.line_id = l.id
where l.shop_id = sqlc.arg(shop)::bigint and l.sale_id = sqlc.arg(sale) group by l.shop_id, l.id order by l.position;

-- name: ListChecks :many
-- Line 0: the whole bill.
select coalesce(l.position, 0)::integer as line, c.why from sale.sale_check c left join sale.sale_line l on l.shop_id = c.shop_id and l.id = c.line_id
where c.shop_id = sqlc.arg(shop)::bigint and c.sale_id = sqlc.arg(sale) order by c.id;

-- name: AddSent :exec
-- Sent again it is there already. With a body it is something that people have to look at.
insert into sale.sale_sent (series, device_seq, event_id, why, body) values (sqlc.narg(series), sqlc.narg(seq), sqlc.narg(event), sqlc.narg(why), sqlc.narg(body)) on conflict do nothing;

-- name: SentBefore :one
-- Whether the device used its number in order for something else, and all of what
-- came first when that said more than a Bill can hold. sold_before and sold_after: when the device sold what has the next number in
-- order on each side, whatever came first, without what has a time that cannot be right (SoldAtWrong). Numbers in order are of a series.
-- sold_in_other: when the device sold the last bill of another series, if that was after this one, and again without a time that cannot be right.
with near as not materialized (
  select t.device_seq, b.sold_at from sale.sale_sent t join sale.sale b on b.shop_id = t.shop_id and b.event_id = t.event_id and b.device_id = t.device_id
  where t.shop_id = sqlc.arg(shop)::bigint and t.device_id = sqlc.arg(device) and coalesce(t.series, '') = coalesce(sqlc.narg(series)::text, '') and b.id <> sqlc.arg(sale)
    and not exists (select from sale.sale_check c where c.shop_id = b.shop_id and c.sale_id = b.id and c.why = 'sold_at_wrong'))
select s.created_at, s.sold_at, (select n.sold_at from near n where n.device_seq < sqlc.narg(seq)::bigint order by n.device_seq desc limit 1)::timestamptz as sold_before,
  (select n.sold_at from near n where n.device_seq > sqlc.narg(seq)::bigint order by n.device_seq limit 1)::timestamptz as sold_after,
  (select max(b.sold_at) from sale.sale b where b.shop_id = s.shop_id and b.device_id = sqlc.arg(device) and b.sold_at > s.sold_at
    and (select t.series from sale.sale_sent t where t.shop_id = b.shop_id and t.event_id = b.event_id and t.device_id = b.device_id and coalesce(t.why, 'unknown_fields') = 'unknown_fields' order by t.id limit 1) <> sqlc.narg(series)::text
    and not exists (select from sale.sale_check c where c.shop_id = b.shop_id and c.sale_id = b.id and c.why = 'sold_at_wrong'))::timestamptz as sold_in_other,
  exists (select from sale.sale_sent t where t.shop_id = s.shop_id and t.device_id = sqlc.arg(device) and coalesce(t.series, '') = coalesce(sqlc.narg(series)::text, '') and t.device_seq = sqlc.narg(seq)::bigint and t.event_id is distinct from s.event_id) as is_seq_used,
  (select g.created_at from sale.bill_series g where g.shop_id = s.shop_id and g.device_id = sqlc.arg(device) and g.name = sqlc.narg(series)::text)::timestamptz as series_given,
  (select t.body from sale.sale_sent t where t.shop_id = s.shop_id and t.event_id = s.event_id and t.why = 'unknown_fields' order by t.id limit 1) as first
from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.id = sqlc.arg(sale);

-- name: CountKept :one
-- What the server holds of a device for people to look at, apart from its bills. Not what came with a bill that is recorded:
-- a device with a newer program would soon have too much of it.
select ((select count(*) from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and t.device_id = sqlc.arg(device) and t.why <> 'unknown_fields')
  + (select count(*) from sale.sale_other o where o.shop_id = sqlc.arg(shop)::bigint and o.device_id = sqlc.arg(device)))::bigint as kept;

-- name: SeriesOfStore :many
-- The one that it got last comes first.
select g.name, g.epoch from sale.bill_series g where g.shop_id = sqlc.arg(shop)::bigint and g.device_id = sqlc.arg(device) and g.store = sqlc.arg(store) order by g.id desc;

-- name: IsSeriesReplaced :one
-- The device got another series after this one. Their ids are in that order, because LockDevice comes first.
select exists (select from sale.bill_series g join sale.bill_series l on l.shop_id = g.shop_id and l.device_id = g.device_id and l.id > g.id
  where g.shop_id = sqlc.arg(shop)::bigint and g.device_id = sqlc.arg(device) and g.name = sqlc.narg(series)::text);

-- name: RoomForSeries :one
-- After LockDevice. is_used: somebody has the series held, or a bill came with it, or it is over reach past all that the server gave, so it did
-- not give it. next: after all of those. What the server gave between a backup and the day that it was restored is lost, so next is also 10
-- past what it knew then. hours: until fewer than most are from the last day, or 0. Code has only letters.
with given as (
  select g.n, g.epoch is distinct from sqlc.arg(epoch)::text as is_before from sale.bill_series g where g.shop_id = sqlc.arg(shop)::bigint and g.device_id = sqlc.arg(device)
  union all select 0, sqlc.arg(is_restored)::boolean),
far as (select max(n) + sqlc.arg(reach)::integer as n from given),
used as (
  select n, is_before from given
  union all select greatest(nullif(b.n, '')::integer, 1), false from (
    select substring(s.bill_no from '^RX-[0-9]{4}-[0-9]{2}-' || sqlc.arg(code)::text || '([0-9]{0,4})-') as n from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.device_id = sqlc.arg(device)
    union all select substring(t.series from '^' || sqlc.arg(code)::text || '([0-9]{0,4})$') from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and t.device_id = sqlc.arg(device)) b
  where b.n is not null and greatest(nullif(b.n, '')::integer, 1) <= (select n from far))
select (exists (select from used where n = sqlc.arg(held)::integer) or sqlc.arg(held)::integer > (select n from far))::boolean as is_used,
  (select 1 + greatest(max(n), max(n) filter (where is_before) + 10) from used)::integer as next,
  coalesce((select ceil(extract(epoch from g.created_at + interval '24 hours' - now()) / 3600) from sale.bill_series g where g.shop_id = sqlc.arg(shop)::bigint and g.device_id = sqlc.arg(device)
    and g.created_at > now() - interval '24 hours' order by g.created_at desc offset sqlc.arg(most)::integer - 1 limit 1), 0)::integer as hours;

-- name: AddSeries :exec
insert into sale.bill_series (n, name, store, epoch) values (sqlc.arg(n), sqlc.arg(name), sqlc.arg(store), sqlc.narg(epoch));

-- name: ListQueue :many
-- What people have to look at, one row for each bill, and for each event that is no bill yet: sent is then the first that came with it, and
-- bill is 0. since is when the first thing of it came, and key is its event. Neither changes, also when it becomes a bill, so a page goes on
-- after them whatever came meanwhile.
-- hidden: the reasons that the reader may not know of. Everything here is as if they were not there. seller: only what this person sold.
with found as (
  select c.sale_id as bill, 0::bigint as sent, s.event_id::text as key, s.created_at as at from sale.sale_check c join sale.sale s on s.shop_id = c.shop_id and s.id = c.sale_id
  where c.shop_id = sqlc.arg(shop)::bigint and c.why <> all (sqlc.arg(hidden)::text[])
  union all select o.sale_id, 0, s.event_id::text, o.created_at from sale.sale_other o join sale.sale s on s.shop_id = o.shop_id and s.id = o.sale_id where o.shop_id = sqlc.arg(shop)::bigint
  union all select coalesce(b.id, 0), case when b.id is null then min(t.id) over (partition by coalesce(t.event_id::text, t.id::text)) else 0 end, coalesce(t.event_id::text, t.id::text), t.created_at
  from sale.sale_sent t left join sale.sale b on b.shop_id = t.shop_id and b.event_id = t.event_id where t.shop_id = sqlc.arg(shop)::bigint and t.why is not null)
select f.bill::bigint as bill, f.sent::bigint as sent, f.key::text as key, min(f.at)::timestamptz as since, max(f.at)::timestamptz as last from found f
where sqlc.narg(seller)::bigint is null or exists (select from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.id = f.bill and s.seller_id = sqlc.narg(seller)::bigint)
group by f.bill, f.sent, f.key
having sqlc.narg(before)::timestamptz is null or (min(f.at), f.key) < (sqlc.narg(before)::timestamptz, sqlc.arg(before_key)::text)
order by since desc, key desc limit sqlc.arg(most)::integer;

-- name: QueueBills :many
-- series: that of what recorded the bill. An empty text: it did not say one.
select s.id, s.bill_no, s.sold_at, s.created_at, s.device_id, s.seller_id, s.total, p.total as server_total,
  coalesce((select t.series from sale.sale_sent t where t.shop_id = s.shop_id and t.event_id = s.event_id and t.device_id = s.device_id and coalesce(t.why, 'unknown_fields') = 'unknown_fields' order by t.id limit 1), '')::text as series
from sale.sale s left join sale.sale_priced p on p.shop_id = s.shop_id and p.sale_id = s.id and p.line_id is null
where s.shop_id = sqlc.arg(shop)::bigint and s.id = any (sqlc.arg(bills)::bigint[]);

-- name: QueueChecks :many
-- Each reason, with its line when it is about one.
select c.sale_id, c.why, l.position, l.printed_name, l.unit_name, l.qty, l.total, l.discount, p.total as server_total, p.discount as server_discount
from sale.sale_check c left join sale.sale_line l on l.shop_id = c.shop_id and l.id = c.line_id left join sale.sale_priced p on p.shop_id = l.shop_id and p.sale_id = l.sale_id and p.line_id = l.id
where c.shop_id = sqlc.arg(shop)::bigint and c.sale_id = any (sqlc.arg(bills)::bigint[]) and c.why <> all (sqlc.arg(hidden)::text[]) order by c.id;

-- name: QueueKept :many
-- What came and is not the bill, the newest first, under the bill or sent of ListQueue. What differs in fields that a Bill has and in others is in both
-- tables from one transaction, and here once. body: only up to most_read bytes.
with kept as (
  select coalesce(b.id, 0) as bill, case when b.id is null then coalesce((select min(f.id) from sale.sale_sent f where f.shop_id = t.shop_id and f.event_id = t.event_id and f.why is not null), t.id) else 0 end as sent,
    case when exists (select from sale.sale_other o where o.shop_id = t.shop_id and o.sale_id = b.id and o.device_id = t.device_id and o.created_at = t.created_at) then 'other_content' else t.why end as why,
    t.created_at, t.device_id, coalesce(t.series, '') as series, t.device_seq, t.body
  from sale.sale_sent t left join sale.sale b on b.shop_id = t.shop_id and b.event_id = t.event_id where t.shop_id = sqlc.arg(shop)::bigint and t.why <> 'unknown_fields'
  union all select o.sale_id, 0, 'other_content', o.created_at, o.device_id, '', null, convert_to(o.content::text, 'UTF8') from sale.sale_other o join sale.sale b on b.shop_id = o.shop_id and b.id = o.sale_id
  where o.shop_id = sqlc.arg(shop)::bigint and not exists (select from sale.sale_sent t where t.shop_id = o.shop_id and t.event_id = b.event_id and t.device_id = o.device_id and t.created_at = o.created_at and t.why = 'other_fields'))
select k.bill::bigint as bill, k.sent::bigint as sent, k.why::text as why, k.created_at, k.device_id, k.series::text as series, k.device_seq, octet_length(k.body)::bigint as bytes,
  case when octet_length(k.body) <= sqlc.arg(most_read)::integer then k.body end::bytea as body
from kept k where k.bill = any (sqlc.arg(bills)::bigint[]) or k.sent = any (sqlc.arg(sents)::bigint[]) order by k.created_at desc, k.bill, k.sent;
