-- name: Say :execrows
-- What the triggers write with each changed row. It ends with the transaction. No row means that the
-- transaction already said it.
select set_config('pf.action', sqlc.arg(action)::text, true), set_config('pf.reason', sqlc.arg(reason)::text, true)
where coalesce(current_setting('pf.action', true), '') = '';

-- name: AddEvent :exec
select platform.trace_event(sqlc.arg(action)::text, nullif(sqlc.arg(reason)::text, ''), nullif(sqlc.arg(entity)::text, ''), nullif(sqlc.arg(id)::bigint, 0));

-- name: MayCreateTemporary :one
-- True only when this account can read the version: without that, no migration that matters here has run.
select exists (
  select from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'goose_db_version' and has_table_privilege(c.oid, 'select')
    and has_database_privilege(current_database(), 'temporary')
);

-- name: OfShop :many
select t.nr::bigint as nr, t.place::bigint as place, t.of_rows::bigint as of_rows, t.saved_at::timestamptz as saved_at, coalesce(t.staff_id, 0)::bigint as staff_id, coalesce(t.device_id, 0)::bigint as device_id,
  t.action::text as action, coalesce(t.reason, '')::text as reason, t.change::text as change, coalesce(t.entity, '')::text as entity, coalesce(t.entity_id, 0)::bigint as entity_id,
  coalesce(t.before, '{}')::jsonb as before, coalesce(t.after, '{}')::jsonb as after, coalesce(t.other_columns, '{}')::text[] as other_columns
from platform.shop_trace(sqlc.arg(shown)::jsonb, sqlc.arg(actions)::text[], sqlc.narg(since)::timestamptz, sqlc.narg(until)::timestamptz, sqlc.narg(staff)::bigint,
  sqlc.narg(tables)::text[], sqlc.narg(before_or_at)::timestamptz, sqlc.arg(skip)::integer, sqlc.arg(saves)::integer) t
order by nr, place;
