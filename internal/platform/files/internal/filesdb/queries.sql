-- name: ClaimFile :one
-- 0: not now.
select coalesce(platform.claim_file(sqlc.arg(storage_key)::text, sqlc.arg(removing)::boolean), 0)::bigint as claim;

-- name: EndRemoval :exec
select platform.end_removal(sqlc.arg(claim)::bigint);

-- name: AddFile :one
-- 0: the claim is over.
select coalesce(platform.add_file(sqlc.arg(claim)::bigint, sqlc.arg(kind)::text, sqlc.arg(storage_key)::text, sqlc.arg(mime)::text, sqlc.arg(size)::bigint, sqlc.narg(encryption_key)::bytea), 0)::bigint as id;

-- name: OpenFile :one
-- No row: there is no such file for this shop.
select f.storage_key::text as storage_key, f.mime::text as mime, f.encryption_key::bytea as encryption_key
from platform.open_file(sqlc.arg(id)::bigint, sqlc.arg(kind)::text) f;
