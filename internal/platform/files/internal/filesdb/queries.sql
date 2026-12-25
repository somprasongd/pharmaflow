-- name: AddFile :one
select platform.add_file(sqlc.arg(kind)::text, sqlc.arg(storage_key)::text, sqlc.arg(mime)::text, sqlc.arg(size)::bigint, sqlc.narg(encryption_key)::bytea)::bigint as id;

-- name: OpenFile :one
-- No row: there is no such file for this shop.
select f.storage_key::text as storage_key, f.mime::text as mime, f.encryption_key::bytea as encryption_key
from platform.open_file(sqlc.arg(id)::bigint, sqlc.arg(kind)::text) f;
