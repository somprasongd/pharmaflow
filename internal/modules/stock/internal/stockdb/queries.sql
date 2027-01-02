-- name: LockProducts :exec
-- One turn at a time for each product in this shop, until the transaction ends. Lots alone are not enough: a product that
-- has run out has none to lock. The products come in the order of their numbers, so that two never wait for each other.
select pg_advisory_xact_lock(hashtextextended('stock.product ' || sqlc.arg(shop)::bigint || ' ' || p.id, 0)) from unnest(sqlc.arg(products)::bigint[]) p (id);

-- name: MovedBefore :many
-- What these lines of documents have moved already, in the order in which it was written, without what filled a backorder
-- later. An empty text: the cost is not known, or there is nothing to look at.
select m.ref, m.type, m.lot_id, m.status, m.qty_delta, l.product_id, m.in_hand, coalesce(m.look, '')::text as look, coalesce(trim_scale(l.unit_cost)::text, '')::text as unit_cost
from stock.stock_movement m join stock.lot l on l.shop_id = m.shop_id and l.id = m.lot_id
where m.shop_id = sqlc.arg(shop)::bigint and m.ref = any (sqlc.arg(refs)::text[]) and m.backorder_id is null order by m.id;

-- name: AddLot :one
-- line_cost is for all of qty. Six decimals of a satang give it back exactly for up to a million.
insert into stock.lot (product_id, lot_no, mfg_date, exp_date, received_on, unit_cost, created_by, updated_by)
values (sqlc.arg(product), sqlc.narg(lot_no), sqlc.narg(made)::text::date, sqlc.narg(expires)::text::date, sqlc.narg(received_on)::text::date, round(sqlc.narg(line_cost)::bigint::numeric / sqlc.arg(qty)::integer, 6), sqlc.narg(by), sqlc.narg(by))
returning id;

-- name: AddMovement :exec
insert into stock.stock_movement (lot_id, status, qty_delta, type, ref, reason, created_by)
values (sqlc.arg(lot), sqlc.arg(status), sqlc.arg(delta), sqlc.arg(type), sqlc.arg(ref), sqlc.narg(reason), sqlc.narg(by));

-- name: AddSale :exec
-- factor of the lot are one of qty: 1 but for a backorder of a product that counts as another one.
insert into stock.stock_movement (lot_id, status, qty_delta, type, ref, in_hand, look, backorder_id, backorder_factor, filled_by, created_by)
values (sqlc.arg(lot), 'sellable', -sqlc.arg(qty)::integer * sqlc.arg(factor)::integer, 'sale', sqlc.arg(ref), sqlc.arg(in_hand), sqlc.narg(look), sqlc.narg(backorder), sqlc.arg(factor)::integer, sqlc.narg(filled_by), sqlc.narg(by));

-- name: AddBackorder :one
insert into stock.backorder (ref, product_id, qty, why, claimed_lot, box_expires_on, sold_at, created_by)
values (sqlc.arg(ref), sqlc.arg(product), sqlc.arg(qty), sqlc.arg(why), sqlc.narg(claimed), sqlc.narg(on_box)::text::date, sqlc.arg(sold_at), sqlc.narg(by)) returning id;

-- name: BackordersOf :many
-- What these lines of bills lacked when they came, in the order in which it was written.
select b.id, b.ref, b.product_id, b.qty, b.why, b.claimed_lot, coalesce(b.box_expires_on::text, '')::text as on_box
from stock.backorder b where b.shop_id = sqlc.arg(shop)::bigint and b.ref = any (sqlc.arg(refs)::text[]) order by b.id;

-- name: SoldLots :many
-- What these lines of bills took from each lot, when the bill came and when a backorder was filled since, in the base unit of the line: factor of the lot are one of those, see stock.stock_movement. Lot 0: what still waits for a lot or ended without one, and dropped is what came back without one.
-- The factor is of what was not undone, which has just one: see not_by of WaitingFor.
-- Its last day is the first one that the seller said for any of the line, on the box or by a lot of that product here: nobody knows which of them came back. is_held: some of a lot that they said is kept apart now.
select m.ref, m.lot_id, (-sum(m.qty_delta / m.backorder_factor))::integer as qty, coalesce(l.exp_date::text, '')::text as expires, stock.is_expired(l.exp_date) as is_expired, 0::integer as dropped, false as is_held, l.product_id, (sum(m.qty_delta) / sum(m.qty_delta / m.backorder_factor))::integer as factor
from stock.stock_movement m join stock.lot l on l.shop_id = m.shop_id and l.id = m.lot_id
where m.shop_id = sqlc.arg(shop)::bigint and m.ref = any (sqlc.arg(refs)::text[]) and (m.type = 'sale' or m.backorder_id is not null) group by m.ref, m.lot_id, l.exp_date, l.product_id having sum(m.qty_delta) <> 0 -- 0: all of it was undone
union all select b.ref, 0, sum(o.qty + coalesce((select sum(case when d.undoes_id is not null then -d.qty else d.qty end) from stock.backorder_drop d where d.shop_id = b.shop_id and d.backorder_id = b.id and (d.kind <> 'returned' or d.undoes_id is not null)), 0))::integer,
  coalesce(min(least(b.box_expires_on, l.exp_date))::text, ''), stock.is_expired(min(least(b.box_expires_on, l.exp_date))), sum(coalesce((select sum(d.qty) from stock.backorder_drop d where d.shop_id = b.shop_id and d.backorder_id = b.id and d.kind = 'returned'), 0))::integer,
  bool_or(exists (select from stock.stock_balance h where h.shop_id = l.shop_id and h.lot_id = l.id and h.status <> 'sellable' and h.qty > 0)), 0, 1
from stock.backorder b join stock.backorder_left o on o.shop_id = b.shop_id and o.backorder_id = b.id left join stock.lot l on l.shop_id = b.shop_id and l.id = b.claimed_lot and l.product_id = b.product_id
where b.shop_id = sqlc.arg(shop)::bigint and b.ref = any (sqlc.arg(refs)::text[]) group by b.ref order by 1, 2;

-- name: FilledSince :many
-- What filled the backorders of these lines of bills, less what was taken back of that. known: how many of qty are of lots with a cost, and cost is of those, in satang. dropped: what came back without a lot. What ended without one is in none of them, so nobody takes its cost for known.
select b.ref, coalesce(sum(f.qty), 0)::integer as qty, coalesce(sum(f.known), 0)::integer as known, coalesce(trim_scale(sum(f.cost))::text, '0')::text as cost, coalesce(sum(d.qty), 0)::integer as dropped
from stock.backorder b
  cross join lateral (select -sum(m.qty_delta / m.backorder_factor) as qty, -sum(m.qty_delta / m.backorder_factor) filter (where l.unit_cost is not null) as known, -sum(m.qty_delta * l.unit_cost) as cost
    from stock.stock_movement m join stock.lot l on l.shop_id = m.shop_id and l.id = m.lot_id where m.shop_id = b.shop_id and m.backorder_id = b.id) f
  cross join lateral (select sum(p.qty) as qty from stock.backorder_drop p where p.shop_id = b.shop_id and p.backorder_id = b.id and p.kind = 'returned') d
where b.shop_id = sqlc.arg(shop)::bigint and b.ref = any (sqlc.arg(refs)::text[]) group by b.ref;

-- name: ReadBackorder :many
-- A backorder, once for each movement that filled some of it, also one that was undone since. filled 0: nothing did yet. open: what still waits.
select b.ref, b.product_id, o.qty as open, b.sold_at, coalesce(m.filled_by, '')::text as filled_by, coalesce(m.lot_id, 0)::bigint as lot_id, coalesce(-m.qty_delta / m.backorder_factor, 0)::integer as filled,
  coalesce(m.look, '')::text as look, coalesce(trim_scale(l.unit_cost)::text, '')::text as unit_cost
from stock.backorder b join stock.backorder_left o on o.shop_id = b.shop_id and o.backorder_id = b.id left join stock.stock_movement m on m.shop_id = b.shop_id and m.backorder_id = b.id and m.type = 'sale' left join stock.lot l on l.shop_id = m.shop_id and l.id = m.lot_id
where b.shop_id = sqlc.arg(shop)::bigint and b.id = sqlc.arg(id);

-- name: OpenBackorders :many
-- What still waits of these lines of bills, first that of which the seller named no lot: claimed is 0 then. After that what ended and did not come back, with the row that ended it, or 0.
select b.id, b.ref, b.product_id, x.qty, coalesce(b.claimed_lot, 0)::bigint as claimed, coalesce(x.ended, 0)::bigint as ended from stock.backorder b cross join lateral (
  select o.qty, null::bigint as ended from stock.backorder_left o where o.shop_id = b.shop_id and o.backorder_id = b.id
  union all select e.qty - coalesce((select sum(d.qty) from stock.backorder_drop d where d.shop_id = e.shop_id and d.backorder_id = e.backorder_id and d.undoes_id = e.id), 0)::integer, e.id
  from stock.backorder_drop e where e.shop_id = b.shop_id and e.backorder_id = b.id and e.kind in ('not_coming', 'counted')) x
where b.shop_id = sqlc.arg(shop)::bigint and b.ref = any (sqlc.arg(refs)::text[]) and x.qty > 0 order by x.ended nulls first, b.why <> 'short', b.id;

-- name: WaitingFor :many
-- What still waits for a lot of these products, what was sold first in front. own_id is the product that was sold, and product_id of mains the one that it counts as now: factor of that are one of own_id, and the lots are of that. not_by: lots that gave the same line some when another number
-- of them was one, so nobody could tell what comes back of them. sold_on is the Thai day, and the claims are of the lot that the seller named, when it is one of the product. undone: the number and the last day of each lot that somebody said it was not, and undone_lots: those lots. An empty text: not known.
select b.id, b.ref, p.main::bigint as product_id, b.product_id as own_id, p.factor::integer as factor, o.qty, b.why, b.sold_at, b.claimed_lot, coalesce(b.box_expires_on::text, '')::text as on_box, ((b.sold_at at time zone 'Asia/Bangkok')::date::text)::text as sold_on,
  coalesce(c.lot_no, '')::text as claimed_no, coalesce(c.exp_date::text, '')::text as claimed_expires,
  array(select coalesce(l.lot_no, '') || chr(10) || coalesce(l.exp_date::text, '') from stock.stock_movement m join stock.backorder_undo u on u.shop_id = m.shop_id and u.fill_id = m.id join stock.lot l on l.shop_id = m.shop_id and l.id = m.lot_id
    where m.shop_id = b.shop_id and m.backorder_id = b.id)::text[] as undone,
  array(select m.lot_id from stock.stock_movement m join stock.backorder_undo u on u.shop_id = m.shop_id and u.fill_id = m.id where m.shop_id = b.shop_id and m.backorder_id = b.id)::bigint[] as undone_lots,
  array(select m.lot_id from stock.stock_movement m where p.main <> b.product_id and m.shop_id = b.shop_id and m.ref = b.ref and m.backorder_id is not null and m.backorder_factor <> p.factor group by m.lot_id, m.backorder_factor having sum(m.qty_delta) <> 0)::bigint[] as not_by
from (select unnest(sqlc.arg(products)::bigint[]) as id, unnest(sqlc.arg(mains)::bigint[]) as main, unnest(sqlc.arg(factors)::integer[]) as factor) p join stock.backorder b on b.product_id = p.id join stock.backorder_left o on o.shop_id = b.shop_id and o.backorder_id = b.id left join stock.lot c on c.shop_id = b.shop_id and c.id = b.claimed_lot and c.product_id = b.product_id
where b.shop_id = sqlc.arg(shop)::bigint and o.qty > 0 order by b.sold_at, b.id;

-- name: LotsToFill :many
-- What of these lots may be sold, the first to expire first. An empty text: not known.
select l.id, l.product_id, coalesce(l.lot_no, '')::text as lot_no, coalesce(l.exp_date::text, '')::text as expires, (coalesce(l.received_on, (l.created_at at time zone 'Asia/Bangkok')::date)::text)::text as received_on, b.qty
from stock.lot l join stock.stock_balance b on b.shop_id = l.shop_id and b.lot_id = l.id and b.status = 'sellable'
where l.shop_id = sqlc.arg(shop)::bigint and l.id = any (sqlc.arg(lots)::bigint[]) and b.qty > 0 order by l.exp_date nulls last, l.id;

-- name: WaitingProducts :many
select distinct b.product_id from stock.backorder_left o join stock.backorder b on b.shop_id = o.shop_id and b.id = o.backorder_id where o.shop_id = sqlc.arg(shop)::bigint and o.qty > 0;

-- name: LotsHere :many
-- LotsToFill of all lots of these products with something left. qty 0: nothing of it may be sold. said_received_on is what its receipt says, and an empty text when nobody knows it.
select l.id, l.product_id, coalesce(l.lot_no, '')::text as lot_no, coalesce(l.exp_date::text, '')::text as expires, (coalesce(l.received_on, (l.created_at at time zone 'Asia/Bangkok')::date)::text)::text as received_on,
  coalesce(l.received_on::text, '')::text as said_received_on, ((l.created_at at time zone 'Asia/Bangkok')::date::text)::text as recorded_on, b.qty, stock.is_expired(l.exp_date)::boolean as is_expired
from stock.lot l cross join lateral (select sum(b.qty) as had, coalesce(sum(b.qty) filter (where b.status = 'sellable'), 0)::integer as qty from stock.stock_balance b where b.shop_id = l.shop_id and b.lot_id = l.id) b
where l.shop_id = sqlc.arg(shop)::bigint and l.product_id = any (sqlc.arg(products)::bigint[]) and b.had > 0 order by l.exp_date nulls last, l.id;

-- name: FindBackorderFill :one
-- undone: whether any of it went back to the lot since. waits: of the backorder, now.
select f.id, f.backorder_id, f.lot_id, f.qty, f.unfit, f.created_at, exists (select 1 from stock.stock_movement m where m.shop_id = f.shop_id and m.filled_by = 'stock.backorder_fill:' || f.id and m.type = 'void') as undone,
  coalesce((select o.qty from stock.backorder_left o where o.shop_id = f.shop_id and o.backorder_id = f.backorder_id), 0)::integer as waits
from stock.backorder_fill f where f.shop_id = sqlc.arg(shop)::bigint and f.event_id = sqlc.arg(event);

-- name: AddBackorderFill :one
-- No row: this shop has another one with this event.
insert into stock.backorder_fill (event_id, backorder_id, lot_id, qty, unfit) values (sqlc.arg(event), sqlc.arg(backorder), sqlc.arg(lot), sqlc.arg(qty), sqlc.arg(unfit)::text[])
on conflict (shop_id, event_id) do nothing returning id, created_at;

-- name: AddFills :exec
-- Each says how many of what waited come from a lot, of which factor are one. What filled it is the line that brought the lot in. Nobody said that the seller had this lot in hand.
insert into stock.stock_movement (lot_id, status, qty_delta, type, ref, look, backorder_id, backorder_factor, filled_by, created_by)
select l.id, 'sellable', -f.qty * f.factor, 'sale', b.ref, case when stock.is_expired(l.exp_date) then 'expired_since' end, b.id, f.factor, r.ref, sqlc.narg(by)::bigint
from (select unnest(sqlc.arg(lots)::bigint[]) as lot, unnest(sqlc.arg(backorders)::bigint[]) as backorder, unnest(sqlc.arg(quantities)::integer[]) as qty, unnest(sqlc.arg(factors)::integer[]) as factor) f
join stock.lot l on l.shop_id = sqlc.arg(shop)::bigint and l.id = f.lot join stock.backorder b on b.shop_id = l.shop_id and b.id = f.backorder
join stock.stock_movement r on r.shop_id = l.shop_id and r.lot_id = l.id and r.type = 'receive';

-- name: FilledByEvents :many
select f.id, f.lot_id, f.created_at from stock.backorder_fill f where f.shop_id = sqlc.arg(shop)::bigint and f.event_id = any (sqlc.arg(events)::uuid[]) order by f.id;

-- name: AddLateFills :many
-- AddBackorderFill and its movement for many at once, of lots that came in on a day after the sale. No row for an event that this shop has already.
with asked as (select unnest(sqlc.arg(events)::uuid[]) as event, unnest(sqlc.arg(backorders)::bigint[]) as backorder, unnest(sqlc.arg(lots)::bigint[]) as lot, unnest(sqlc.arg(quantities)::integer[]) as qty, unnest(sqlc.arg(factors)::integer[]) as factor),
made as (
  insert into stock.backorder_fill (event_id, backorder_id, lot_id, qty, unfit, is_whole)
  select f.event, f.backorder, f.lot, f.qty, array['received_after_sale'], true from asked f
  on conflict (shop_id, event_id) do nothing returning shop_id, id, event_id, backorder_id, lot_id, qty),
moved as (
  insert into stock.stock_movement (lot_id, status, qty_delta, type, ref, in_hand, look, backorder_id, backorder_factor, filled_by, created_by)
  select l.id, 'sellable', -m.qty * f.factor, 'sale', b.ref, true, case when stock.is_expired(l.exp_date) then 'expired_since' end, b.id, f.factor, 'stock.backorder_fill:' || m.id, sqlc.narg(by)::bigint
  from made m join asked f on f.event = m.event_id join stock.lot l on l.shop_id = m.shop_id and l.id = m.lot_id join stock.backorder b on b.shop_id = m.shop_id and b.id = m.backorder_id)
select m.id from made m;

-- name: FilledAtReceipt :one
-- How the backorders of what these lines brought in, and of others, were right after that. at: when that was, if the lines are requests, which bring nothing in. Who moves a product waits for its lock, so of its movements those after that have higher numbers.
with came as (select l.product_id, m.id, l.created_at from stock.stock_movement m join stock.lot l on l.shop_id = m.shop_id and l.id = m.lot_id
  where m.shop_id = sqlc.arg(shop)::bigint and m.ref = any (sqlc.arg(refs)::text[]) and m.type = 'receive'),
mine as (select m.backorder_id, max(m.id) as last from stock.stock_movement m where m.shop_id = sqlc.arg(shop)::bigint and m.filled_by = any (sqlc.arg(refs)::text[]) and m.type = 'sale' group by m.backorder_id),
then_ as (select greatest((select max(c.id) from came c), (select max(n.last) from mine n)) as last, coalesce((select max(c.created_at) from came c), sqlc.narg(at)::timestamptz) as at)
select count(*) filter (where x.open = 0 and x.is_mine) as closed, count(*) filter (where x.open > 0) as still_open, count(*) filter (where x.open > 0 and x.is_mine) as partly
from (select (n.backorder_id is not null)::boolean as is_mine, b.qty + coalesce((select sum(m.qty_delta / m.backorder_factor) from stock.stock_movement m where m.shop_id = b.shop_id and m.backorder_id = b.id and m.id <= t.last), 0)
    + coalesce((select sum(d.left_delta) from stock.backorder_drop d where d.shop_id = b.shop_id and d.backorder_id = b.id and d.created_at <= t.at), 0) as open
  from stock.backorder b cross join then_ t left join mine n on n.backorder_id = b.id
  where b.shop_id = sqlc.arg(shop)::bigint and (b.product_id in (select c.product_id from came c) or b.product_id = any (sqlc.arg(others)::bigint[]) or n.backorder_id is not null) and (b.created_at <= t.at or n.backorder_id is not null)) x;

-- name: TakenOutAgain :one
-- Of the backorders that these requests filled: how many had some of it taken out of its lot again, and how many of those wait now.
select count(*) as lines, count(*) filter (where o.qty > 0) as waits
from (select distinct m.backorder_id from stock.stock_movement m where m.shop_id = sqlc.arg(shop)::bigint and m.filled_by = any (sqlc.arg(refs)::text[]) and m.type = 'void') v
  left join stock.backorder_left o on o.shop_id = sqlc.arg(shop)::bigint and o.backorder_id = v.backorder_id;

-- name: TakenBySameLines :many
-- What each line of a bill that filled a backorder from one of these lots took of that lot in all, less what was undone, in the base unit of the line: factor of the lot are one of those. Backorder 0: when the bill came. Of what was undone only what customers brought back is left, so those come before the others.
select m.ref, m.lot_id, coalesce(m.backorder_id, 0)::bigint as backorder, coalesce(m.filled_by, '')::text as filled_by, (-sum(m.qty_delta / m.backorder_factor))::integer as qty, max(m.backorder_factor)::integer as factor
from stock.stock_movement m where m.shop_id = sqlc.arg(shop)::bigint and m.lot_id = any (sqlc.arg(lots)::bigint[]) and (m.type = 'sale' or m.backorder_id is not null)
  and exists (select from stock.stock_movement f where f.shop_id = m.shop_id and f.lot_id = m.lot_id and f.lot_id = any (sqlc.arg(lots)::bigint[]) and f.ref = m.ref and f.backorder_id is not null) -- the lots twice, or it may begin with all that ever filled one
group by m.ref, m.lot_id, m.backorder_id, m.filled_by having sum(m.qty_delta) <> 0 order by 1, 2, m.backorder_id is not null, bool_or(m.type = 'void') desc, 3, 4;

-- name: UndoFills :exec
-- Each says how many go back from a backorder into a lot, of which factor are one, and the document that had filled it.
insert into stock.stock_movement (lot_id, status, qty_delta, type, ref, reason, backorder_id, backorder_factor, filled_by, created_by)
select f.lot, 'sellable', f.qty * f.factor, 'void', b.ref, sqlc.arg(reason)::text, b.id, f.factor, f.filled_by, sqlc.narg(by)::bigint
from (select unnest(sqlc.arg(lots)::bigint[]) as lot, unnest(sqlc.arg(backorders)::bigint[]) as backorder, unnest(sqlc.arg(filled_by)::text[]) as filled_by, unnest(sqlc.arg(quantities)::integer[]) as qty, unnest(sqlc.arg(factors)::integer[]) as factor) f
join stock.backorder b on b.shop_id = sqlc.arg(shop)::bigint and b.id = f.backorder;

-- name: ReadFills :many
-- What filled backorders, the newest first, and what was undone of it since: by_hand with one of stock.backorder_undo, and otherwise because the receipt of the lot was voided. is_held: all that is left of the lot is kept apart or waits
-- to be destroyed. An empty text: not known. All products when none are named. lot_product: what the lot is of, of which factor are one of product_id.
select m.id, b.id as backorder_id, coalesce(m.filled_by, '')::text as filled_by, m.lot_id, (-m.qty_delta / m.backorder_factor)::integer as qty, m.created_at, m.created_by, b.ref, b.product_id, b.sold_at, l.product_id as lot_product, m.backorder_factor as factor,
  coalesce(l.lot_no, '')::text as lot_no, coalesce(l.exp_date::text, '')::text as expires, stock.is_expired(l.exp_date)::boolean as is_expired, h.is_held::boolean as is_held,
  coalesce(v.qty_delta / v.backorder_factor, 0)::integer as undone, v.created_at as undone_at, v.created_by as undone_by, (u.fill_id is not null)::boolean as is_by_hand, coalesce(u.reason, '')::text as reason
from stock.stock_movement m join stock.backorder b on b.shop_id = m.shop_id and b.id = m.backorder_id join stock.lot l on l.shop_id = m.shop_id and l.id = m.lot_id
  cross join lateral (select coalesce(bool_and(s.status <> 'sellable'), false) as is_held from stock.stock_balance s where s.shop_id = m.shop_id and s.lot_id = m.lot_id and s.qty > 0) h
  left join stock.stock_movement v on v.shop_id = m.shop_id and v.backorder_id = m.backorder_id and v.filled_by = m.filled_by and v.type = 'void'
  left join stock.backorder_undo u on u.shop_id = m.shop_id and u.fill_id = m.id
where m.shop_id = sqlc.arg(shop)::bigint and m.backorder_id is not null and m.type = 'sale' and (sqlc.narg(id)::bigint is null or m.id = sqlc.narg(id)::bigint) and (sqlc.narg(before)::bigint is null or m.id < sqlc.narg(before)::bigint)
  and (sqlc.narg(products)::bigint[] is null or b.product_id = any (sqlc.narg(products)::bigint[])) order by m.id desc limit sqlc.arg(most)::integer;

-- name: FilledProducts :many
select distinct b.product_id from stock.stock_movement m join stock.backorder b on b.shop_id = m.shop_id and b.id = m.backorder_id where m.shop_id = sqlc.arg(shop)::bigint and m.backorder_id is not null and m.type = 'sale';

-- name: FindBackorderUndo :one
select u.fill_id, u.qty, u.to_status, u.reason, u.created_at from stock.backorder_undo u where u.shop_id = sqlc.arg(shop)::bigint and u.event_id = sqlc.arg(event);

-- name: AddBackorderUndo :one
-- No row: this shop has another one with this event.
insert into stock.backorder_undo (event_id, fill_id, qty, to_status, reason) values (sqlc.arg(event), sqlc.arg(fill), sqlc.arg(qty), sqlc.arg(to_status), sqlc.arg(reason))
on conflict (shop_id, event_id) do nothing returning created_at;

-- name: WaitAgain :one
-- How many backorders wait again because these lines of a document were voided: undone for their lots in the same transaction, so at the same time.
select count(distinct u.backorder_id) from stock.stock_movement v join stock.stock_movement u on u.shop_id = v.shop_id and u.lot_id = v.lot_id and u.created_at = v.created_at and u.type = 'void' and u.backorder_id is not null
where v.shop_id = sqlc.arg(shop)::bigint and v.ref = any (sqlc.arg(refs)::text[]) and v.type = 'void' and v.backorder_id is null;

-- name: ProductsOfSold :many
-- The products of all that these lines of bills took or still lack.
select l.product_id from stock.stock_movement m join stock.lot l on l.shop_id = m.shop_id and l.id = m.lot_id where m.shop_id = sqlc.arg(shop)::bigint and m.ref = any (sqlc.arg(refs)::text[])
union select b.product_id from stock.backorder b where b.shop_id = sqlc.arg(shop)::bigint and b.ref = any (sqlc.arg(refs)::text[]);

-- name: DropBackorder :exec
insert into stock.backorder_drop (backorder_id, qty, apart, ref, undoes_id, created_by) values (sqlc.arg(backorder), sqlc.arg(qty), sqlc.arg(apart)::integer, sqlc.arg(ref)::text, nullif(sqlc.arg(ended)::bigint, 0), sqlc.narg(by));

-- name: FindEnd :one
select d.id, d.kind, d.backorder_id, d.qty, coalesce(d.undoes_id, 0)::bigint as undoes, coalesce(d.reason, '')::text as reason, d.created_at from stock.backorder_drop d where d.shop_id = sqlc.arg(shop)::bigint and d.event_id = sqlc.arg(event);

-- name: AddEnd :one
-- No row: this shop has another one with this event.
insert into stock.backorder_drop (backorder_id, qty, kind, undoes_id, event_id, reason, created_by) values (sqlc.arg(backorder), sqlc.arg(qty), sqlc.arg(kind), sqlc.narg(undoes), sqlc.arg(event), sqlc.arg(reason)::text, sqlc.narg(by))
on conflict (shop_id, event_id) do nothing returning id, created_at;

-- name: ListEnds :many
-- What people ended of backorders and took back, the newest first. left: what would wait again if somebody took it back now. total: of all that the filters let through.
select d.id, d.backorder_id, b.product_id, b.sold_at, d.qty, d.reason::text as reason, d.undoes_id, d.created_at, d.created_by::bigint as created_by, count(*) over () as total,
  (case when d.kind = 'not_coming' then d.qty - coalesce((select sum(u.qty) from stock.backorder_drop u where u.shop_id = d.shop_id and u.backorder_id = d.backorder_id and u.undoes_id = d.id), 0) else 0 end)::integer as left
from stock.backorder_drop d join stock.backorder b on b.shop_id = d.shop_id and b.id = d.backorder_id
where d.shop_id = sqlc.arg(shop)::bigint and d.kind in ('not_coming', 'waits_again') and (sqlc.narg(id)::bigint is null or d.id = sqlc.narg(id)::bigint) and (sqlc.narg(before)::bigint is null or d.id < sqlc.narg(before)::bigint)
  and (sqlc.narg(by)::bigint is null or d.created_by = sqlc.narg(by)::bigint) and d.created_at >= coalesce(sqlc.narg(since)::timestamptz, '-infinity') and d.created_at < coalesce(sqlc.narg(until)::timestamptz, 'infinity')
order by d.id desc limit sqlc.arg(most)::integer;

-- name: CameBackApart :many
-- What ever came back without a lot of these products, and may not be sold, the first in front. Not known is as not checked. Of a lot that is kept apart the stock counts it there already.
-- Also of what counts, or counted, as one of them, in the base unit of product_id: then only what came in since, and until, as it did. Null: always.
-- No receipt brings in what somebody had ended, so that counts only once they took the end back, and from then on: what was said before stays.
select d.id, p.main::bigint as product_id, (coalesce(d.apart, d.qty)::bigint * p.factor)::bigint as qty, p.since::timestamptz as since, p.until::timestamptz as until, ((b.sold_at at time zone 'Asia/Bangkok')::date::text)::text as sold_on, greatest(d.created_at, u.created_at)::timestamptz as created_at
from (select unnest(sqlc.arg(products)::bigint[]) as id, unnest(sqlc.arg(mains)::bigint[]) as main, unnest(sqlc.arg(factors)::integer[]) as factor, unnest(sqlc.arg(sinces)::timestamptz[]) as since, unnest(sqlc.arg(untils)::timestamptz[]) as until) p
  join stock.backorder b on b.product_id = p.id join stock.backorder_drop d on d.shop_id = b.shop_id and d.backorder_id = b.id
  left join stock.backorder_drop u on u.shop_id = d.shop_id and u.undoes_id = d.undoes_id and u.kind = 'waits_again'
where b.shop_id = sqlc.arg(shop)::bigint and d.kind = 'returned' and (d.undoes_id is null or u.id is not null) and coalesce(d.apart, d.qty) > 0 and b.why <> 'lot_held' order by 7, d.id;

-- name: LotsCameSince :many
-- When each lot of these products came in since a time, and when somebody said of one, came in whenever, that it was sold before that: fills is all of that request then, and received_on is empty, as its day was wrong. Who said it of a whole receipt said it of every lot of the product that came at the same time. The first in front.
-- qty: for sale right after that, without what went to backorders and what was kept apart at once, which is kept. Who moves a product waits for its lock, so what came later has a higher number. voided: the movement that took the lot out again, and undone: the one
-- with which somebody had taken back the last of what they said. came_with: the first lot of the product in the same receipt. moved: how many people had moved out of what may be sold by then, of all of those lots, and moved_at_void when they were
-- voided. What they let out counts against that only when it is more than what had gone there otherwise: with something undone, or as customers brought it back. 0: none.
with mine as (select l.id, l.product_id, l.created_at, min(l.id) over (partition by l.product_id, r.created_at) as came_with, (coalesce(l.received_on, (l.created_at at time zone 'Asia/Bangkok')::date)::text)::text as received_on, r.ref, r.id as came, r.created_at as came_at,
    coalesce((select min(v.id) from stock.stock_movement v where v.shop_id = l.shop_id and v.lot_id = l.id and v.type = 'void' and v.backorder_id is null), 0)::bigint as voided
  from stock.lot l join stock.stock_movement r on r.shop_id = l.shop_id and r.lot_id = l.id and r.type = 'receive' where l.shop_id = sqlc.arg(shop)::bigint and l.product_id = any (sqlc.arg(products)::bigint[])),
away as (select l.came_with, m.lot_id, m.id, case when m.qty_delta < 0 and u.fill_id is null then -m.qty_delta else 0 end as by_people,
    sum(case when m.status <> 'sellable' then m.qty_delta when m.qty_delta > 0 or u.fill_id is not null then -m.qty_delta else 0 end) over (partition by m.lot_id order by m.id) as others
  from mine l join stock.stock_movement m on m.shop_id = sqlc.arg(shop)::bigint and m.lot_id = l.id
    left join stock.lot_move d on d.shop_id = m.shop_id and d.id = case when m.ref like 'stock.lot\_move:%' then split_part(m.ref, ':', 2)::bigint end
    left join stock.backorder_undo u on u.shop_id = d.shop_id and u.event_id = d.event_id
  where case when m.status = 'sellable' then d.id is not null else m.type = 'return' end),
said as (select l.id as lot_id, '{}'::text[] as fills, l.created_at, l.received_on, l.came, 0::bigint as undone,
    (select sum(m.qty_delta) from stock.stock_movement m where m.shop_id = sqlc.arg(shop)::bigint and m.lot_id = l.id and m.status = 'sellable' and m.type <> 'void' and (m.ref = l.ref or m.filled_by = l.ref))::bigint as qty,
    (select coalesce(sum(m.qty_delta), 0) from stock.stock_movement m where m.shop_id = sqlc.arg(shop)::bigint and m.lot_id = l.id and m.status <> 'sellable' and m.type <> 'void' and m.ref = l.ref)::bigint as kept from mine l
  union all select l.id, a.fills, a.created_at, '', a.came, a.undone, coalesce((select sum(m.qty_delta) from stock.stock_movement m where m.shop_id = sqlc.arg(shop)::bigint and m.lot_id = l.id and m.status = 'sellable' and m.id <= a.came), 0), 0
  from (select l.product_id, l.came_at, f.is_whole, min(l.id) as lot_id, array_agg(m.filled_by) as fills, max(f.created_at) as created_at, max(m.id) as came, case when bool_and(u.fill_id is not null) then max(v.id) else 0 end as undone
    from mine l join stock.stock_movement m on m.shop_id = sqlc.arg(shop)::bigint and m.lot_id = l.id and m.type = 'sale' and m.backorder_id is not null
      join stock.backorder_fill f on f.shop_id = m.shop_id and f.id = case when m.filled_by like 'stock.backorder\_fill:%' then split_part(m.filled_by, ':', 2)::bigint end
      left join stock.backorder_undo u on u.shop_id = m.shop_id and u.fill_id = m.id
      left join stock.stock_movement v on v.shop_id = m.shop_id and v.backorder_id = m.backorder_id and v.filled_by = m.filled_by and v.type = 'void'
    group by l.product_id, l.came_at, f.is_whole, m.created_at) a join mine l on l.id = a.lot_id or a.is_whole and l.product_id = a.product_id and l.came_at = a.came_at)
select l.ref, s.fills::text[] as fills, s.lot_id, l.came_with::bigint as came_with, l.product_id, s.created_at, s.received_on, s.came, s.undone, l.voided, s.qty, s.kept,
  coalesce((select sum(a.qty) from (select sum(a.by_people) + least(0, min(a.others)) as qty from away a where a.came_with = l.came_with and a.id <= s.came group by a.lot_id) a), 0)::bigint as moved,
  coalesce((select sum(a.qty) from (select sum(a.by_people) + least(0, min(a.others)) as qty from away a where a.came_with = l.came_with and a.id < l.voided group by a.lot_id) a), 0)::bigint as moved_at_void
from said s join mine l on l.id = s.lot_id where s.created_at > sqlc.arg(since)::timestamptz order by s.came, s.lot_id;

-- name: LotsToTake :many
-- The lots of these products with something for sale, also those that have expired, and those that the seller named, the
-- first to expire first. Lock the products first. The lots are locked too, in the order of their numbers, because
-- somebody may be changing a date. held is what is kept apart or waits to be destroyed.
with locked as materialized (
  select l.id, l.product_id, l.exp_date, l.unit_cost from stock.lot l
  where l.shop_id = sqlc.arg(shop)::bigint and l.product_id = any (sqlc.arg(products)::bigint[]) and (l.id = any (sqlc.arg(named)::bigint[])
    or exists (select from stock.stock_balance b where b.shop_id = l.shop_id and b.lot_id = l.id and b.status = 'sellable' and b.qty > 0))
  order by l.id for no key update of l)
select k.id, k.product_id, coalesce(trim_scale(k.unit_cost)::text, '')::text as unit_cost, b.sellable, b.held,
  (case when stock.is_expired(k.exp_date, sqlc.arg(sold_at)::timestamptz) then 'expired_when_sold' when stock.is_expired(k.exp_date) then 'expired_since' else '' end)::text as look
from locked k cross join lateral (
  select coalesce(sum(b.qty) filter (where b.status = 'sellable'), 0)::integer as sellable, coalesce(sum(b.qty) filter (where b.status <> 'sellable'), 0)::integer as held
  from stock.stock_balance b where b.shop_id = sqlc.arg(shop)::bigint and b.lot_id = k.id) b
order by k.exp_date nulls last, k.id;

-- name: LotsOfSale :many
-- After LotsToTake: these lots, and what is left of these products. is_since: the shop got the lot after a time.
select l.id, l.product_id, (l.exp_date is null)::boolean as has_no_day, (l.created_at > sqlc.arg(since)::timestamptz)::boolean as is_since, b.sellable, b.held,
  (case when stock.is_expired(l.exp_date, sqlc.arg(sold_at)::timestamptz) then 'expired_when_sold' when stock.is_expired(l.exp_date) then 'expired_since' else '' end)::text as look
from stock.lot l cross join lateral (
  select coalesce(sum(b.qty) filter (where b.status = 'sellable'), 0)::integer as sellable, coalesce(sum(b.qty) filter (where b.status <> 'sellable'), 0)::integer as held
  from stock.stock_balance b where b.shop_id = l.shop_id and b.lot_id = l.id) b
where l.shop_id = sqlc.arg(shop)::bigint and (l.id = any (sqlc.arg(lots)::bigint[]) or l.product_id = any (sqlc.arg(products)::bigint[]) and b.sellable + b.held > 0)
order by l.exp_date nulls last, l.id;

-- name: ProductsOfLots :many
-- A lot never becomes one of another product, so this may be read before the lock.
select l.id, l.product_id from stock.lot l where l.shop_id = sqlc.arg(shop)::bigint and l.id = any (sqlc.arg(lots)::bigint[]);

-- name: LotsTakenOut :many
-- The lots of these products of which some is apart or given up now, whenever and why, or somebody put some there from then on.
select l.id from stock.lot l where l.shop_id = sqlc.arg(shop)::bigint and l.product_id = any (sqlc.arg(products)::bigint[])
  and (exists (select from stock.stock_balance b where b.shop_id = l.shop_id and b.lot_id = l.id and b.status <> 'sellable' and b.qty > 0)
    or exists (select from stock.stock_movement m where m.shop_id = l.shop_id and m.lot_id = l.id and m.type in ('quarantine_in', 'to_destroy') and m.created_at >= sqlc.arg(since)::timestamptz));

-- name: LotsAddedAfter :many
select l.id from stock.lot l where l.shop_id = sqlc.arg(shop)::bigint and l.id = any (sqlc.arg(lots)::bigint[]) and l.created_at > sqlc.arg(at)::timestamptz;

-- name: LotsByID :many
-- These lots as they are now. An empty text: not known.
select l.id, l.lot_no, coalesce(l.mfg_date::text, '')::text as made, coalesce(l.exp_date::text, '')::text as expires,
  exists (select from stock.lot_change c where c.shop_id = l.shop_id and c.lot_id = l.id) as is_corrected
from stock.lot l where l.shop_id = sqlc.arg(shop)::bigint and l.id = any (sqlc.arg(lots)::bigint[]);

-- name: TakenLots :many
-- What these lines of bills took from each lot and when, in the base unit of the line as in SoldLots, and the lot as it is now. is_later: it filled a backorder since. What was undone is not there. An empty text: not known.
select f.ref, f.lot_id, f.at::timestamptz as at, f.is_later, sum(f.qty)::integer as qty, l.lot_no, coalesce(l.exp_date::text, '')::text as expires,
  exists (select from stock.lot_change c where c.shop_id = l.shop_id and c.lot_id = l.id) as is_corrected
from (select m.ref, m.lot_id, (m.backorder_id is not null)::boolean as is_later, min(m.created_at) filter (where m.type = 'sale') as at, -sum(m.qty_delta / m.backorder_factor) as qty
  from stock.stock_movement m where m.shop_id = sqlc.arg(shop)::bigint and m.ref = any (sqlc.arg(refs)::text[]) and (m.type = 'sale' or m.backorder_id is not null)
  group by m.ref, m.lot_id, m.backorder_id, m.filled_by having sum(m.qty_delta) <> 0) f
join stock.lot l on l.shop_id = sqlc.arg(shop)::bigint and l.id = f.lot_id
group by f.ref, f.lot_id, f.at, f.is_later, l.lot_no, l.exp_date, l.shop_id, l.id order by f.is_later, f.lot_id, f.at;

-- name: ChangesOfLots :many
-- Every correction of these lots, the first one first. An empty text: not known.
select c.lot_id, c.created_at, coalesce(c.old_lot_no, '')::text as old_lot_no, coalesce(c.old_exp_date::text, '')::text as old_expires, coalesce(c.lot_no, '')::text as lot_no, coalesce(c.exp_date::text, '')::text as expires
from stock.lot_change c where c.shop_id = sqlc.arg(shop)::bigint and c.lot_id = any (sqlc.arg(lots)::bigint[]) order by c.lot_id, c.version;

-- name: LockLots :exec
select l.id from stock.lot l where l.shop_id = sqlc.arg(shop)::bigint and l.id = any (sqlc.arg(lots)::bigint[]) order by l.id for no key update;

-- name: Balances :many
select b.lot_id, b.status, b.qty from stock.stock_balance b where b.shop_id = sqlc.arg(shop)::bigint and b.lot_id = any (sqlc.arg(lots)::bigint[]);

-- name: ListLots :many
-- The lots of a product in this shop with something left, in the order in which they are taken. An empty text: not
-- known.
select l.id, l.lot_no, coalesce(l.mfg_date::text, '')::text as made, coalesce(l.exp_date::text, '')::text as expires, stock.is_expired(l.exp_date)::boolean as is_expired, l.created_at,
  coalesce(trim_scale(l.unit_cost)::text, '')::text as unit_cost, b.sellable, b.quarantined, b.to_destroy
from stock.lot l cross join lateral (
  select coalesce(sum(b.qty) filter (where b.status = 'sellable'), 0)::integer as sellable, coalesce(sum(b.qty) filter (where b.status = 'quarantined'), 0)::integer as quarantined,
    coalesce(sum(b.qty) filter (where b.status = 'to_destroy'), 0)::integer as to_destroy
  from stock.stock_balance b where b.shop_id = l.shop_id and b.lot_id = l.id) b
where l.shop_id = sqlc.arg(shop)::bigint and l.product_id = sqlc.arg(product) and b.sellable + b.quarantined + b.to_destroy > 0
order by l.exp_date nulls last, l.id;

-- name: ListLotCosts :many
-- What one of each of these lots of this shop cost, in satang. An empty text: not known.
select l.id, coalesce(trim_scale(l.unit_cost)::text, '')::text as unit_cost from stock.lot l where l.shop_id = sqlc.arg(shop)::bigint and l.id = any (sqlc.arg(lots)::bigint[]) order by l.id;

-- name: ListEmptyLots :many
-- The lots of a product in this shop with nothing left in any part, the last to come in first, before that lot when there is one. An empty text: not known.
select l.id, l.lot_no, coalesce(l.mfg_date::text, '')::text as made, coalesce(l.exp_date::text, '')::text as expires, stock.is_expired(l.exp_date)::boolean as is_expired, l.created_at
from stock.lot l where l.shop_id = sqlc.arg(shop)::bigint and l.product_id = sqlc.arg(product) and (sqlc.narg(before)::bigint is null or l.id < sqlc.narg(before)::bigint)
  and not exists (select from stock.stock_balance b where b.shop_id = l.shop_id and b.lot_id = l.id and b.qty > 0)
order by l.id desc limit sqlc.arg(most)::integer;

-- name: ListBalances :many
-- One row for each of these products, also for one that this shop never had. backordered: what bills took that no lot is
-- known of yet.
with lots as (
  select l.product_id, coalesce(sum(b.qty) filter (where b.status = 'sellable' and not stock.is_expired(l.exp_date)), 0)::bigint as can_take,
    coalesce(sum(b.qty) filter (where b.status = 'sellable' and stock.is_expired(l.exp_date)), 0)::bigint as expired,
    coalesce(sum(b.qty) filter (where b.status = 'quarantined'), 0)::bigint as quarantined, coalesce(sum(b.qty) filter (where b.status = 'to_destroy'), 0)::bigint as to_destroy
  from stock.lot l left join stock.stock_balance b on b.shop_id = l.shop_id and b.lot_id = l.id
  where l.shop_id = sqlc.arg(shop)::bigint and l.product_id = any (sqlc.arg(products)::bigint[]) group by l.product_id
), lacked as (
  select b.product_id, sum(o.qty)::bigint as qty
  from stock.backorder b join stock.backorder_left o on o.shop_id = b.shop_id and o.backorder_id = b.id where b.shop_id = sqlc.arg(shop)::bigint and b.product_id = any (sqlc.arg(products)::bigint[]) group by b.product_id)
select o.id::bigint as product_id, (lots.product_id is not null)::boolean as was_received, coalesce(lots.can_take, 0)::bigint as can_take, coalesce(lots.expired, 0)::bigint as expired,
  coalesce(lots.quarantined, 0)::bigint as quarantined, coalesce(lots.to_destroy, 0)::bigint as to_destroy, coalesce(lacked.qty, 0)::bigint as backordered
from (select distinct unnest(sqlc.arg(products)::bigint[]) as id) o left join lots on lots.product_id = o.id left join lacked on lacked.product_id = o.id order by o.id;

-- name: ListExpiring :many
-- A page of the lots of this shop with something left, the first to expire first. in_group is a group of the API, and within
-- how many days from today, the Thai day, it covers. after and after_day: the last lot of the page before, whatever happened to it since.
select l.id, l.product_id, l.lot_no, coalesce(l.exp_date::text, '')::text as expires, stock.is_expired(l.exp_date)::boolean as is_expired, coalesce(l.exp_date - sqlc.arg(today)::text::date, 0)::integer as days_left,
  b.sellable, b.quarantined, b.to_destroy
from stock.lot l join (
  select b.lot_id, coalesce(sum(b.qty) filter (where b.status = 'sellable'), 0)::integer as sellable, coalesce(sum(b.qty) filter (where b.status = 'quarantined'), 0)::integer as quarantined,
    coalesce(sum(b.qty) filter (where b.status = 'to_destroy'), 0)::integer as to_destroy
  from stock.stock_balance b where b.shop_id = sqlc.arg(shop)::bigint and b.qty > 0 group by b.lot_id) b on b.lot_id = l.id
where l.shop_id = sqlc.arg(shop)::bigint
  and case sqlc.arg(in_group)::text when 'expired' then stock.is_expired(l.exp_date) when 'unknown' then l.exp_date is null
    else not stock.is_expired(l.exp_date) and l.exp_date - sqlc.arg(today)::text::date <= sqlc.arg(within)::integer end
  and (sqlc.narg(after)::bigint is null or (coalesce(l.exp_date, 'infinity'), l.id) > (coalesce(sqlc.narg(after_day)::text::date, 'infinity'), sqlc.narg(after)::bigint))
order by l.exp_date nulls last, l.id limit sqlc.arg(most)::integer;

-- name: CountExpiring :one
-- How many lots each group of ListExpiring has, and which ones in_group has, with their days and numbers, as one short text.
select now()::timestamptz as as_of, count(*) filter (where stock.is_expired(l.exp_date)) as expired, count(*) filter (where l.exp_date is null) as unknown,
  count(*) filter (where not stock.is_expired(l.exp_date) and l.exp_date - sqlc.arg(today)::text::date <= 30) as within30,
  count(*) filter (where not stock.is_expired(l.exp_date) and l.exp_date - sqlc.arg(today)::text::date <= 60) as within60,
  count(*) filter (where not stock.is_expired(l.exp_date) and l.exp_date - sqlc.arg(today)::text::date <= 90) as within90,
  md5(coalesce(string_agg(format('%s %s %L', l.id, l.exp_date, l.lot_no), ' ' order by l.id) filter (where case sqlc.arg(in_group)::text when 'expired' then stock.is_expired(l.exp_date) when 'unknown' then l.exp_date is null
    else not stock.is_expired(l.exp_date) and l.exp_date - sqlc.arg(today)::text::date <= sqlc.arg(within)::integer end), ''))::text as version
from stock.lot l where l.shop_id = sqlc.arg(shop)::bigint and exists (select from stock.stock_balance b where b.shop_id = l.shop_id and b.lot_id = l.id and b.qty > 0);

-- name: HasMoved :one
select stock.has_moved(sqlc.arg(product))::boolean;

-- name: HadLot :one
select stock.had_lot(sqlc.arg(product))::boolean;

-- name: ReadLot :one
-- version is how often somebody corrected it. An empty text: not known.
select l.id, l.product_id, coalesce(l.lot_no, '')::text as lot_no, coalesce(l.mfg_date::text, '')::text as made, coalesce(l.exp_date::text, '')::text as expires, stock.is_expired(l.exp_date)::boolean as is_expired, l.created_at,
  (select coalesce(max(c.version), 0) from stock.lot_change c where c.shop_id = l.shop_id and c.lot_id = l.id)::integer as version
from stock.lot l where l.shop_id = sqlc.arg(shop)::bigint and l.id = sqlc.arg(id);

-- name: IsLotVoided :one
-- Whether the document that brought it in does not hold any more.
select exists (select from stock.stock_movement m join stock.stock_movement v on v.shop_id = m.shop_id and v.ref = m.ref and v.type = 'void'
  where m.shop_id = sqlc.arg(shop)::bigint and m.lot_id = sqlc.arg(lot) and m.type = 'receive');

-- name: IsExpired :one
select stock.is_expired(sqlc.arg(day)::text::date)::boolean;

-- name: CorrectLot :exec
-- Lock the lot first. The database keeps what it was and who is signed in, and changes the lot.
insert into stock.lot_change (lot_id, version, lot_no, mfg_date, exp_date, reason)
values (sqlc.arg(lot), sqlc.arg(version), sqlc.narg(lot_no), sqlc.narg(made)::text::date, sqlc.narg(expires)::text::date, sqlc.arg(reason));

-- name: ListLotChanges :many
-- The newest first, before that version when there is one.
select c.version, coalesce(c.lot_no, '')::text as lot_no, coalesce(c.mfg_date::text, '')::text as made, coalesce(c.exp_date::text, '')::text as expires,
  coalesce(c.old_lot_no, '')::text as old_lot_no, coalesce(c.old_mfg_date::text, '')::text as old_made, coalesce(c.old_exp_date::text, '')::text as old_expires, c.reason, c.created_at, c.created_by
from stock.lot_change c where c.shop_id = sqlc.arg(shop)::bigint and c.lot_id = sqlc.arg(lot) and (sqlc.narg(before)::integer is null or c.version < sqlc.narg(before)::integer) order by c.version desc limit sqlc.arg(most)::integer;

-- name: SameLots :many
-- Other lots of the product with this number, whatever the case and the spaces, also those with nothing left, the newest first. Not those
-- of a line that was voided: it says nothing any more.
select l.id, coalesce(l.lot_no, '')::text as lot_no, coalesce(l.exp_date::text, '')::text as expires, l.created_at
from stock.lot l where l.shop_id = sqlc.arg(shop)::bigint and l.product_id = sqlc.arg(product) and l.id <> sqlc.arg(but) and lower(replace(l.lot_no, ' ', '')) = lower(replace(sqlc.arg(lot_no)::text, ' ', ''))
  and not exists (select from stock.stock_movement m join stock.stock_movement v on v.shop_id = m.shop_id and v.ref = m.ref and v.type = 'void' where m.shop_id = l.shop_id and m.lot_id = l.id and m.type = 'receive')
order by l.id desc limit sqlc.arg(most)::integer;

-- name: LotsOfLines :many
-- The lot that each of these lines of documents brought in, as it is now.
select m.ref, l.id, l.lot_no, coalesce(l.mfg_date::text, '')::text as made, coalesce(l.exp_date::text, '')::text as expires,
  (select coalesce(max(c.version), 0) from stock.lot_change c where c.shop_id = l.shop_id and c.lot_id = l.id)::integer as version
from stock.stock_movement m join stock.lot l on l.shop_id = m.shop_id and l.id = m.lot_id
where m.shop_id = sqlc.arg(shop)::bigint and m.type = 'receive' and m.ref = any (sqlc.arg(refs)::text[]);

-- name: NamesOfLots :many
-- What tells these lots apart, as it is now. An empty day: not known.
select l.id, l.product_id, l.lot_no, coalesce(l.mfg_date::text, '')::text as made, coalesce(l.exp_date::text, '')::text as expires from stock.lot l where l.shop_id = sqlc.arg(shop)::bigint and l.id = any (sqlc.arg(lots)::bigint[]);

-- name: IncompleteLines :many
-- The numbers of the lines of one kind of document whose lot has no number or no last day.
select split_part(m.ref, ':', 2)::bigint as line from stock.lot l join stock.stock_movement m on m.shop_id = l.shop_id and m.lot_id = l.id and m.type = 'receive'
where l.shop_id = sqlc.arg(shop)::bigint and (l.lot_no is null or l.exp_date is null) and split_part(m.ref, ':', 1) = sqlc.arg(kind)::text;

-- name: ListLotsForDevice :many
-- The lots of these products in this shop with something left, in the order in which they are taken. An empty text: not
-- known. No cost: a device keeps this.
select l.id, l.product_id, l.lot_no, coalesce(l.exp_date::text, '')::text as expires, b.sellable, b.quarantined, b.to_destroy
from stock.lot l join (
  select b.lot_id, coalesce(sum(b.qty) filter (where b.status = 'sellable'), 0)::integer as sellable, coalesce(sum(b.qty) filter (where b.status = 'quarantined'), 0)::integer as quarantined,
    coalesce(sum(b.qty) filter (where b.status = 'to_destroy'), 0)::integer as to_destroy
  from stock.stock_balance b where b.shop_id = sqlc.arg(shop)::bigint and b.qty > 0 group by b.lot_id) b on b.lot_id = l.id
where l.shop_id = sqlc.arg(shop)::bigint and l.product_id = any (sqlc.arg(products)::bigint[]) order by l.exp_date nulls last, l.id;

-- name: ListHeld :many
-- A page of the lots of this shop with something in the quarantine or waiting to be destroyed, by their numbers. An empty text: not known.
select l.id, l.product_id, l.lot_no, coalesce(l.exp_date::text, '')::text as expires, stock.is_expired(l.exp_date)::boolean as is_expired, b.quarantined, b.to_destroy
from stock.lot l join (
  select b.lot_id, coalesce(sum(b.qty) filter (where b.status = 'quarantined'), 0)::integer as quarantined, coalesce(sum(b.qty) filter (where b.status = 'to_destroy'), 0)::integer as to_destroy
  from stock.stock_balance b where b.shop_id = sqlc.arg(shop)::bigint and b.status <> 'sellable' and b.qty > 0 group by b.lot_id) b on b.lot_id = l.id
where l.shop_id = sqlc.arg(shop)::bigint and l.id > sqlc.arg(after)::bigint order by l.id limit sqlc.arg(most)::integer;

-- name: SameHeld :many
-- Only for Service.sameHeld, which leaves out what somebody has released since.
select o.id::bigint as of, e.lot_id::bigint as lot, e.is_now::boolean as is_now from unnest(sqlc.arg(lots)::bigint[]) o (id) cross join lateral stock.same_held(sqlc.arg(shop)::bigint, o.id) e order by 1, 2 desc;

-- name: KeptOnArrival :many
-- The lots of the products of these of which KeepApart put some apart right when they came in, with the line of the receipt. later: how many were put apart after that. released: how many of the first ones somebody let out for sure. What was let out
-- may be what had come there later, so only what is more than all of that counts.
select r.lot_id, r.ref, x.later::bigint as later, x.released::bigint as released
from stock.lot l join stock.stock_movement r on r.shop_id = l.shop_id and r.lot_id = l.id and r.type = 'receive' cross join lateral (
  select coalesce(-sum(o.qty) filter (where o.qty < 0), 0) as later, greatest(0, max(o.so_far)) as released from (
    select o.qty, sum(o.qty) over (order by o.id) as so_far from (
      select m.id, case when m.status = 'sellable' then m.qty_delta else -m.qty_delta end as qty from stock.stock_movement m where m.shop_id = l.shop_id and m.lot_id = l.id and m.ref <> r.ref
        and case when m.status = 'sellable' then m.type in ('quarantine_in', 'quarantine_out', 'to_destroy') else m.type = 'return' end) o) o) x
where l.shop_id = sqlc.arg(shop)::bigint and l.product_id in (select o.product_id from stock.lot o where o.shop_id = l.shop_id and o.id = any (sqlc.arg(lots)::bigint[]))
  and exists (select from stock.stock_movement k where k.shop_id = l.shop_id and k.lot_id = l.id and k.ref = r.ref and k.status <> 'sellable' and k.type <> 'void') order by r.lot_id;

-- name: HeldMoves :many
-- What went into the quarantine or what waits to be destroyed, or out of them, the newest first: up to most of each lot, before that
-- movement when there is one. only_in: only what went in, and what customers brought back after all else. One of stock.lot_move is there once, though it is two movements. An empty text: no part that is known here, see LotMove.
select x.* from unnest(sqlc.arg(lots)::bigint[]) o (id) cross join lateral (
  select m.id, m.lot_id, m.ref, m.type, abs(m.qty_delta)::integer as qty, coalesce(d.from_status, case when m.qty_delta < 0 then m.status end, '')::text as from_status,
    coalesce(d.to_status, case when m.qty_delta > 0 then m.status end, '')::text as to_status, coalesce(d.reason, m.reason, '')::text as reason, m.created_at, m.created_by
  from stock.stock_movement m left join stock.lot_move d on d.shop_id = m.shop_id and d.id = case when m.ref like 'stock.lot\_move:%' then split_part(m.ref, ':', 2)::bigint end
  where m.shop_id = sqlc.arg(shop)::bigint and m.lot_id = o.id and m.status <> 'sellable' and (d.id is null or m.status = case d.to_status when 'sellable' then d.from_status else d.to_status end)
    and (sqlc.narg(before)::bigint is null or m.id < sqlc.narg(before)::bigint) and (not sqlc.arg(only_in)::boolean or m.qty_delta > 0)
  order by sqlc.arg(only_in)::boolean and m.type = 'return', m.id desc limit sqlc.arg(most)::integer) x order by x.lot_id, sqlc.arg(only_in)::boolean and x.type = 'return', x.id desc;

-- name: FindLotMove :one
select d.id, d.lot_id, d.from_status, d.to_status, d.qty, d.reason, d.created_at from stock.lot_move d where d.shop_id = sqlc.arg(shop)::bigint and d.event_id = sqlc.arg(event);

-- name: AddLotMove :one
-- No row: this shop has another one with this event.
insert into stock.lot_move (lot_id, event_id, from_status, to_status, qty, reason) values (sqlc.arg(lot), sqlc.arg(event), sqlc.arg(from_status), sqlc.arg(to_status), sqlc.arg(qty), sqlc.arg(reason))
on conflict (shop_id, event_id) do nothing returning id, created_at;

-- name: EndTakenBack :many
-- What waits now of the backorder that this end is of, when somebody took the end back. No row: nobody did.
select coalesce(o.qty, 0)::integer as waits from stock.backorder_drop u left join stock.backorder_left o on o.shop_id = u.shop_id and o.backorder_id = u.backorder_id
where u.shop_id = sqlc.arg(shop)::bigint and u.undoes_id = sqlc.arg(id)::bigint and u.kind = 'waits_again';

-- name: ListChosenLots :many
-- The lots that people chose for backorders although the program had something against them: first those with more against them than that the lot came in after the sale, as one press for a receipt can add 200 with only that (BUY-04/S127), and then the newest. undone: how many went back to the lot since. total: of all that the filters let through. An empty text: not known.
select f.id, b.product_id, b.sold_at, coalesce(b.box_expires_on::text, '')::text as on_box, coalesce(l.lot_no, '')::text as lot_no, coalesce(l.received_on::text, '')::text as received_on,
  ((l.created_at at time zone 'Asia/Bangkok')::date::text)::text as recorded_on, f.qty, f.unfit, f.created_at, f.created_by, count(*) over () as total,
  coalesce((select sum(v.qty_delta / v.backorder_factor) from stock.stock_movement v where v.shop_id = f.shop_id and v.filled_by = 'stock.backorder_fill:' || f.id and v.type = 'void'), 0)::integer as undone
from stock.backorder_fill f join stock.backorder b on b.shop_id = f.shop_id and b.id = f.backorder_id join stock.lot l on l.shop_id = f.shop_id and l.id = f.lot_id
where f.shop_id = sqlc.arg(shop)::bigint and cardinality(f.unfit) > 0 and (sqlc.narg(by)::bigint is null or f.created_by = sqlc.narg(by)::bigint) and f.created_at >= sqlc.arg(since) and f.created_at < sqlc.arg(until)
order by f.unfit <@ array['received_after_sale'], f.created_at desc, f.id desc limit sqlc.arg(most)::integer;
