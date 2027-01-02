-- name: LockDevice :exec
-- One bill at a time from each device, until the transaction ends, so that two with the same number see each other.
select pg_advisory_xact_lock(hashtextextended('sale.device ' || sqlc.arg(shop)::bigint || ' ' || sqlc.arg(device)::bigint, 0));

-- name: AddBill :one
-- No row: this shop has this event already, also when another device sends it at the same moment.
insert into sale.sale (event_id, content, parties, has_all_parties, bill_no, sold_at, seller_id, total, rounding, shop_name, legal_name, address_short, tax_address, phone, license_no, tax_id, tax_branch, vat_registered, vat_rate)
values (sqlc.arg(event), sqlc.arg(content), sqlc.arg(parties), sqlc.arg(has_all_parties), sqlc.arg(bill_no), sqlc.narg(sold_at), sqlc.narg(seller), sqlc.narg(total), sqlc.narg(rounding), sqlc.narg(shop_name), sqlc.narg(legal_name), sqlc.narg(address_short), sqlc.narg(tax_address),
  sqlc.narg(phone), sqlc.narg(license_no), sqlc.narg(tax_id), sqlc.narg(tax_branch), sqlc.narg(vat_registered), sqlc.narg(vat_rate))
on conflict (shop_id, event_id) do nothing
returning id, exists (select from sale.sale s where s.shop_id = sale.shop_id and s.device_id = sale.device_id and s.bill_no = sale.bill_no and s.id <> sale.id) as is_number_used;

-- name: FindBill :one
-- first: all of what came first, when that said more than a Bill could hold then.
select s.id, s.content, (select t.body from sale.sale_sent t where t.shop_id = s.shop_id and t.event_id = s.event_id and t.why = 'unknown_fields' order by t.id limit 1) as first
from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.event_id = sqlc.arg(event);

-- name: AddLine :one
insert into sale.sale_line (sale_id, position, product_id, printed_name, unit_name, factor, qty, qty_base, total, discount)
values (sqlc.arg(sale), sqlc.arg(position), sqlc.narg(product), sqlc.arg(name), sqlc.arg(unit_name), sqlc.arg(factor), sqlc.arg(qty), sqlc.narg(qty_base), sqlc.narg(total), sqlc.narg(discount)) returning id;

-- name: AddLineLot :exec
insert into sale.sale_line_lot (line_id, lot_id, qty_base, unit_cost) values (sqlc.arg(line), sqlc.arg(lot), sqlc.arg(qty), sqlc.narg(unit_cost)::text::numeric);

-- name: AddPayment :exec
insert into sale.sale_payment (sale_id, method, channel, amount, reference, confirmed_by, tendered, change)
values (sqlc.arg(sale), sqlc.narg(method), sqlc.narg(channel), sqlc.narg(amount), sqlc.narg(reference), sqlc.narg(confirmed_by), sqlc.narg(tendered), sqlc.narg(change));

-- name: AddChecks :exec
-- In their order. Line 0: the whole bill. The same reason twice, such as of two lots of a line, is one.
insert into sale.sale_check (sale_id, line_id, why) select sqlc.arg(sale)::bigint, nullif((sqlc.arg(lines)::bigint[])[i], 0), (sqlc.arg(whys)::text[])[i]
from generate_subscripts(sqlc.arg(lines)::bigint[], 1) i order by i on conflict do nothing;

-- name: AddPriced :exec
-- Line 0: the whole bill. The parts of a discount are only known when all of the bill is.
insert into sale.sale_priced (sale_id, line_id, total, discount) select sqlc.arg(sale)::bigint, nullif((sqlc.arg(lines)::bigint[])[i], 0), (sqlc.arg(totals)::bigint[])[i],
  case when sqlc.arg(is_whole)::boolean and (sqlc.arg(lines)::bigint[])[i] <> 0 then (sqlc.arg(discounts)::bigint[])[i] end from generate_subscripts(sqlc.arg(lines)::bigint[], 1) i;

-- name: AddReviews :exec
-- Line 0: the whole bill. Staff 0: nobody says who. Amount 0: not known.
insert into sale.sale_review (sale_id, line_id, topic, staff_id, amount) select sqlc.arg(sale)::bigint, nullif((sqlc.arg(lines)::bigint[])[i], 0), (sqlc.arg(topics)::text[])[i],
  nullif((sqlc.arg(staff)::bigint[])[i], 0), nullif((sqlc.arg(amounts)::bigint[])[i], 0) from generate_subscripts(sqlc.arg(lines)::bigint[], 1) i order by i;

-- name: ListReviews :many
-- One page of what the owner may look at, first the bill that came last. A bill is of the days when it was sold or came. topics: that this person may know of,
-- as the next page begins after what they saw last and says nothing of the others. Null: not asked. only_of: as in ListBills.
-- override is not in sale.sale_review: the bill itself says who went past gate 6 or 7, and nothing here may tell which. nth: its place among the approvals, and
-- of the rest the line, or 0, so that two of a bill are never the same to a page. doubts: with one of these reasons nobody can say that it was that person. Who is not
-- in parties is not whom the bill means, as after a restore, and then nobody knows who it was. PostgreSQL reads nothing in a json that has a \u0000 anywhere, and a bill may:
-- it reads \ufffd in its place, here and below. A \ before it is the end of another one when there is an even number of them.
select s.id as sale_id, r.position, r.nth::integer as nth, r.topic::text as topic, r.staff_id, r.amount, r.is_unproven::boolean as is_unproven, r.name::text as name, s.bill_no, s.sold_at, s.created_at, s.device_id, s.seller_id
from sale.sale s cross join lateral (
  select l.position, coalesce(l.position, 0) as nth, v.topic, v.staff_id, v.amount, (v.staff_id is not null and v.staff_id is distinct from s.seller_id) as is_unproven, case when v.topic = 'new_product' then l.printed_name else '' end as name
  from sale.sale_review v left join sale.sale_line l on l.shop_id = v.shop_id and l.id = v.line_id where v.shop_id = s.shop_id and v.sale_id = s.id
  union all select null, min(a.n), 'override', p.staff, null, p.staff is not null and exists (select from sale.sale_check c where c.shop_id = s.shop_id and c.sale_id = s.id and c.why = any (sqlc.arg(doubts)::text[])), ''
  from json_array_elements((case when strpos(s.content::text, '\u0000') > 0 then regexp_replace(s.content::text, '(?<!\\)((?:\\\\)*)\\u0000', '\1\\ufffd', 'g')::json else s.content end) -> 'approvals') with ordinality a (its, n) left join unnest(s.parties) p (staff) on p.staff = (a.its ->> 'staff')::bigint where 'override' = any (sqlc.arg(topics)::text[]) and ((a.its -> 'gates')::jsonb @> '6' or (a.its -> 'gates')::jsonb @> '7') group by 4) r
where s.shop_id = sqlc.arg(shop)::bigint and r.topic = any (sqlc.arg(topics)::text[])
  and (s.listed_at >= sqlc.arg(since)::timestamptz and s.listed_at < sqlc.arg(until)::timestamptz or s.created_at >= sqlc.arg(since)::timestamptz and s.created_at < sqlc.arg(until)::timestamptz)
  and (sqlc.narg(only_of)::bigint is null or s.seller_id = sqlc.narg(only_of)::bigint)
  and (sqlc.narg(staff)::bigint is null or r.staff_id = sqlc.narg(staff)::bigint) and (sqlc.narg(seller)::bigint is null or s.seller_id = sqlc.narg(seller)::bigint)
  and (sqlc.narg(before)::timestamptz is null or (s.created_at, s.id, -r.nth, r.topic) < (sqlc.narg(before)::timestamptz, sqlc.arg(before_id)::bigint, -sqlc.arg(before_nth)::integer, sqlc.arg(before_topic)::text))
order by s.created_at desc, s.id desc, r.nth, r.topic desc limit sqlc.arg(most)::integer;

-- name: SumReviews :many
-- The same for each topic and person, without the pages. amount: of what is known.
select r.topic::text as topic, r.staff_id, r.is_unproven::boolean as is_unproven, count(distinct s.id) as bills, coalesce(sum(r.amount), 0)::bigint as amount, count(*) filter (where r.amount is null) as unknown
from sale.sale s cross join lateral (
  select v.topic, v.staff_id, v.amount, (v.staff_id is not null and v.staff_id is distinct from s.seller_id) as is_unproven
  from sale.sale_review v where v.shop_id = s.shop_id and v.sale_id = s.id
  union all select 'override', p.staff, null, p.staff is not null and exists (select from sale.sale_check c where c.shop_id = s.shop_id and c.sale_id = s.id and c.why = any (sqlc.arg(doubts)::text[]))
  from json_array_elements((case when strpos(s.content::text, '\u0000') > 0 then regexp_replace(s.content::text, '(?<!\\)((?:\\\\)*)\\u0000', '\1\\ufffd', 'g')::json else s.content end) -> 'approvals') with ordinality a (its, n) left join unnest(s.parties) p (staff) on p.staff = (a.its ->> 'staff')::bigint where 'override' = any (sqlc.arg(topics)::text[]) and ((a.its -> 'gates')::jsonb @> '6' or (a.its -> 'gates')::jsonb @> '7') group by 2) r
where s.shop_id = sqlc.arg(shop)::bigint and r.topic = any (sqlc.arg(topics)::text[])
  and (s.listed_at >= sqlc.arg(since)::timestamptz and s.listed_at < sqlc.arg(until)::timestamptz or s.created_at >= sqlc.arg(since)::timestamptz and s.created_at < sqlc.arg(until)::timestamptz)
  and (sqlc.narg(only_of)::bigint is null or s.seller_id = sqlc.narg(only_of)::bigint)
group by 1, 2, 3 order by array_position(sqlc.arg(topics)::text[], r.topic), 5 desc, 4 desc, 2, 3;

-- name: ProductsSold :many
-- In the bills of the same days.
select distinct l.product_id::bigint as product from sale.sale s join sale.sale_line l on l.shop_id = s.shop_id and l.sale_id = s.id
where s.shop_id = sqlc.arg(shop)::bigint and l.product_id is not null and (s.listed_at >= sqlc.arg(since)::timestamptz and s.listed_at < sqlc.arg(until)::timestamptz or s.created_at >= sqlc.arg(since)::timestamptz and s.created_at < sqlc.arg(until)::timestamptz)
  and (sqlc.narg(only_of)::bigint is null or s.seller_id = sqlc.narg(only_of)::bigint);

-- name: SumAsked :many
-- Of the bills of the same days with one of these products, by who sold them: of how many the bill says that nothing or only a part was asked, or nobody knows, as in BillLines. Never what.
-- One whose only such goods may be what the server does not know as a product counts too, and then nobody knows whether anything had to be asked.
select s.seller_id, count(*) as bills, count(*) filter (where a.asked = 'none') as none_asked, count(*) filter (where a.asked = 'some') as some_asked, count(*) filter (where a.asked not in ('all', 'some', 'none')) as unknown
from sale.sale s cross join lateral (select bool_or(l.product_id is not null) as is_known from sale.sale_line l where l.shop_id = s.shop_id and l.sale_id = s.id and (l.product_id is null or l.product_id = any (sqlc.arg(products)::bigint[]))) i
  cross join lateral (select case when exists (select from sale.sale_check c where c.shop_id = s.shop_id and c.sale_id = s.id and c.why in ('gates_unreadable', 'rules_other')) or not i.is_known then '' else coalesce((case when strpos(s.content::text, '\u0000') > 0 then regexp_replace(s.content::text, '(?<!\\)((?:\\\\)*)\\u0000', '\1\\ufffd', 'g')::json else s.content end) -> 'checked' ->> 'asked', '') end as asked) a
where s.shop_id = sqlc.arg(shop)::bigint and i.is_known is not null
  and (s.listed_at >= sqlc.arg(since)::timestamptz and s.listed_at < sqlc.arg(until)::timestamptz or s.created_at >= sqlc.arg(since)::timestamptz and s.created_at < sqlc.arg(until)::timestamptz)
  and (sqlc.narg(only_of)::bigint is null or s.seller_id = sqlc.narg(only_of)::bigint)
group by 1 order by 3 desc, 2 desc, 1;

-- name: ShiftsByProgram :many
-- Those that the program opened with the first bill, and not after a cut, which were opened or came from since to until, the last to come first. id: as in ListShifts. is_counted: as madeShift.counted. total: of all of them.
select (select min(f.id) from sale.shift_event f where f.shop_id = o.shop_id and f.device_id = o.device_id and f.shift_id = o.shift_id and f.why is null)::bigint as id, o.device_id, o.staff_id, o.happened_at, o.created_at, count(*) over () as total,
  exists (select from sale.shift_event c where c.shop_id = o.shop_id and c.device_id = o.device_id and c.shift_id = o.shift_id and c.kind = 'count' and c.why is null and c.series is not distinct from o.series and c.device_seq > o.device_seq
    and not exists (select from sale.shift_event e where e.shop_id = o.shop_id and e.device_id = o.device_id and e.shift_id = o.shift_id and e.kind in ('close', 'cut') and e.why is null and e.series is not distinct from o.series and e.device_seq > o.device_seq and e.device_seq < c.device_seq)) as is_counted
from sale.shift_event o where o.shop_id = sqlc.arg(shop)::bigint and o.kind = 'open' and o.why is null and o.is_by_program and o.cut_at is null
  and (o.happened_at >= sqlc.arg(since)::timestamptz and o.happened_at < sqlc.arg(until)::timestamptz or o.created_at >= sqlc.arg(since)::timestamptz and o.created_at < sqlc.arg(until)::timestamptz)
  and (sqlc.narg(only_of)::bigint is null or o.staff_id = sqlc.narg(only_of)::bigint)
  and not exists (select from sale.shift_event f where f.shop_id = o.shop_id and f.device_id = o.device_id and f.shift_id = o.shift_id and f.kind = 'open' and f.why is null and f.id < o.id)
order by o.created_at desc, o.id desc limit sqlc.arg(most)::integer;

-- name: AddOther :exec
insert into sale.sale_other (sale_id, content, parties, has_all_parties, content_hash) values (sqlc.arg(sale), sqlc.arg(content), sqlc.arg(parties), sqlc.arg(has_all_parties), sha256(convert_to(sqlc.arg(content)::json::text, 'UTF8'))) on conflict do nothing;

-- name: LineCosts :many
-- What the lots of each line of these bills cost when it was sold, in satang. taken: how many came from lots, and known: from those with a cost. Only for CostsNow.
select l.sale_id, l.id, l.qty_base, coalesce(sum(t.qty_base), 0)::integer as taken, coalesce(sum(t.qty_base) filter (where t.unit_cost is not null), 0)::integer as known,
  coalesce(trim_scale(sum(t.qty_base * t.unit_cost))::text, '0')::text as cost
from sale.sale_line l left join sale.sale_line_lot t on t.shop_id = l.shop_id and t.line_id = l.id
where l.shop_id = sqlc.arg(shop)::bigint and l.sale_id = any (sqlc.arg(sales)::bigint[]) group by l.shop_id, l.id order by l.sale_id, l.position;

-- name: ListChecks :many
-- Line 0: the whole bill. Not what is about a return of it.
select coalesce(l.position, 0)::integer as line, c.why from sale.sale_check c left join sale.sale_line l on l.shop_id = c.shop_id and l.id = c.line_id
where c.shop_id = sqlc.arg(shop)::bigint and c.sale_id = sqlc.arg(sale) and c.return_id is null order by c.id;

-- name: AddSent :exec
-- Sent again it is there already. With a body it is something that people have to look at. An earlier version said other_fields of everything
-- that is other_content now, and that is there already too, or what somebody closed would wait again.
insert into sale.sale_sent (series, device_seq, event_id, why, body, parties, has_all_parties)
select sqlc.narg(series), sqlc.narg(seq), sqlc.narg(event), sqlc.narg(why), sqlc.narg(body), sqlc.arg(parties)::bigint[], sqlc.arg(has_all_parties)::boolean
where sqlc.narg(why)::text is distinct from 'other_content' or not exists (select from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and t.device_id = sqlc.arg(device)::bigint
  and t.event_id = sqlc.narg(event) and t.why = 'other_fields' and t.body = sqlc.narg(body)) on conflict do nothing;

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
  (exists (select from sale.sale_sent t where t.shop_id = s.shop_id and t.device_id = sqlc.arg(device) and coalesce(t.series, '') = coalesce(sqlc.narg(series)::text, '') and t.device_seq = sqlc.narg(seq)::bigint and t.event_id is distinct from s.event_id)
    or exists (select from sale.sale_return r where r.shop_id = s.shop_id and r.device_id = sqlc.arg(device) and r.series = sqlc.narg(series)::text and r.device_seq = sqlc.narg(seq)::bigint))::boolean as is_seq_used,
  (select g.created_at from sale.bill_series g where g.shop_id = s.shop_id and g.device_id = sqlc.arg(device) and g.name = sqlc.narg(series)::text)::timestamptz as series_given,
  (select t.body from sale.sale_sent t where t.shop_id = s.shop_id and t.event_id = s.event_id and t.why = 'unknown_fields' order by t.id limit 1) as first
from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.id = sqlc.arg(sale);

-- name: NumberSoldBefore :one
-- The number of the last bill before seq in the series that the device sold before a time, or 0.
select coalesce((select t.device_seq from sale.sale_sent t join sale.sale b on b.shop_id = t.shop_id and b.event_id = t.event_id and b.device_id = t.device_id
  where t.shop_id = sqlc.arg(shop)::bigint and t.device_id = sqlc.arg(device) and t.series = sqlc.arg(series)::text and t.device_seq < sqlc.arg(seq)::bigint and b.sold_at < sqlc.arg(at)
  order by t.device_seq desc limit 1), 0)::bigint as seq;

-- name: LacksNumbers :one
-- Whether the server has nothing of a number between these two of a series. others: those that something else than sale used. An event of a shift that
-- nobody could read does not count: it may have been anything.
select sqlc.arg(until)::bigint - sqlc.arg(after)::bigint - 1 > (select count(distinct x.n) from (
  select t.device_seq as n from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and t.device_id = sqlc.arg(device) and t.series = sqlc.arg(series)::text and t.device_seq > sqlc.arg(after)::bigint and t.device_seq < sqlc.arg(until)::bigint
  union all select e.device_seq from sale.shift_event e where e.shop_id = sqlc.arg(shop)::bigint and e.device_id = sqlc.arg(device) and e.why is null and e.series = sqlc.arg(series)::text and e.device_seq > sqlc.arg(after)::bigint and e.device_seq < sqlc.arg(until)::bigint
  union all select r.device_seq from sale.sale_return r where r.shop_id = sqlc.arg(shop)::bigint and r.device_id = sqlc.arg(device) and r.series = sqlc.arg(series)::text and r.device_seq > sqlc.arg(after)::bigint and r.device_seq < sqlc.arg(until)::bigint
  union all select unnest(sqlc.arg(others)::bigint[])) x) as is_so;

-- name: IsNumberGood :one
-- After LockDevice. Whether this is the last series that the device got, and no other thing of it has this number.
select (coalesce((select g.name from sale.bill_series g where g.shop_id = sqlc.arg(shop)::bigint and g.device_id = sqlc.arg(device) order by g.id desc limit 1) = sqlc.arg(series)::text, false)
  and not exists (select from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and t.device_id = sqlc.arg(device) and t.series = sqlc.arg(series)::text and t.device_seq = sqlc.arg(seq)::bigint and t.event_id is distinct from sqlc.arg(event))
  and not exists (select from sale.sale_return r where r.shop_id = sqlc.arg(shop)::bigint and r.device_id = sqlc.arg(device) and r.series = sqlc.arg(series)::text and r.device_seq = sqlc.arg(seq)::bigint))::boolean as is_so;

-- name: IsOfShift :one
select exists (select from sale.shift_event e where e.shop_id = sqlc.arg(shop)::bigint and e.device_id = sqlc.arg(device) and e.series = sqlc.arg(series)::text and e.device_seq = sqlc.arg(seq)::bigint)::boolean as is_so;

-- name: LastSeries :one
-- And how many it got.
select g.name, count(*) over () as n from sale.bill_series g where g.shop_id = sqlc.arg(shop)::bigint and g.device_id = sqlc.arg(device) order by g.id desc limit 1;

-- name: CountKept :one
-- What the server holds of a device for people to look at, apart from its bills and what they closed. Not what came with a bill that is recorded:
-- a device with a newer program would soon have too much of it. Nor what came again and is a return now, here and in all that follows.
select ((select count(*) from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and t.device_id = sqlc.arg(device) and t.why <> 'unknown_fields'
    and not exists (select from sale.queue_closed d where d.shop_id = t.shop_id and d.sent_id = t.id) and not exists (select from sale.sale_return r where r.shop_id = t.shop_id and r.event_id = t.event_id and r.content = t.body))
  + (select count(*) from sale.sale_other o where o.shop_id = sqlc.arg(shop)::bigint and o.device_id = sqlc.arg(device)
    and not exists (select from sale.queue_closed d where d.shop_id = o.shop_id and d.other_id = o.id)))::bigint as kept;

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
    union all select substring(t.series from '^' || sqlc.arg(code)::text || '([0-9]{0,4})$') from (select r.shop_id, r.device_id, r.series from sale.sale_sent r union all select r.shop_id, r.device_id, r.series from sale.sale_return r) t where t.shop_id = sqlc.arg(shop)::bigint and t.device_id = sqlc.arg(device)) b
  where b.n is not null and greatest(nullif(b.n, '')::integer, 1) <= (select n from far))
select (exists (select from used where n = sqlc.arg(held)::integer) or sqlc.arg(held)::integer > (select n from far))::boolean as is_used,
  (select 1 + greatest(max(n), max(n) filter (where is_before) + 10) from used)::integer as next,
  coalesce((select ceil(extract(epoch from g.created_at + interval '24 hours' - now()) / 3600) from sale.bill_series g where g.shop_id = sqlc.arg(shop)::bigint and g.device_id = sqlc.arg(device)
    and g.created_at > now() - interval '24 hours' order by g.created_at desc offset sqlc.arg(most)::integer - 1 limit 1), 0)::integer as hours;

-- name: AddSeries :exec
insert into sale.bill_series (n, name, store, epoch) values (sqlc.arg(n), sqlc.arg(name), sqlc.arg(store), sqlc.narg(epoch));

-- name: ListQueue :many
-- What people have to look at, one row for each bill, and for each event that is no bill yet: sent is then the first that came with it, and
-- bill is 0. What waits only for 'short' is not here: each such line has a backorder, which the stock tells of (BIL-01/S290). since is when the first other thing of it came that nobody closed, and key is its event. Neither changes while it waits, also when it
-- becomes a bill, so a page goes on after them whatever came meanwhile. things counts all that ever came, closed too: no row of them ever
-- goes, so it is another number whenever there is more, whichever id or time that has. closing: the last that was about any of them, or 0.
-- hidden: the reasons that the reader may not know of. Everything here is as if they were not there. seller: only what this person sold.
select coalesce(t.bill_id, 0)::bigint as bill, (case when t.bill_id is null then min(t.sent_id) else 0 end)::bigint as sent, t.entry as key,
  (min(t.created_at) filter (where t.closing_id is null and t.why <> 'short'))::timestamptz as since, count(*) as things, coalesce(max(t.closing_id), 0)::bigint as closing
from sale.queue_thing t
where t.shop_id = sqlc.arg(shop)::bigint and t.why <> all (sqlc.arg(hidden)::text[]) and (sqlc.narg(seller)::bigint is null or t.seller_id = sqlc.narg(seller)::bigint)
group by t.bill_id, t.entry
having bool_or(t.closing_id is null and t.why <> 'short') and (sqlc.narg(before)::timestamptz is null or (min(t.created_at) filter (where t.closing_id is null and t.why <> 'short'), t.entry) < (sqlc.narg(before)::timestamptz, sqlc.arg(before_key)::text))
order by since desc, key desc limit sqlc.arg(most)::integer;

-- name: CountQueue :one
-- How many rows ListQueue has on all pages together.
select count(*) from (select from sale.queue_thing t
  where t.shop_id = sqlc.arg(shop)::bigint and t.why <> all (sqlc.arg(hidden)::text[]) and (sqlc.narg(seller)::bigint is null or t.seller_id = sqlc.narg(seller)::bigint) and t.closing_id is null and t.why <> 'short'
  group by t.bill_id, t.entry) w;

-- name: QueueBills :many
-- series: that of what recorded the bill. An empty text: it did not say one.
select s.id, s.bill_no, s.sold_at, s.created_at, s.device_id, s.seller_id, s.total, p.total as server_total,
  coalesce((select t.series from sale.sale_sent t where t.shop_id = s.shop_id and t.event_id = s.event_id and t.device_id = s.device_id and coalesce(t.why, 'unknown_fields') = 'unknown_fields' order by t.id limit 1), '')::text as series
from sale.sale s left join sale.sale_priced p on p.shop_id = s.shop_id and p.sale_id = s.id and p.line_id is null
where s.shop_id = sqlc.arg(shop)::bigint and s.id = any (sqlc.arg(bills)::bigint[]);

-- name: QueueReasonCounts :many
-- Every reason of a bill that nobody closed, once, with how many lines have it. of_bill: the whole bill has it.
select c.sale_id, c.why, count(distinct c.line_id) as lines, bool_or(c.line_id is null)::boolean as of_bill
from sale.sale_check c where c.shop_id = sqlc.arg(shop)::bigint and c.sale_id = any (sqlc.arg(bills)::bigint[]) and c.why <> all (sqlc.arg(hidden)::text[])
  and not exists (select from sale.queue_closed d where d.shop_id = c.shop_id and d.check_id = c.id) group by c.sale_id, c.why order by min(c.id);

-- name: QueueChecks :many
-- Each of them, with its line when it is about one. A bill may have thousands, so of each only some lines, those with the reason that the
-- fewest lines have first. line_count is how many have one. Hidden reasons count for none of this.
with waits as materialized (
  select c.id, c.sale_id, c.line_id, c.why, c.return_id, c.qty from sale.sale_check c where c.shop_id = sqlc.arg(shop)::bigint and c.sale_id = any (sqlc.arg(bills)::bigint[]) and c.why <> all (sqlc.arg(hidden)::text[])
    and not exists (select from sale.queue_closed d where d.shop_id = c.shop_id and d.check_id = c.id)),
kinds as (select w.sale_id, w.why, count(distinct w.line_id) as lines from waits w group by w.sale_id, w.why),
ranked as (
  select w.sale_id, w.line_id, row_number() over (partition by w.sale_id order by min(k.lines), w.line_id) as nth, count(*) over (partition by w.sale_id) as line_count
  from waits w join kinds k on k.sale_id = w.sale_id and k.why = w.why where w.line_id is not null group by w.sale_id, w.line_id)
select w.sale_id, w.why, l.position, l.printed_name, l.unit_name, l.qty, l.total, l.discount, p.total as server_total, p.discount as server_discount, coalesce(r.line_count, 0)::bigint as line_count, b.return_no, w.qty as return_qty,
  (select case when b.id is null or b.amount is distinct from 0 and count(*) = 0 or bool_or(m.method is null or m.method = 'cash' and m.amount is null) then -1 else coalesce(sum(m.amount) filter (where m.method = 'cash'), 0) end
    from sale.sale_return_payment m where m.shop_id = sqlc.arg(shop)::bigint and m.return_id = b.id)::bigint as return_cash -- -1: not known
from waits w left join ranked r on r.line_id = w.line_id left join sale.sale_return b on b.shop_id = sqlc.arg(shop)::bigint and b.id = w.return_id left join sale.sale_line l on l.shop_id = sqlc.arg(shop)::bigint and l.id = w.line_id
  left join sale.sale_priced p on p.shop_id = l.shop_id and p.sale_id = l.sale_id and p.line_id = l.id
where w.line_id is null or r.nth <= sqlc.arg(most)::integer order by w.id;

-- name: QueueKept :many
-- What came and is not the bill, and nobody closed, the newest first, under the bill or sent of ListQueue. What differs in fields that a Bill has and in others is in both
-- tables from one transaction, and here once. body: only up to most_read bytes. A copy of a return that was recorded
-- after it came is return_other whatever kept it, so that nobody records it once more. parties: as they were when it came, without the numbers that stood for somebody else then.
with kept as (
  select coalesce(b.id, 0) as bill, case when b.id is null then coalesce((select min(f.id) from sale.sale_sent f where f.shop_id = t.shop_id and f.event_id = t.event_id and f.why is not null
      and (exists (select from sale.queue_closed d where d.shop_id = f.shop_id and d.sent_id = f.id) or not exists (select from sale.sale_return r where r.shop_id = f.shop_id and r.event_id = f.event_id and r.content = f.body))), t.id) else 0 end as sent,
    case when exists (select from sale.sale_other o where o.shop_id = t.shop_id and o.sale_id = b.id and o.device_id = t.device_id and o.created_at = t.created_at) then 'other_content'
      when t.why like 'return\_%' and exists (select from sale.sale_return r where r.shop_id = t.shop_id and r.event_id = t.event_id) then 'return_other' else t.why end as why,
    t.created_at, t.device_id, coalesce(t.series, '') as series, t.device_seq, t.body, t.parties
  from sale.sale_sent t left join sale.sale b on b.shop_id = t.shop_id and b.event_id = t.event_id where t.shop_id = sqlc.arg(shop)::bigint and t.why <> 'unknown_fields'
    and not exists (select from sale.queue_closed d where d.shop_id = t.shop_id and d.sent_id = t.id) and not exists (select from sale.sale_return r where r.shop_id = t.shop_id and r.event_id = t.event_id and r.content = t.body)
  union all select o.sale_id, 0, 'other_content', o.created_at, o.device_id, '', null, convert_to(o.content::text, 'UTF8'), o.parties from sale.sale_other o join sale.sale b on b.shop_id = o.shop_id and b.id = o.sale_id
  where o.shop_id = sqlc.arg(shop)::bigint and not exists (select from sale.queue_closed d where d.shop_id = o.shop_id and d.other_id = o.id) and not exists (select from sale.sale_sent t where t.shop_id = o.shop_id and t.event_id = b.event_id and t.device_id = o.device_id and t.created_at = o.created_at and t.why in ('other_fields', 'other_content')))
select k.bill::bigint as bill, k.sent::bigint as sent, k.why::text as why, k.created_at, k.device_id, k.series::text as series, k.device_seq, octet_length(k.body)::bigint as bytes, k.parties::bigint[] as parties,
  case when octet_length(k.body) <= sqlc.arg(most_read)::integer then k.body end::bytea as body
from kept k where k.bill = any (sqlc.arg(bills)::bigint[]) or k.sent = any (sqlc.arg(sents)::bigint[]) order by k.created_at desc, k.bill, k.sent;

-- name: QueueClosings :many
select c.id, c.reason, c.is_by_party, c.created_at, c.created_by from sale.queue_closing c where c.shop_id = sqlc.arg(shop)::bigint and c.id = any (sqlc.arg(closings)::bigint[]);

-- name: ListClosings :many
-- One page of what people closed, the last first. before: the last of the page before. party: yes, no or unknown, or empty for all. whys: as the queue said them, so what differs in fields of both
-- kinds is there once. bill: 0 when it is none, and body then is what came first of what was closed, up to most_read bytes.
with page as materialized (
  select c.id, c.reason, c.is_by_party, c.created_at, c.created_by from sale.queue_closing c
  where c.shop_id = sqlc.arg(shop)::bigint and (sqlc.narg(before)::bigint is null or c.id < sqlc.narg(before)::bigint)
    and (sqlc.arg(party)::text = '' or case when c.is_by_party then 'yes' when not c.is_by_party then 'no' else 'unknown' end = sqlc.arg(party)::text)
  order by c.id desc limit sqlc.arg(most)::integer)
select p.id, p.reason, p.is_by_party, p.created_at, p.created_by, coalesce(t.bill, 0)::bigint as bill, coalesce(s.bill_no, '')::text as bill_no, coalesce(t.whys, '{}')::text[] as whys, k.body
from page p cross join lateral (
  select max(q.bill_id) as bill, min(q.sent_id) as sent, array_agg(distinct q.why) filter (where q.why <> 'other_fields' or not exists (
    select from sale.sale_other o where o.shop_id = q.shop_id and o.sale_id = q.bill_id and o.created_at = q.created_at)) as whys
  from sale.queue_thing q where q.shop_id = sqlc.arg(shop)::bigint and q.closing_id = p.id) t
left join sale.sale s on s.shop_id = sqlc.arg(shop)::bigint and s.id = t.bill
left join sale.sale_sent k on k.shop_id = sqlc.arg(shop)::bigint and k.id = t.sent and t.bill is null and octet_length(k.body) <= sqlc.arg(most_read)::integer
order by p.id desc;

-- name: LockEntry :exec
-- One person at a time closes it, until the transaction ends. Nobody who sends a bill waits for this.
select pg_advisory_xact_lock(hashtextextended('sale.queue ' || sqlc.arg(shop)::bigint || ' ' || sqlc.arg(entry)::text, 0));

-- name: EntryThings :many
-- All that ever came of one entry, without what is hidden. The one that asks closes only what is in this answer: what came after it waits.
select coalesce(t.bill_id, 0)::bigint as bill, t.why, coalesce(t.check_id, 0)::bigint as check_id, coalesce(t.other_id, 0)::bigint as other_id, coalesce(t.sent_id, 0)::bigint as sent_id, coalesce(t.closing_id, 0)::bigint as closing
from sale.queue_thing t where t.shop_id = sqlc.arg(shop)::bigint and t.entry = sqlc.arg(entry) and t.why <> all (sqlc.arg(hidden)::text[]);

-- name: EntryParties :many
-- By every text that the server has of one entry, closed or not, and each return that a device made alone. bill: 0 when there is none.
select s.parties, s.has_all_parties from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.id = sqlc.arg(bill)
union all select o.parties, o.has_all_parties from sale.sale_other o where o.shop_id = sqlc.arg(shop)::bigint and o.sale_id = sqlc.arg(bill)
union all select t.parties, t.has_all_parties from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and coalesce(t.event_id::text, t.id::text) = sqlc.arg(entry)::text and t.body is not null
union all select array_remove(r.used_by || r.returned_by, null), r.returned_by is not null and not r.is_unproven from sale.sale_return r where r.shop_id = sqlc.arg(shop)::bigint and r.sale_id = sqlc.arg(bill) and r.content is not null;

-- name: AddClosing :one
insert into sale.queue_closing (entry, reason, is_by_party) values (sqlc.arg(entry), sqlc.arg(reason), sqlc.narg(is_by_party)) returning id;

-- name: AddClosed :exec
-- Three lists of one length, and of each place one is not 0.
insert into sale.queue_closed (closing_id, check_id, other_id, sent_id) select sqlc.arg(closing)::bigint, nullif((sqlc.arg(checks)::bigint[])[i], 0), nullif((sqlc.arg(others)::bigint[])[i], 0), nullif((sqlc.arg(sents)::bigint[])[i], 0)
from generate_subscripts(sqlc.arg(checks)::bigint[], 1) i;

-- name: CountEntries :many
-- How many entries of ListQueue wait, for each set of people who are its parties by EntryParties, and whether only the reason costs waits, or 'short' with it.
with waits as materialized (
  select t.entry, coalesce(t.bill_id, 0) as bill, bool_and(t.why in (sqlc.arg(costs)::text, 'short')) as only_costs
  from sale.queue_thing t where t.shop_id = sqlc.arg(shop)::bigint and t.why <> all (sqlc.arg(hidden)::text[]) and t.closing_id is null group by t.bill_id, t.entry having bool_or(t.why <> 'short')),
said as (
  select w.entry, unnest(s.parties) as staff from waits w join sale.sale s on s.shop_id = sqlc.arg(shop)::bigint and s.id = w.bill
  union select w.entry, unnest(o.parties) from waits w join sale.sale_other o on o.shop_id = sqlc.arg(shop)::bigint and o.sale_id = w.bill
  union select w.entry, unnest(t.parties) from waits w join sale.sale_sent t on t.shop_id = sqlc.arg(shop)::bigint and coalesce(t.event_id::text, t.id::text) = w.entry and t.body is not null
  union select w.entry, unnest(array_remove(r.used_by || r.returned_by, null)) from waits w join sale.sale_return r on r.shop_id = sqlc.arg(shop)::bigint and r.sale_id = w.bill)
select e.parties::bigint[] as parties, e.only_costs::boolean as only_costs, count(*) as entries from (
  select w.only_costs, coalesce(array_agg(p.staff order by p.staff) filter (where p.staff is not null), '{}') as parties
  from waits w left join said p on p.entry = w.entry group by w.entry, w.only_costs) e
group by e.parties, e.only_costs;

-- name: ListBills :many
-- One page of bills, the newest first, or one of them. Null: not asked. printed: a part of a name in the bill. only_of: who may see no other bill than those that they sold.
-- hidden: as in ListQueue. methods: each way to pay once, in the order of the bill. An empty text: not known, as with series.
select s.id, s.bill_no, s.listed_at, s.sold_at, s.created_at, s.device_id, s.seller_id, s.total, p.total as server_total, s.rounding,
  coalesce((select t.series from sale.sale_sent t where t.shop_id = s.shop_id and t.event_id = s.event_id and t.device_id = s.device_id and coalesce(t.why, 'unknown_fields') = 'unknown_fields' order by t.id limit 1), '')::text as series,
  (select count(*) from sale.sale_line l where l.shop_id = s.shop_id and l.sale_id = s.id) as items,
  array(select coalesce(m.method, '') from sale.sale_payment m where m.shop_id = s.shop_id and m.sale_id = s.id group by m.method order by min(m.id))::text[] as methods,
  coalesce((select true from sale.queue_thing t where t.shop_id = s.shop_id and t.bill_id = s.id and t.closing_id is null and t.why <> 'short' and t.why <> all (sqlc.arg(hidden)::text[]) limit 1), false)::boolean as is_waiting, -- exists would read all that came
  coalesce((select true from sale.sale_check c where c.shop_id = s.shop_id and c.sale_id = s.id and c.why = 'short' and not exists (select from sale.queue_closed d where d.shop_id = c.shop_id and d.check_id = c.id) limit 1), false)::boolean as is_short
from sale.sale s left join sale.sale_priced p on p.shop_id = s.shop_id and p.sale_id = s.id and p.line_id is null
where s.shop_id = sqlc.arg(shop)::bigint and s.listed_at >= sqlc.arg(since)::timestamptz and s.listed_at < sqlc.arg(until)::timestamptz
  and (sqlc.narg(only_of)::bigint is null or s.seller_id = sqlc.narg(only_of)::bigint)
  and (sqlc.narg(bill)::bigint is null or s.id = sqlc.narg(bill)::bigint)
  and (sqlc.narg(seller)::bigint is null or s.seller_id = sqlc.narg(seller)::bigint)
  and (sqlc.narg(device)::bigint is null or s.device_id = sqlc.narg(device)::bigint)
  and (sqlc.narg(no)::text is null or starts_with(s.no_key, reverse(upper(sqlc.narg(no)::text))))
  and (sqlc.narg(printed)::text is null or exists (select from sale.sale_line l where l.shop_id = s.shop_id and l.sale_id = s.id and strpos(lower(l.printed_name), lower(sqlc.narg(printed)::text)) > 0))
  and (sqlc.narg(products)::bigint[] is null or exists (select from sale.sale_line l where l.shop_id = s.shop_id and l.sale_id = s.id and l.product_id = any (sqlc.narg(products)::bigint[])))
  and (sqlc.narg(method)::text is null or exists (select from sale.sale_payment m where m.shop_id = s.shop_id and m.sale_id = s.id and m.method = sqlc.narg(method)::text))
  and (sqlc.narg(waiting)::boolean is null or sqlc.narg(waiting)::boolean = exists (select from sale.queue_thing t where t.shop_id = s.shop_id and t.bill_id = s.id and t.closing_id is null and t.why <> 'short' and t.why <> all (sqlc.arg(hidden)::text[])))
  and (sqlc.narg(before)::timestamptz is null or (s.listed_at, s.id) < (sqlc.narg(before)::timestamptz, sqlc.arg(before_id)::bigint))
order by s.listed_at desc, s.id desc limit sqlc.arg(most)::integer;

-- name: BillLines :many
-- content: that of the bill, with the first line only. is_doubted: what it says that the terminal looked at was not believed. is_other_class: the product was no drug of the class that the bill says, also once nobody has to look at that any more.
select l.id, l.position, l.product_id, l.printed_name, l.unit_name, l.factor, l.qty, l.qty_base, l.total, l.discount, p.total as server_total, p.discount as server_discount, s.created_at, s.parties, coalesce(case when l.position = 1 then s.content end, 'null')::json as content,
  exists (select from sale.sale_check c where c.shop_id = l.shop_id and c.sale_id = l.sale_id and c.why in ('gates_unreadable', 'rules_other')) as is_doubted,
  exists (select from sale.sale_check c where c.shop_id = l.shop_id and c.sale_id = l.sale_id and c.line_id = l.id and c.why = 'new_class_differs') as is_other_class
from sale.sale_line l join sale.sale s on s.shop_id = l.shop_id and s.id = l.sale_id left join sale.sale_priced p on p.shop_id = l.shop_id and p.sale_id = l.sale_id and p.line_id = l.id
where l.shop_id = sqlc.arg(shop)::bigint and l.sale_id = sqlc.arg(sale) order by l.position;

-- name: BillPayments :many
-- Without the reference, which may tell of a customer.
select m.method, m.channel, m.amount, m.tendered, m.change, m.confirmed_by from sale.sale_payment m where m.shop_id = sqlc.arg(shop)::bigint and m.sale_id = sqlc.arg(sale) order by m.id;

-- name: BillReasons :many
-- Why the bill waits, each reason once. No line: the whole bill, and first.
select l.position, t.why::text as why from sale.queue_thing t left join sale.sale_check c on c.shop_id = t.shop_id and c.id = t.check_id
  left join sale.sale_line l on l.shop_id = c.shop_id and l.id = c.line_id
where t.shop_id = sqlc.arg(shop)::bigint and t.bill_id = sqlc.arg(sale)::bigint and t.closing_id is null and t.why <> all (sqlc.arg(hidden)::text[]) group by l.position, t.why order by 1 nulls first, min(t.check_id), 2;

-- name: ShortLines :many
select c.line_id::bigint as line from sale.sale_check c where c.shop_id = sqlc.arg(shop)::bigint and c.sale_id = sqlc.arg(sale)::bigint and c.why = 'short' and c.line_id is not null order by c.line_id;

-- name: LockReturns :exec
-- One return of a bill at a time, until the transaction ends. The bill itself cannot be locked: nobody may change it.
select pg_advisory_xact_lock(hashtextextended('sale.return ' || sqlc.arg(shop)::bigint || ' ' || sqlc.arg(sale)::bigint, 0));

-- name: FindReturn :one
select r.id, r.sale_id, r.return_no, r.content_hash, r.amount, r.created_at from sale.sale_return r where r.shop_id = sqlc.arg(shop)::bigint and r.event_id = sqlc.arg(event);

-- name: IsUnused :one
-- After LockDevice. Whether the device said that the return with this event, or this number, is none (PAY-03/S145).
select exists (select from sale.shift_event e where e.shop_id = sqlc.arg(shop)::bigint and e.device_id = sqlc.arg(device) and e.kind = 'unused' and e.why is null
  and (e.event_id = sqlc.arg(event) or e.series = sqlc.narg(series)::text and e.device_seq = sqlc.narg(seq)::bigint));

-- name: AddReturn :one
-- n: one more than BillReturns gave after LockReturns, before the lines were read. No row: this shop has a return of another bill with this event.
insert into sale.sale_return (sale_id, n, return_no, event_id, content_hash, reason, amount, is_void, series, device_seq, content, happened_at, returned_by, used_by, is_unproven)
select s.id, sqlc.arg(n)::bigint, 'RF-' || coalesce(nullif(s.bill_no, ''), s.id::text) || '-' || sqlc.arg(n)::bigint, sqlc.arg(event), sqlc.arg(content_hash), sqlc.narg(reason), sqlc.arg(amount), sqlc.arg(is_void), sqlc.narg(series), sqlc.narg(seq)::bigint, sqlc.narg(content), sqlc.narg(happened_at), sqlc.narg(returned_by), coalesce(sqlc.arg(used_by)::bigint[], '{}'), sqlc.arg(is_unproven)
from sale.sale s
where s.shop_id = sqlc.arg(shop)::bigint and s.id = sqlc.arg(sale)
on conflict (shop_id, event_id) do nothing returning id, return_no, created_at;

-- name: AddReturnLine :one
insert into sale.sale_return_line (return_id, line_id, lot_id, qty_base, condition, amount)
values (sqlc.arg(return), sqlc.arg(line), nullif(sqlc.arg(lot)::bigint, 0), sqlc.arg(qty), sqlc.arg(condition), sqlc.narg(amount)) returning id;

-- name: AddReturnPayment :exec
insert into sale.sale_return_payment (return_id, method, channel, amount) values (sqlc.arg(return), sqlc.arg(method), sqlc.narg(channel), sqlc.arg(amount));

-- name: BillReturns :many
-- staff_id: who gave the money. at: when. Null: nobody knows.
select r.id, r.return_no, r.reason, r.amount, r.is_void, r.device_id, r.created_at, (case when r.content is null then r.created_at else r.happened_at end)::timestamptz as at, coalesce(r.created_by, r.returned_by) as staff_id from sale.sale_return r
where r.shop_id = sqlc.arg(shop)::bigint and r.sale_id = sqlc.arg(sale) order by r.n;

-- name: BillToReturn :one
-- The bill with this event, for a device that says what came back of it. id 0: none is recorded. has_come: something came under its event.
select coalesce(max(s.id), 0)::bigint as id, coalesce(bool_or(s.device_id = sqlc.arg(device)), false)::boolean as is_own, max(s.sold_at)::timestamptz as sold_at,
  exists (select from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and t.event_id = sqlc.arg(event)) as has_come
from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.event_id = sqlc.arg(event);

-- name: AddReturnChecks :exec
-- As AddChecks, with how many of the line each is about. 0: that says nothing.
insert into sale.sale_check (sale_id, return_id, line_id, why, qty) select sqlc.arg(sale)::bigint, sqlc.arg(return)::bigint, nullif((sqlc.arg(lines)::bigint[])[i], 0), (sqlc.arg(whys)::text[])[i], nullif((sqlc.arg(qtys)::integer[])[i], 0)
from generate_subscripts(sqlc.arg(lines)::bigint[], 1) i order by i;

-- name: ReturnedToLots :many
-- How many of each of these lines came back into these lots. Devices that had no server may have taken back more than a line ever had, so the sum is cut to what the column of a line holds.
select t.line_id, t.lot_id::bigint as lot_id, least(sum(t.qty_base), 2147483647)::integer as qty from sale.sale_return_line t where t.shop_id = sqlc.arg(shop)::bigint and t.line_id = any (sqlc.arg(lines)::bigint[]) and t.lot_id = any (sqlc.arg(lots)::bigint[]) group by t.line_id, t.lot_id;

-- name: ReturnedWithoutLot :many
-- What came back of each line while its device had no server, and had no lot then, so it is in no line of a return.
select l.position, sum(c.qty)::integer as qty from sale.sale_check c join sale.sale_line l on l.shop_id = c.shop_id and l.id = c.line_id
where c.shop_id = sqlc.arg(shop)::bigint and c.sale_id = sqlc.arg(sale) and c.why = sqlc.arg(why) and c.return_id is not null group by l.position;

-- name: BillReturnLines :many
-- lot_id 0: it never had one.
select t.return_id, l.position, coalesce(t.lot_id, 0)::bigint as lot_id, t.qty_base, t.condition, t.amount from sale.sale_return r join sale.sale_return_line t on t.shop_id = r.shop_id and t.return_id = r.id
  join sale.sale_line l on l.shop_id = t.shop_id and l.id = t.line_id
where r.shop_id = sqlc.arg(shop)::bigint and r.sale_id = sqlc.arg(sale) order by t.id;

-- name: ReturnsOfLines :many
-- The bill and the return of each of these lines. only_of: as in ListBills. The reason is empty for who may not see it, and an empty number of a bill is not known.
select t.id, t.condition, r.return_no, r.sale_id, coalesce(s.bill_no, '')::text as bill_no, case when sqlc.arg(sees_reason)::boolean then coalesce(r.reason, '') else '' end::text as reason, (sqlc.arg(sees_reason)::boolean and r.reason is null)::boolean as is_reason_unknown
from sale.sale_return_line t join sale.sale_return r on r.shop_id = t.shop_id and r.id = t.return_id join sale.sale s on s.shop_id = r.shop_id and s.id = r.sale_id
where t.shop_id = sqlc.arg(shop)::bigint and t.id = any (sqlc.arg(lines)::bigint[]) and (sqlc.narg(only_of)::bigint is null or s.seller_id = sqlc.narg(only_of)::bigint);

-- name: BillsOfLines :many
-- The bill of each of these lines. only_of: as in ListBills. An empty number of a bill is not known.
select l.id, s.id as sale_id, coalesce(s.bill_no, '')::text as bill_no from sale.sale_line l join sale.sale s on s.shop_id = l.shop_id and s.id = l.sale_id
where l.shop_id = sqlc.arg(shop)::bigint and l.id = any (sqlc.arg(lines)::bigint[]) and (sqlc.narg(only_of)::bigint is null or s.seller_id = sqlc.narg(only_of)::bigint);

-- name: BillReturnPayments :many
select p.return_id, p.method, p.channel, p.amount from sale.sale_return r join sale.sale_return_payment p on p.shop_id = r.shop_id and p.return_id = r.id
where r.shop_id = sqlc.arg(shop)::bigint and r.sale_id = sqlc.arg(sale) order by p.id;

-- name: ShiftEventBefore :one
-- After LockDevice. What counts of the device under this event_id, or else under this number of the series.
select e.content from sale.shift_event e where e.shop_id = sqlc.arg(shop)::bigint and e.device_id = sqlc.arg(device) and e.why is null
  and (e.event_id = sqlc.arg(event) or coalesce(e.series, '') = coalesce(sqlc.narg(series)::text, '') and e.device_seq = sqlc.arg(seq)::bigint)
order by e.event_id = sqlc.arg(event) desc limit 1;

-- name: AddShiftEvent :exec
insert into sale.shift_event (content, why, event_id, shift_id, series, device_seq, kind, happened_at, staff_id, is_by_program, amount, removed, reason, pieces, shown_expected, shown_cash, checks, unanswered, cut_at, user_check, settled)
values (sqlc.arg(content), sqlc.narg(why), sqlc.narg(event), sqlc.narg(shift), sqlc.narg(series), sqlc.narg(seq), sqlc.narg(kind), sqlc.narg(happened_at), sqlc.narg(staff), sqlc.narg(is_by_program),
  sqlc.narg(amount), sqlc.narg(removed), sqlc.narg(reason), sqlc.narg(pieces), sqlc.narg(shown_expected), sqlc.narg(shown_cash), sqlc.arg(checks), sqlc.narg(unanswered)::uuid[], sqlc.narg(cut_at), sqlc.narg(user_check), sqlc.narg(settled)::uuid[]);

-- name: ShiftEventsKept :one
-- After LockDevice. How many of the device wait for people, and whether this is one of them, or was before somebody acknowledged it.
select count(*) filter (where not exists (select from sale.shift_ack a where a.shop_id = e.shop_id and a.event_id = e.id)) as kept, coalesce(bool_or(e.content = sqlc.arg(content)), false)::boolean as is_there
from sale.shift_event e where e.shop_id = sqlc.arg(shop)::bigint and e.device_id = sqlc.arg(device) and e.why is not null;

-- name: ListShifts :many
-- One page of shifts, those that began last first, or the one that has this event. id: of the first event that came, which never changes. began: when it was
-- opened, and the last time if more than once, so that one with an old clock does not hide it. Or else the time of its first number. No other event moves it to another day. By the clock of the device, or when that came if it cannot be right: then by_clock is null. closed: null for both.
-- is_passed: no closing came, and nobody can close it any more, as the device opened another one after it, or was revoked. One that was cut is counted where it was made, also after others were opened there. So of those it is that somebody opened one after it from another store, which knew of nothing to count. Another store or series alone says nothing: a browser that keeps its shifts takes new ones too. cut_at: when it came, if the clock cannot be right. waiting: whether it was cut and nobody closed it or counted it later, which is_closed tells of both, and somebody still can. After it: by the order in which the server gave the series, and by the clock only when it did not give one of them. passed: not null for the pending work, which is those of one kind that nobody acknowledged, the oldest first, without one that goes on after a cut and has nothing in it by the rules of bill_in_shift and return_in_shift, or that somebody can close and that began on the last day before until. Those that were cut are then not only of the days before until. but: without these. total: of all pages from here on.
with s as (
  select min(e.id)::bigint as id, e.device_id, e.shift_id, bool_or(e.kind = 'close') or bool_or(e.kind = 'cut') and exists (select from sale.shift_event c where c.shop_id = sqlc.arg(shop)::bigint and c.device_id = e.device_id and e.shift_id = any (c.settled) and c.why is null) as is_closed, bool_or(e.kind = 'cut') as is_cut, min(case when e.cut_at > e.created_at + interval '5 minutes' then e.created_at else e.cut_at end) filter (where e.kind = 'cut') as cut_at, array_agg(g.store) filter (where g.store is not null) as stores, count(*) filter (where e.kind <> 'unused') as n,
    max(e.happened_at) filter (where e.kind = 'open' and e.happened_at <= e.created_at + interval '5 minutes') as opened,
    (array_agg(e.id order by e.kind = 'open' desc, e.series is not null, g.n nulls last, e.series, e.device_seq))[1] as first
  from sale.shift_event e left join sale.bill_series g on g.shop_id = e.shop_id and g.device_id = e.device_id and g.name = e.series where e.shop_id = sqlc.arg(shop)::bigint and e.why is null and e.shift_id is not null and (sqlc.narg(device)::bigint is null or e.device_id = sqlc.narg(device)::bigint)
    and (sqlc.narg(event)::bigint is null or (e.device_id, e.shift_id) = (select f.device_id, f.shift_id from sale.shift_event f where f.shop_id = sqlc.arg(shop)::bigint and f.id = sqlc.narg(event)::bigint and f.why is null))
  group by e.device_id, e.shift_id)
select s.id, s.device_id, s.shift_id, t.by_clock, coalesce(t.by_clock, f.created_at)::timestamptz as began, s.cut_at::timestamptz as cut_at, p.is_passed, a.created_at as ack_at, a.created_by as ack_by, a.reason as ack_reason, count(*) over () as total
from s join sale.shift_event f on f.shop_id = sqlc.arg(shop)::bigint and f.id = s.first left join sale.bill_series fg on fg.shop_id = f.shop_id and fg.device_id = f.device_id and fg.name = f.series
  left join sale.shift_ack a on a.shop_id = f.shop_id and a.event_id = s.id
  cross join lateral (select coalesce(s.opened, case when f.happened_at <= f.created_at + interval '5 minutes' then f.happened_at end)::timestamptz as by_clock) t
  cross join lateral (select (not s.is_closed and (s.device_id = any (sqlc.arg(revoked)::bigint[]) or s.is_cut and exists (select from sale.shift_event o join sale.bill_series og on og.shop_id = o.shop_id and og.device_id = o.device_id and og.name = o.series
      where o.shop_id = f.shop_id and o.device_id = f.device_id and o.kind = 'open' and o.cut_at is null and o.why is null and og.store <> all (s.stores) and o.happened_at > s.cut_at) or not s.is_cut and exists (select from sale.shift_event o left join sale.bill_series og on og.shop_id = o.shop_id and og.device_id = o.device_id and og.name = o.series where o.shop_id = f.shop_id and o.device_id = f.device_id and o.kind = 'open' and o.why is null and o.shift_id <> f.shift_id
    and case when o.series is not distinct from f.series then o.device_seq > f.device_seq when og.n is not null and fg.n is not null then og.n > fg.n else o.happened_at > f.happened_at end)))::boolean as is_passed) p
where coalesce(t.by_clock, f.created_at) >= sqlc.arg(since)::timestamptz and (coalesce(t.by_clock, f.created_at) < sqlc.arg(until)::timestamptz or s.is_cut and sqlc.narg(passed)::boolean is true) and s.id <> all (sqlc.arg(but)::bigint[]) and (sqlc.narg(closed)::boolean is null or s.is_closed = sqlc.narg(closed)::boolean)
  and (sqlc.narg(before)::timestamptz is null or (coalesce(t.by_clock, f.created_at), s.id) < (sqlc.narg(before)::timestamptz, sqlc.arg(before_id)::bigint))
  and (sqlc.narg(waiting)::boolean is null or (s.is_cut and not s.is_closed and not p.is_passed) = sqlc.narg(waiting)::boolean)
  and (sqlc.narg(passed)::boolean is null or p.is_passed = sqlc.narg(passed)::boolean and a.id is null and case when f.kind <> 'open' or f.cut_at is null then true
    when not p.is_passed and coalesce(t.by_clock, f.created_at) >= sqlc.arg(until)::timestamptz - interval '1 day' then false when s.n > 1 then true else (select
      exists (select from sale.sale_sent b where b.shop_id = f.shop_id and b.device_id = f.device_id and b.series is not distinct from f.series and b.device_seq > f.device_seq and b.device_seq < x.seq)
      or exists (select from sale.sale_return r where r.shop_id = f.shop_id and r.device_id = f.device_id and r.series is not distinct from f.series and r.device_seq > f.device_seq and r.device_seq < x.seq)
      or exists (select from sale.bill_in_shift b where b.shop_id = f.shop_id and b.device_id = f.device_id and b.listed_at >= f.happened_at and b.listed_at < x.at and b.is_by_time and b.opened = f.id)
      or exists (select from sale.return_in_shift r where r.shop_id = f.shop_id and r.device_id = f.device_id and r.created_at >= f.happened_at and r.created_at < x.at and r.is_by_time and r.opened = f.id)
      from (select coalesce(min(o.device_seq) filter (where o.series is not distinct from f.series and o.device_seq > f.device_seq), 9223372036854775807) as seq, coalesce(min(o.happened_at) filter (where o.happened_at > f.happened_at), 'infinity') as at
        from sale.shift_event o where o.shop_id = f.shop_id and o.device_id = f.device_id and o.kind = 'open' and o.why is null) x) end)
order by case when sqlc.narg(passed)::boolean is not null then coalesce(t.by_clock, f.created_at) end, began desc, s.id desc limit sqlc.arg(most)::integer;

-- name: HeardOfShifts :many
-- When something of a shift last came from each device.
select e.device_id, max(e.created_at)::timestamptz as at from sale.shift_event e where e.shop_id = sqlc.arg(shop)::bigint group by e.device_id;

-- name: EventsOfShifts :many
-- By their numbers, one series after the other as the device got them, and last those that it never got. Only for an opening, of the other shifts of the device: next_seq: of the one
-- opened next in the series, or 0. next_given: the place of the series, as series_n, and the number of the one opened next in a series that the server gave later. next_at: of the one opened next in another series, by the clock, where not both series were given. next_any: also where they were. is_over: the one opened just before was not closed or cut yet. A cut has the number of the opening after it. is_given: the server gave the series to this device. opens: read once. unpaid: of a count, the cash of the returns, of whatever shift, that it says was still in the drawer: those in given, with given_cash of each. untold: which of unanswered nobody heard the outcome of.
-- A number that was not used and says no shift is of the one that has its place, so that whoever looks at that sees who filled the gap.
-- shift_id is asked for twice at the end: the first time without w, so that the events of other shifts are left out before n and p look through all opens.
with opens as materialized (select o.device_id, o.shift_id, o.series, o.device_seq, o.happened_at, og.n from sale.shift_event o left join sale.bill_series og on og.shop_id = o.shop_id and og.device_id = o.device_id and og.name = o.series where o.shop_id = sqlc.arg(shop)::bigint and o.kind = 'open' and o.why is null)
select e.id, e.device_id, coalesce(e.shift_id, w.shift_id)::uuid as shift_id, coalesce(e.series, '')::text as series, e.device_seq::bigint as seq, e.kind::text as kind, e.happened_at, e.created_at, e.staff_id, e.is_by_program, e.amount, e.removed, e.reason, e.pieces, e.shown_expected, e.shown_cash, e.checks, e.cut_at, e.user_check, e.settled,
  coalesce(u.cash, 0)::bigint as unpaid, coalesce(u.ids, '{}')::uuid[] as given, coalesce(u.each, '{}')::bigint[] as given_cash,
  coalesce(e.unanswered, '{}')::uuid[] as unanswered, array(select u.id from unnest(e.unanswered) u (id) where not exists (select from sale.sale_return r where r.shop_id = e.shop_id and r.event_id = u.id)
    and not exists (select from sale.shift_event x where x.shop_id = e.shop_id and x.device_id = e.device_id and x.event_id = u.id and x.kind = 'unused' and x.why is null))::uuid[] as untold,
  coalesce(n.seq, 0)::bigint as next_seq, coalesce(n.at, 'infinity')::timestamptz as next_at, coalesce(n.any_at, 'infinity')::timestamptz as next_any, n.given::bigint[] as next_given, coalesce(g.n, 0)::bigint as series_n,
  (p.shift_id is not null and not exists (select from sale.shift_event c left join sale.bill_series cg on cg.shop_id = c.shop_id and cg.device_id = c.device_id and cg.name = c.series where c.shop_id = e.shop_id and c.device_id = e.device_id and c.shift_id = p.shift_id and c.kind in ('close', 'cut') and c.why is null
    and case when c.series is not distinct from e.series then c.device_seq <= e.device_seq when cg.n is not null and g.n is not null then cg.n < g.n else c.happened_at <= e.happened_at end))::boolean as is_over,
  (e.series is null or g.n is not null)::boolean as is_given
from sale.shift_event e left join sale.bill_series g on g.shop_id = e.shop_id and g.device_id = e.device_id and g.name = e.series
  left join lateral (select sum(r.cash) as cash, array_agg(r.event_id order by r.event_id) as ids, array_agg(r.cash order by r.event_id) as each from (select r.event_id, (select coalesce(sum(m.amount), 0) from sale.sale_return_payment m where m.shop_id = r.shop_id and m.return_id = r.id and m.method = 'cash')::bigint as cash
      from sale.sale_return r where r.shop_id = e.shop_id and r.device_id = e.device_id and r.event_id = any (e.unanswered)) r) u on true
  left join lateral (select min(o.device_seq) filter (where o.series is not distinct from e.series and o.device_seq > e.device_seq) as seq, min(array[o.n, o.device_seq]) filter (where o.n > g.n) as given,
      min(o.happened_at) filter (where o.series is distinct from e.series and (o.n is null or g.n is null) and o.happened_at > e.happened_at) as at,
      min(o.happened_at) filter (where o.series is distinct from e.series and o.happened_at > e.happened_at) as any_at
    from opens o where e.kind = 'open' and o.device_id = e.device_id and o.shift_id <> e.shift_id) n on true
  left join lateral (select o.shift_id from opens o where e.kind = 'open' and o.device_id = e.device_id and o.shift_id <> e.shift_id and case when o.series is not distinct from e.series then o.device_seq < e.device_seq when o.n is not null and g.n is not null then o.n < g.n else o.happened_at < e.happened_at end
    order by o.series is not distinct from e.series desc, case when g.n is not null then o.n end desc nulls last, case when o.series is not distinct from e.series or o.n is not null and g.n is not null then o.device_seq end desc nulls last, o.happened_at desc limit 1) p on true
  left join lateral (select o.shift_id from (select o.shift_id, o.device_seq from sale.shift_event o where e.shift_id is null and o.shop_id = e.shop_id and o.device_id = e.device_id and o.series is not distinct from e.series and o.kind = 'open' and o.why is null and o.device_seq < e.device_seq order by o.device_seq desc limit 1) o
    where not exists (select from sale.shift_event c where c.shop_id = e.shop_id and c.device_id = e.device_id and c.shift_id = o.shift_id and c.series is not distinct from e.series and c.kind = 'close' and c.why is null and c.device_seq > o.device_seq and c.device_seq < e.device_seq)) w on true
where e.shop_id = sqlc.arg(shop)::bigint and e.why is null and (e.shift_id is null or e.shift_id = any (sqlc.arg(shifts)::uuid[])) and (e.shift_id = any (sqlc.arg(shifts)::uuid[]) or e.shift_id is null and w.shift_id = any (sqlc.arg(shifts)::uuid[])) order by e.series is not null, g.n nulls last, e.series, e.device_seq, e.device_id;

-- name: CountsOfCutShifts :many
-- Those that counted shifts that were cut before, by the order of the device as in EventsOfShifts.
select e.id, e.device_id, e.shift_id::uuid as shift_id, e.settled, e.happened_at, e.staff_id, e.amount::bigint as amount, e.removed from sale.shift_event e left join sale.bill_series g on g.shop_id = e.shop_id and g.device_id = e.device_id and g.name = e.series
where e.shop_id = sqlc.arg(shop)::bigint and e.device_id = any (sqlc.arg(devices)::bigint[]) and e.settled is not null and e.why is null order by e.device_id, e.series is not null, g.n nulls last, e.series, e.device_seq;

-- name: ChainOfShifts :many
-- Every shift of these devices. id: as in ListShifts. before: the one that was cut when this one went on, or null.
select e.device_id, e.shift_id::uuid as shift_id, min(e.id)::bigint as id, bool_or(e.kind = 'cut')::boolean as is_cut, bool_or(e.kind = 'close')::boolean as is_closed, max(e.cut_at) filter (where e.kind = 'cut')::timestamptz as cut_at, ((array_agg(c.shift_id) filter (where c.id is not null))[1])::uuid as before
from sale.shift_event e left join sale.shift_event c on c.shop_id = e.shop_id and c.device_id = e.device_id and c.event_id = e.event_id and c.kind = 'cut' and c.why is null and e.kind = 'open'
where e.shop_id = sqlc.arg(shop)::bigint and e.device_id = any (sqlc.arg(devices)::bigint[]) and e.why is null and e.shift_id is not null group by e.device_id, e.shift_id;

-- name: AcknowledgeShift :execrows
-- The first event of a shift, or what is kept of one device for one reason up to this one. What came after it waits. By their numbers, so that two at once wait for each other.
insert into sale.shift_ack (event_id, reason) select e.id, sqlc.arg(reason)::text from sale.shift_event f join sale.shift_event e on e.shop_id = f.shop_id and e.device_id = f.device_id and (e.id = f.id or e.why = f.why and e.id < f.id)
where f.shop_id = sqlc.arg(shop)::bigint and f.id = sqlc.arg(event) order by e.id on conflict do nothing;

-- name: ShiftAck :one
select a.created_by, a.reason from sale.shift_ack a where a.shop_id = sqlc.arg(shop)::bigint and a.event_id = sqlc.arg(event);

-- name: KeptOfShifts :many
-- Those that nobody acknowledged. last_id: of what came last.
select e.device_id, e.why::text as why, count(*) as n, max(e.created_at)::timestamptz as last, max(e.id)::bigint as last_id from sale.shift_event e
where e.shop_id = sqlc.arg(shop)::bigint and e.why is not null and not exists (select from sale.shift_ack a where a.shop_id = e.shop_id and a.event_id = e.id) and (sqlc.narg(device)::bigint is null or e.device_id = sqlc.narg(device)::bigint) group by e.device_id, e.why order by e.device_id, e.why;

-- name: BillsOfShifts :many
-- Lists of one length: openings, the place of the shift of each, and the count of it that told what was in the drawer (0: none). cash_before: what came before that.
-- by_time: how many bills only the clock puts there. unknown: of how many nobody can tell the cash, which is not in cash. not_given: how many are of a series that the device never got.
with x as materialized (
  select (sqlc.arg(places)::bigint[])[i] as place, o.id, o.device_id, coalesce(o.series, '') as series, o.device_seq as seq, o.happened_at as at, c.device_seq as count_seq, c.happened_at as count_at,
    coalesce((select min(n.device_seq) from sale.shift_event n where n.shop_id = o.shop_id and n.device_id = o.device_id and n.series is not distinct from o.series and n.kind = 'open' and n.why is null and n.device_seq > o.device_seq), 9007199254740992) as next_seq,
    coalesce((select min(n.happened_at) from sale.shift_event n where n.shop_id = o.shop_id and n.device_id = o.device_id and n.kind = 'open' and n.why is null and n.happened_at > o.happened_at), 'infinity') as next_at
  from generate_subscripts(sqlc.arg(openings)::bigint[], 1) i join sale.shift_event o on o.shop_id = sqlc.arg(shop)::bigint and o.id = (sqlc.arg(openings)::bigint[])[i]
    left join sale.shift_event c on c.shop_id = o.shop_id and c.id = (sqlc.arg(counts)::bigint[])[i])
select x.place::bigint as place, count(*) as bills, count(*) filter (where i.is_by_time) as by_time, count(*) filter (where i.satang is null) as unknown, count(*) filter (where not i.is_given) as not_given,
  coalesce(sum(i.satang), 0)::bigint as cash, coalesce(sum(i.satang) filter (where case when i.is_by_time then i.sold_at < x.count_at else i.device_seq < x.count_seq end), 0)::bigint as cash_before
from x cross join lateral (
  select v.*, sale.cash_of(v.shop_id, v.sale_id) as satang from (
    select a.* from sale.bill_in_shift a where a.shop_id = sqlc.arg(shop)::bigint and a.device_id = x.device_id and a.series = x.series and a.device_seq > x.seq and a.device_seq < x.next_seq and not a.is_by_time
    union all select a.* from sale.bill_in_shift a where a.shop_id = sqlc.arg(shop)::bigint and a.device_id = x.device_id and (a.series <> x.series or a.device_seq is null) and a.sold_at >= x.at and a.sold_at < x.next_at and a.is_by_time) v
  where v.opened = x.id offset 0) i
group by x.place;

-- name: NumbersOfShifts :many
-- Of the numbers from each seq to until, or to the last that came (0). missing: how many the server has nothing of. unread: how many things came that are only kept for people. clashes: how many numbers went to more than one thing.
-- unread too, though it has a bill: one that came again as something else, from whatever device, that is of another device, or whose payments or rounding cannot be right. is_elsewhere: nothing closed the shift
-- by these numbers, and the device got another series since, or something came since its opening (begins) that these numbers do not cover. So they do not prove that nothing is missing.
-- offset 0 here and in BillsOfShifts: search for each shift, and do not read every bill of the shop. others: those that something else than sale used, each with the place of its shift in the lists. They bring no cash, so one that nobody could read is as good as any.
-- A return is a thing by its own number, never by its event: whoever asks for it chooses that, and it may be the one of a bill or of a close.
with x as materialized (select i as at, (sqlc.arg(devices)::bigint[])[i] as device, (sqlc.arg(series)::text[])[i] as series, (sqlc.arg(seqs)::bigint[])[i] as seq, coalesce(nullif((sqlc.arg(untils)::bigint[])[i], 0), 9007199254740991) as until, (sqlc.arg(untils)::bigint[])[i] = 0 as is_open, (sqlc.arg(begins)::bigint[])[i] as begin
  from generate_subscripts(sqlc.arg(devices)::bigint[], 1) i),
used as (
  select x.at, t.n, t.thing, t.unread from x cross join lateral (
    select t.device_seq as n, t.event_id::text as thing, case when coalesce((select b.device_id <> t.device_id or exists (select from sale.sale_other o where o.shop_id = b.shop_id and o.sale_id = b.id)
        or exists (select from sale.sale_sent s where s.shop_id = b.shop_id and s.event_id = b.event_id and s.why in ('other_content', 'other_fields'))
        or exists (select from sale.sale_check c where c.shop_id = b.shop_id and c.sale_id = b.id and c.why in ('paid_other', 'payment_wrong', 'rounding_wrong', 'change_other')) and sale.cash_of(b.shop_id, b.id) is not null
      from sale.sale b where b.shop_id = t.shop_id and b.event_id = t.event_id), t.why is not null) then coalesce(t.event_id::text, t.id::text) end as unread
    from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and t.device_id = x.device and coalesce(t.series, '') = x.series and t.device_seq between x.seq and x.until
      and not exists (select from sale.sale_return r where r.shop_id = t.shop_id and r.event_id = t.event_id and r.content = t.body)
    union all select e.device_seq, e.event_id::text, null from sale.shift_event e where e.shop_id = sqlc.arg(shop)::bigint and e.device_id = x.device and coalesce(e.series, '') = x.series and e.why is null and e.device_seq between x.seq and x.until
    union all select r.device_seq, 'return ' || r.id, null from sale.sale_return r where r.shop_id = sqlc.arg(shop)::bigint and r.device_id = x.device and r.series = x.series and r.device_seq between x.seq and x.until offset 0) t
  union all select x.at, k.n, k.thing, k.unread from x join (
    select e.device_id, e.event_id::text as thing, 'e' || e.id as unread, coalesce(e.device_seq, substring(encode(e.content, 'escape') from '"seq"\s*:\s*([0-9]{1,16})(?![0-9])')::bigint) as n,
      coalesce(e.series, substring(encode(e.content, 'escape') from '"series"\s*:\s*"([0-9A-Za-z]{1,20})"'), '') as series
    from sale.shift_event e where e.shop_id = sqlc.arg(shop)::bigint and e.why is not null) k on k.device_id = x.device and k.series = x.series and k.n between x.seq and x.until
  union all select (sqlc.arg(other_ats)::integer[])[i], (sqlc.arg(others)::bigint[])[i], '', null from generate_subscripts(sqlc.arg(others)::bigint[], 1) i),
numbers as (select u.at, u.n, count(distinct u.thing) > 1 as is_clash from used u group by u.at, u.n)
select ((case when x.is_open then max(n.n) else x.until end) - x.seq + 1 - count(*))::bigint as missing, count(*) filter (where n.is_clash) as clashes,
  (select count(distinct u.unread) from used u where u.at = x.at)::bigint as unread,
  (x.is_open and (exists (select from sale.bill_series g where g.shop_id = sqlc.arg(shop)::bigint and g.device_id = x.device
      and g.n > coalesce((select h.n from sale.bill_series h where h.shop_id = g.shop_id and h.device_id = x.device and h.name = x.series), 0))
    or exists (select from sale.shift_event o join sale.sale_sent t on t.shop_id = o.shop_id and t.device_id = o.device_id and t.created_at >= least(o.happened_at, o.created_at) where o.shop_id = sqlc.arg(shop)::bigint and o.id = x.begin
      and (t.device_seq is null or coalesce(t.series, '') <> x.series and not exists (select from sale.bill_series g where g.shop_id = t.shop_id and g.device_id = t.device_id and g.name = t.series)))
    or exists (select from sale.shift_event o join sale.shift_event e on e.shop_id = o.shop_id and e.device_id = o.device_id and e.created_at >= least(o.happened_at, o.created_at) where o.shop_id = sqlc.arg(shop)::bigint and o.id = x.begin
      and (e.device_seq is null or coalesce(e.series, '') <> x.series and not exists (select from sale.bill_series g where g.shop_id = e.shop_id and g.device_id = e.device_id and g.name = e.series)))
    or exists (select from sale.shift_event o join sale.sale_return r on r.shop_id = o.shop_id and r.device_id = o.device_id and r.created_at >= least(o.happened_at, o.created_at) where o.shop_id = sqlc.arg(shop)::bigint and o.id = x.begin
      and r.series <> x.series and not exists (select from sale.bill_series g where g.shop_id = r.shop_id and g.device_id = r.device_id and g.name = r.series))))::boolean as is_elsewhere
from x join numbers n on n.at = x.at group by x.at, x.seq, x.until, x.is_open, x.device, x.series, x.begin order by x.at;

-- name: BillsOutside :one
-- Bills of these days that are in no shift. unknown: as of BillsOfShifts.
select count(*) as bills, count(*) filter (where o.satang is null) as unknown, coalesce(sum(o.satang), 0)::bigint as cash from (
  select sale.cash_of(v.shop_id, v.sale_id) as satang from sale.bill_in_shift v
  where v.shop_id = sqlc.arg(shop)::bigint and v.listed_at >= sqlc.arg(since)::timestamptz and v.listed_at < sqlc.arg(until)::timestamptz and (sqlc.narg(device)::bigint is null or v.device_id = sqlc.narg(device)::bigint) and v.opened is null) o;

-- name: ReturnsOfShifts :many
-- As of BillsOfShifts, one row for each way that the money of a return went back, or one without a method. is_unknown: nobody can tell this way or its amount, or any. is_cash_unknown: and it may be cash. is_before: that count came after it, or says that its cash was still there, which is in unpaid.
with x as materialized (
  select (sqlc.arg(places)::bigint[])[i] as place, o.id, o.device_id, o.series, o.device_seq as seq, o.happened_at as at, c.device_seq as count_seq, c.happened_at as count_at, coalesce(c.unanswered, '{}') as unanswered,
    coalesce((select min(n.device_seq) from sale.shift_event n where n.shop_id = o.shop_id and n.device_id = o.device_id and n.series is not distinct from o.series and n.kind = 'open' and n.why is null and n.device_seq > o.device_seq), 9007199254740992) as next_seq
  from generate_subscripts(sqlc.arg(openings)::bigint[], 1) i join sale.shift_event o on o.shop_id = sqlc.arg(shop)::bigint and o.id = (sqlc.arg(openings)::bigint[])[i]
    left join sale.shift_event c on c.shop_id = o.shop_id and c.id = (sqlc.arg(counts)::bigint[])[i])
select x.place::bigint as place, v.return_id, v.is_by_time::boolean as is_by_time, v.is_given::boolean as is_given, (coalesce(case when v.is_by_time then v.created_at < x.count_at else v.device_seq < x.count_seq end, false)
  or exists (select from sale.sale_return r where r.shop_id = sqlc.arg(shop)::bigint and r.id = v.return_id and r.event_id = any (x.unanswered)))::boolean as is_before, (case when p.id is null then v.amount is distinct from 0 else num_nulls(p.method, p.amount) > 0 end)::boolean as is_unknown,
  (case when p.id is null then v.amount is distinct from 0 else p.method is null or p.method = 'cash' and p.amount is null end)::boolean as is_cash_unknown, coalesce(p.method, '')::text as method, coalesce(p.amount, 0)::bigint as amount,
  (select r.event_id from sale.sale_return r where r.shop_id = sqlc.arg(shop)::bigint and r.id = v.return_id)::uuid as event_id
from x cross join lateral (
  select a.* from sale.return_in_shift a where a.shop_id = sqlc.arg(shop)::bigint and a.device_id = x.device_id and a.device_seq > x.seq and a.device_seq < x.next_seq and not a.is_by_time
  union all select a.* from sale.return_in_shift a where a.shop_id = sqlc.arg(shop)::bigint and a.device_id = x.device_id and a.device_seq is not null and a.series <> coalesce(x.series, '') and a.created_at >= x.at and a.is_by_time offset 0) v
  left join sale.sale_return_payment p on p.shop_id = sqlc.arg(shop)::bigint and p.return_id = v.return_id
where v.opened = x.id order by v.return_id, p.id;

-- name: ReturnsOutside :many
-- Returns of these days that are in no shift, in rows as of ReturnsOfShifts.
select v.return_id, (case when p.id is null then v.amount is distinct from 0 else num_nulls(p.method, p.amount) > 0 end)::boolean as is_unknown, coalesce(p.method, '')::text as method, coalesce(p.amount, 0)::bigint as amount
from sale.return_in_shift v left join sale.sale_return_payment p on p.shop_id = v.shop_id and p.return_id = v.return_id
where v.shop_id = sqlc.arg(shop)::bigint and v.created_at >= sqlc.arg(since)::timestamptz and v.created_at < sqlc.arg(until)::timestamptz and (sqlc.narg(device)::bigint is null or v.device_id = sqlc.narg(device)::bigint) and v.opened is null
order by v.return_id, p.id;

-- name: BillOfLabels :one
-- What this shop has of a bill, by the number that its device gave it. has_come: also when nobody could read it. lines: 0 for such a one. has_other: surely more than one thing came under its number. When not, body, content and first tell (hasTwoContents): what came that is no bill, the bill, and all that it said when that was more than a Bill can hold.
select exists (select from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.event_id = sqlc.arg(bill)) as is_recorded,
  exists (select from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and t.event_id = sqlc.arg(bill)) as has_come,
  ((select count(distinct t.body) from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and t.event_id = sqlc.arg(bill) and t.why <> 'unknown_fields') > 1
    or exists (select from sale.sale s join sale.sale_other o on o.shop_id = s.shop_id and o.sale_id = s.id where s.shop_id = sqlc.arg(shop)::bigint and s.event_id = sqlc.arg(bill)))::boolean as has_other,
  (select count(*) from sale.sale s join sale.sale_line l on l.shop_id = s.shop_id and l.sale_id = s.id where s.shop_id = sqlc.arg(shop)::bigint and s.event_id = sqlc.arg(bill))::integer as lines,
  (select t.body from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and t.event_id = sqlc.arg(bill) and t.why <> 'unknown_fields' order by t.id limit 1) as body,
  (select t.body from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and t.event_id = sqlc.arg(bill) and t.why = 'unknown_fields' order by t.id limit 1) as first,
  (select convert_to(s.content::text, 'UTF8') from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.event_id = sqlc.arg(bill))::bytea as content;

-- name: AddLabelPrint :one
-- No row: this shop has this print already, also when another device sends it at the same moment.
insert into sale.label_print (print_id, content_hash, bill_event_id, printed_at, is_before_sale, staff_id, checks, shop_name, shop_address, shop_phone, printed_day, pharmacist, has_person)
values (sqlc.arg(print), sqlc.arg(content_hash), sqlc.arg(bill), sqlc.narg(printed_at), sqlc.arg(is_before_sale), sqlc.narg(staff), sqlc.arg(checks)::text[], sqlc.narg(shop_name), sqlc.narg(shop_address), sqlc.narg(shop_phone), sqlc.narg(printed_day), sqlc.narg(pharmacist), sqlc.arg(has_person))
on conflict (shop_id, print_id) do nothing returning id;

-- name: AddPrintedLabel :exec
insert into sale.label_printed (print, line, copies, is_reprint, drug, generic, strength, quantity, used_for, dose, frequency, meal, warning, edited, label_code, label_release, is_checked)
values (sqlc.arg(print), sqlc.narg(line), sqlc.arg(copies), sqlc.arg(is_reprint), sqlc.arg(drug), sqlc.narg(generic), sqlc.narg(strength), sqlc.narg(quantity), sqlc.narg(used_for), sqlc.narg(dose), sqlc.narg(frequency), sqlc.narg(meal), sqlc.narg(warning),
  sqlc.arg(edited)::text[], sqlc.narg(code), sqlc.narg(release), sqlc.narg(is_checked));

-- name: AddLabelPerson :exec
insert into sale.label_print_person (id, name, years, months) values (sqlc.arg(print), sqlc.narg(name), sqlc.narg(years), sqlc.narg(months));

-- name: IsSamePrint :one
-- Whether the print with this number is this one. Of a person who was removed only that there was one can be compared.
select (p.content_hash = sqlc.arg(content_hash) and p.has_person = sqlc.arg(has_person)
  and (o.id is null or (o.name, o.years, o.months) is not distinct from (sqlc.narg(name)::text, sqlc.narg(years)::integer, sqlc.narg(months)::integer)))::boolean as is_same
from sale.label_print p left join sale.label_print_person o on o.shop_id = p.shop_id and o.id = p.id
where p.shop_id = sqlc.arg(shop)::bigint and p.print_id = sqlc.arg(print);

-- name: EventOfBill :one
select s.event_id from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.id = sqlc.arg(sale);

-- name: KeptOfEntry :one
-- What came first of an entry of the queue that is no bill, for who sees it there (ListQueue). seller: only what this person sold, which nobody knows of these. is_waiting: there is something of it that nobody closed.
select t.id, t.event_id, exists (select from sale.queue_thing w where w.shop_id = q.shop_id and w.entry = q.entry and w.closing_id is null) as is_waiting
from sale.queue_thing q join sale.sale_sent t on t.shop_id = q.shop_id and t.id = q.sent_id
where q.shop_id = sqlc.arg(shop)::bigint and q.entry = sqlc.arg(entry)::text and q.bill_id is null and (sqlc.narg(seller)::bigint is null or q.seller_id = sqlc.narg(seller)::bigint) order by t.id limit 1;

-- name: LabelPrintsOf :many
-- What was printed for a bill, by the number that its device gave it, the first one first. By when it came for one whose time is not known.
select p.id, p.bill_event_id, p.device_id, p.printed_at, p.created_at, p.is_before_sale, p.staff_id, p.checks, p.shop_name, p.shop_address, p.shop_phone, p.printed_day, p.pharmacist, p.has_person, (o.id is not null)::boolean as is_person_here, o.name, o.years, o.months
from sale.label_print p left join sale.label_print_person o on o.shop_id = p.shop_id and o.id = p.id
where p.shop_id = sqlc.arg(shop)::bigint and p.bill_event_id = sqlc.arg(bill) order by coalesce(p.printed_at, p.created_at), p.id;

-- name: PrintedLabelsOf :many
-- product_id: of the line of the bill that it is of.
select l.*, b.product_id from sale.label_print p join sale.label_printed l on l.shop_id = p.shop_id and l.print = p.id
  left join sale.sale s on s.shop_id = p.shop_id and s.event_id = p.bill_event_id left join sale.sale_line b on b.shop_id = s.shop_id and b.sale_id = s.id and b.position = l.line
where p.shop_id = sqlc.arg(shop)::bigint and p.bill_event_id = sqlc.arg(bill) order by l.id;

-- name: CountBillsWith :many
-- How many bills of this shop came with a product since each of these times, also those that were sold before it.
select (select count(*) from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.created_at >= t.since
  and exists (select from sale.sale_line l where l.shop_id = s.shop_id and l.sale_id = s.id and l.product_id = sqlc.arg(product)::bigint))::bigint as bills
from unnest(sqlc.arg(since)::timestamptz[]) with ordinality t (since, n) order by t.n;

-- name: AddReason :exec
-- The first one of each approval of a bill stays. is_new: the bill is made in this transaction. Nobody can fill the disk with those of one bill.
insert into sale.sale_reason (bill_event_id, pin_event_id, gates, staff_id, code, words, is_late)
select sqlc.arg(bill), sqlc.narg(pin), sqlc.arg(gates)::integer[], sqlc.narg(staff), sqlc.narg(code), sqlc.narg(words),
  not sqlc.arg(is_new)::boolean and exists (select from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.event_id = sqlc.arg(bill))
where (select count(*) from sale.sale_reason r where r.shop_id = sqlc.arg(shop)::bigint and r.bill_event_id = sqlc.arg(bill)) < 30 on conflict do nothing;

-- name: HasReasons :one
select exists (select from sale.sale_reason r join sale.sale s on s.shop_id = r.shop_id and s.event_id = r.bill_event_id where s.shop_id = sqlc.arg(shop)::bigint and s.id = sqlc.arg(sale));

-- name: ReasonsOf :many
-- Only for readReasons, which first asks who may see them.
select r.gates, r.staff_id, r.code, r.words, r.is_late from sale.sale_reason r where r.shop_id = sqlc.arg(shop)::bigint and r.bill_event_id = sqlc.arg(bill) order by r.id;
-- name: CountReasons :many
select r.bill_event_id, count(*) as n from sale.sale_reason r where r.shop_id = sqlc.arg(shop)::bigint and r.bill_event_id = any (sqlc.arg(bills)::uuid[]) group by r.bill_event_id;

-- name: IsFullOfPrescriptions :one
-- No device can fill the disk with those of one bill, or leave no place for that of another device. Not when this one is there.
select (count(*) filter (where p.device_id = sqlc.arg(device)::bigint) >= sqlc.arg(most)::integer and not coalesce(bool_or(p.content_hash = sqlc.arg(content_hash)), false))::boolean from sale.sale_prescription p
where p.shop_id = sqlc.arg(shop)::bigint and p.bill_event_id = sqlc.arg(bill);

-- name: AddPrescription :exec
-- is_new: as in AddReason. Late is also what comes after another one that could be read, when the bill still waits.
insert into sale.sale_prescription (bill_event_id, staff_id, is_readable, content_hash, lines, patient_name, patient_years, patient_months, patient_address, prescriber_name, prescriber_profession, prescriber_place, prescription_no, seal_salt, pictures, is_late)
select sqlc.arg(bill), sqlc.narg(staff), sqlc.narg(lines)::integer[] is not null, sqlc.arg(content_hash), sqlc.narg(lines)::integer[], sqlc.narg(patient_name), sqlc.narg(patient_years), sqlc.narg(patient_months), sqlc.narg(patient_address),
  sqlc.narg(prescriber_name), sqlc.narg(prescriber_profession), sqlc.narg(prescriber_place), sqlc.narg(prescription_no), sqlc.narg(seal_salt), sqlc.narg(pictures)::text[],
  not sqlc.arg(is_new)::boolean and exists (select from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.event_id = sqlc.arg(bill))
    or exists (select from sale.sale_prescription p where p.shop_id = sqlc.arg(shop)::bigint and p.bill_event_id = sqlc.arg(bill) and p.is_readable)
on conflict do nothing;

-- name: PrescribedBills :many
-- One bill, or without sale those since then that have to do with a prescription, the oldest first: one came, or the bill has a reason that says so. only_of: as in ListBills. All of content, as PostgreSQL reads nothing of one with \u0000 in it.
select s.id, s.bill_no, s.listed_at, s.event_id, s.content, exists (select from sale.sale_return r where r.shop_id = s.shop_id and r.sale_id = s.id and r.is_void) as is_void
from sale.sale s where s.shop_id = sqlc.arg(shop)::bigint and s.listed_at >= sqlc.arg(since)::timestamptz and (sqlc.narg(only_of)::bigint is null or s.seller_id = sqlc.narg(only_of)::bigint)
  and s.id in (select sqlc.narg(sale)::bigint
    union select x.id from sale.sale_prescription p join sale.sale x on x.shop_id = p.shop_id and x.event_id = p.bill_event_id where sqlc.narg(sale)::bigint is null and p.shop_id = sqlc.arg(shop)::bigint
    union select c.sale_id from sale.sale_check c where sqlc.narg(sale)::bigint is null and c.shop_id = sqlc.arg(shop)::bigint and c.why = any (sqlc.arg(whys)::text[]))
order by s.listed_at, s.id;

-- name: PrescriptionsOf :many
-- All that came for these bills, by the numbers that their devices gave them. It names people: only for readSheets. files: one for each of pictures, 0 for one that the device has not sent.
select p.bill_event_id, p.lines, p.patient_name, p.patient_years, p.patient_months, p.patient_address, p.prescriber_name, p.prescriber_profession, p.prescriber_place, p.prescription_no, p.seal_salt, p.pictures,
  array(select coalesce((select c.file_id from sale.sale_prescription q join sale.sale_prescription_picture c on c.shop_id = q.shop_id and c.prescription_id = q.id and q.pictures[c.n] = one.name
    where q.shop_id = p.shop_id and q.bill_event_id = p.bill_event_id and q.device_id = p.device_id order by c.id limit 1), 0) from unnest(p.pictures) with ordinality one (name, n) order by one.n)::bigint[] as files
from sale.sale_prescription p where p.shop_id = sqlc.arg(shop)::bigint and p.bill_event_id = any (sqlc.arg(bills)::uuid[]) order by p.id;

-- name: PictureToCome :one
-- The first prescription of this device for a bill that names the picture, where in it, and the file when it came before. No row: none does.
select p.id, array_position(p.pictures, sqlc.arg(picture)::text)::integer as n, p.seal_salt, c.file_id from sale.sale_prescription p
left join sale.sale_prescription_picture c on c.shop_id = p.shop_id and c.prescription_id = p.id and c.n = array_position(p.pictures, sqlc.arg(picture)::text)
where p.shop_id = sqlc.arg(shop)::bigint and p.device_id = sqlc.arg(device)::bigint and p.bill_event_id = sqlc.arg(bill) and sqlc.arg(picture)::text = any (p.pictures) order by p.id limit 1;

-- name: HasSentBill :one
select exists (select from sale.sale_sent t where t.shop_id = sqlc.arg(shop)::bigint and t.device_id = sqlc.arg(device)::bigint and t.event_id = sqlc.arg(bill))::boolean;

-- name: AddPrescriptionPicture :execrows
-- None: another request was first.
insert into sale.sale_prescription_picture (prescription_id, n, file_id) values (sqlc.arg(prescription), sqlc.arg(n), sqlc.arg(file)) on conflict (shop_id, prescription_id, n) do nothing;

-- name: BillOfPicture :one
-- No row: no prescription of a recorded bill has this file.
select s.id from sale.sale_prescription_picture c join sale.sale_prescription p on p.shop_id = c.shop_id and p.id = c.prescription_id join sale.sale s on s.shop_id = p.shop_id and s.event_id = p.bill_event_id
where c.shop_id = sqlc.arg(shop)::bigint and c.file_id = sqlc.arg(file)::bigint;

-- name: PrescriptionFills :many
-- As PrescriptionsOf.
select f.* from sale.sale_prescription_fill f where f.shop_id = sqlc.arg(shop)::bigint and f.sale_id = any (sqlc.arg(sales)::bigint[]) order by f.sale_id, f.n;

-- name: FillPrescription :execrows
-- None: somebody else was first.
insert into sale.sale_prescription_fill (sale_id, n, patient_name, patient_years, patient_months, patient_address, prescriber_name, prescriber_profession, prescriber_place, prescription_no, has_no_number)
values (sqlc.arg(sale), sqlc.arg(n), sqlc.narg(patient_name), sqlc.narg(patient_years), sqlc.narg(patient_months), sqlc.narg(patient_address), sqlc.narg(prescriber_name), sqlc.narg(prescriber_profession), sqlc.narg(prescriber_place), sqlc.narg(prescription_no), sqlc.arg(has_no_number))
on conflict do nothing;

-- name: AddBillCustomer :exec
insert into sale.sale_customer (sale_id, role, customer_key) values (sqlc.arg(sale), sqlc.arg(role), sqlc.arg(key));

-- name: ListCustomerBills :many
-- The bills for one customer in this shop, the newest first. keys: of every file of theirs. Once when somebody bought for themselves. only_of and before: as in ListBills.
select s.id, s.bill_no, s.listed_at, s.sold_at, s.total from sale.sale s
where s.shop_id = sqlc.arg(shop)::bigint and s.id in (select c.sale_id from sale.sale_customer c where c.shop_id = sqlc.arg(shop)::bigint and c.customer_key = any (sqlc.arg(keys)::uuid[]))
  and (sqlc.narg(only_of)::bigint is null or s.seller_id = sqlc.narg(only_of)::bigint)
  and (sqlc.narg(before)::timestamptz is null or (s.listed_at, s.id) < (sqlc.narg(before)::timestamptz, sqlc.arg(before_id)::bigint))
order by s.listed_at desc, s.id desc limit sqlc.arg(most)::integer;

-- name: CustomersSince :many
-- Who took or bought something in this shop since then, and when last.
select c.customer_key, max(s.listed_at)::timestamptz as last_at from sale.sale s join sale.sale_customer c on c.shop_id = s.shop_id and c.sale_id = s.id
where s.shop_id = sqlc.arg(shop)::bigint and s.listed_at >= sqlc.arg(since)::timestamptz group by c.customer_key;

-- name: CountCustomerBills :one
-- How many ListCustomerBills would give on all its pages, or only those from since on.
select count(*) from sale.sale s
where s.shop_id = sqlc.arg(shop)::bigint and s.id in (select c.sale_id from sale.sale_customer c where c.shop_id = sqlc.arg(shop)::bigint and c.customer_key = any (sqlc.arg(keys)::uuid[]))
  and (sqlc.narg(only_of)::bigint is null or s.seller_id = sqlc.narg(only_of)::bigint)
  and (sqlc.narg(since)::timestamptz is null or s.listed_at >= sqlc.narg(since)::timestamptz);
