-- name: Add :exec
-- Where it belongs comes from the transaction, never from the caller. The time is the table's default.
insert into platform.audit_log (organization_id, legal_entity_id, shop_id, staff_id, job, device_id,
  action, entity, entity_id, before, after, reason)
values (org.organization(), case when sqlc.arg(of_entity)::boolean then org.legal_entity() end,
  case when sqlc.arg(of_shop)::boolean then org.shop() end, nullif(sqlc.arg(staff)::bigint, 0),
  nullif(sqlc.arg(job)::text, ''), nullif(sqlc.arg(device)::bigint, 0), sqlc.arg(action), sqlc.arg(entity),
  nullif(sqlc.arg(id)::bigint, 0), sqlc.narg(before), sqlc.narg(after), nullif(sqlc.arg(reason)::text, ''));
