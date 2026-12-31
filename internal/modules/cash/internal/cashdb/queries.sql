-- name: LockPlan :exec
-- Before ReadPlan when it is to change: there may be no row to lock.
select pg_advisory_xact_lock(hashtextextended('cash.cutoff_plan', sqlc.arg(shop)::bigint));

-- name: ReadPlan :many
-- One row for each time, and one without a time when there is none. The only place with what holds in a shop that never saved a plan.
select coalesce(p.mode, 'cut')::text as mode, coalesce(p.count_minutes, 30)::smallint as count_minutes, coalesce(p.version, 0)::integer as version, t.minute, t.weekdays, t.is_on,
  greatest(t.created_at, p.mode_changed_at)::timestamptz as since
from (select sqlc.arg(shop)::bigint as shop_id) s left join cash.cutoff_plan p on p.shop_id = s.shop_id left join cash.shift_cutoff t on t.shop_id = p.shop_id
order by t.minute, t.weekdays;

-- name: SavePlan :exec
insert into cash.cutoff_plan as p (mode, count_minutes, updated_by) values (sqlc.arg(mode), sqlc.arg(count_minutes), sqlc.arg(by)::bigint)
on conflict (shop_id) do update set mode = excluded.mode, count_minutes = excluded.count_minutes, version = p.version + 1, updated_at = now(), updated_by = excluded.updated_by,
  mode_changed_at = case when p.mode <> excluded.mode then clock_timestamp() else p.mode_changed_at end;

-- name: RemoveTime :exec
delete from cash.shift_cutoff where shop_id = sqlc.arg(shop) and minute = sqlc.arg(minute) and weekdays = sqlc.arg(weekdays);

-- name: AddTime :exec
insert into cash.shift_cutoff (minute, weekdays, is_on, created_by) values (sqlc.arg(minute), sqlc.arg(weekdays), sqlc.arg(is_on), sqlc.arg(by)::bigint);
