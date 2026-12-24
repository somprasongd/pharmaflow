-- name: Say :execrows
-- What the triggers write with each changed row. It ends with the transaction. No row means that the
-- transaction already said it.
select set_config('pf.action', sqlc.arg(action)::text, true), set_config('pf.reason', sqlc.arg(reason)::text, true)
where coalesce(current_setting('pf.action', true), '') = '';

-- name: AddEvent :exec
select platform.trace_event(sqlc.arg(action)::text, nullif(sqlc.arg(reason)::text, ''), nullif(sqlc.arg(entity)::text, ''), nullif(sqlc.arg(id)::bigint, 0));
