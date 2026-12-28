-- name: ClaimFile :one
-- 0: not now.
select coalesce(platform.claim_file(sqlc.arg(storage_key)::text), 0)::bigint as claim;

-- name: ClaimRemoval :one
-- 0: not now.
select coalesce(platform.claim_removal(sqlc.arg(storage_key)::text), 0)::bigint as claim;

-- name: EndRemoval :exec
select platform.end_removal(sqlc.arg(claim)::bigint);

-- name: AddFile :one
-- 0: the claim is over.
select coalesce(platform.add_file(sqlc.arg(claim)::bigint, sqlc.arg(kind)::text, sqlc.arg(storage_key)::text, sqlc.arg(mime)::text, sqlc.arg(size)::bigint, sqlc.narg(encryption_key)::bytea), 0)::bigint as id;

-- name: OpenFile :one
-- No row: there is no such file for this shop.
select f.storage_key::text as storage_key, f.mime::text as mime, f.encryption_key::bytea as encryption_key
from platform.open_file(sqlc.arg(id)::bigint, sqlc.arg(kind)::text) f;

-- name: BeginCheck :one
-- Goes on with the comparison that is not finished, or begins one when the last began a week ago. No row: nothing to do
-- now, or another program does it. A time in the future comes from a clock that was set back, and does not count. After a
-- backup was restored, and the first time, everything begins anew. When many files were missing, busy_until says when.
-- Until it ends, the outcome is not known.
with last as (
  select c.*, c.epoch is null or (c.written::text::numeric % 4294967296)::text is distinct from c.xmin::text as restored from platform.file_check c for update
), this as (
  select l.*, l.restored or l.started_at is null or l.finished_at is not null as fresh from last l
  where l.restored or (l.busy_until is null or l.busy_until not between now() and now() + interval '1 day')
    and (l.finished_at is null or l.outcome = 'many_missing' or l.started_at not between now() - interval '7 days' and now())
)
update platform.file_check c set written = pg_current_xact_id(), turn = this.turn + 1, busy_until = now() + interval '1 hour',
  epoch = case when this.restored then gen_random_uuid() else this.epoch end, marker = case when not this.restored then this.marker end,
  started_at = case when this.fresh then now() else this.started_at end, finished_at = null, outcome = null, files = null, loose = null, let_go = null, removed = null, removal_ended_at = null,
  alone = case when not this.fresh then this.alone end,
  after_id = case when this.fresh then 0 else this.after_id end,
  rows_checked = case when this.fresh then 0 else this.rows_checked end,
  missing = case when this.fresh then 0 else this.missing end, damaged = case when this.fresh then 0 else this.damaged end,
  unreadable = case when this.fresh then 0 else this.unreadable end
from this
returning c.turn, c.started_at::timestamptz as started_at, c.epoch, c.marker, c.after_id,
  c.rows_checked::bigint as rows_checked, c.missing::bigint as missing, c.damaged::bigint as damaged,
  c.unreadable::bigint as unreadable;

-- name: NewMarker :one
-- Another number in every round, or two copies of one database would take each other's for their own. No row: another
-- program went on with the comparison.
update platform.file_check set written = pg_current_xact_id(), marker = gen_random_uuid(), alone = coalesce(alone, true) and sqlc.arg(alone)::boolean
where turn = sqlc.arg(turn)::bigint returning marker;

-- name: SaveCheck :execrows
-- For so many seconds nobody else may go on. Finished says that this was the last of it. No row: another program went on with it.
update platform.file_check set written = pg_current_xact_id(), busy_until = now() + sqlc.arg(seconds)::bigint * interval '1 second',
  finished_at = case when sqlc.arg(finished)::boolean then now() end, outcome = sqlc.narg(outcome)::text,
  after_id = sqlc.arg(after_id)::bigint, files = sqlc.narg(files)::bigint, loose = sqlc.narg(loose)::bigint, let_go = sqlc.narg(let_go)::bigint,
  rows_checked = sqlc.arg(rows_checked)::bigint, missing = sqlc.arg(missing)::bigint, damaged = sqlc.arg(damaged)::bigint,
  unreadable = sqlc.arg(unreadable)::bigint
where turn = sqlc.arg(turn)::bigint;

-- name: NoteFiles :one
select platform.note_files(sqlc.arg(names)::text[], sqlc.arg(modified)::timestamptz[], sqlc.arg(seen)::timestamptz, sqlc.arg(epoch)::uuid)::bigint as loose;

-- name: FilesToCheck :many
select f.id::bigint as id, f.storage_key::text as storage_key from platform.files_to_check(sqlc.arg(after)::bigint) f;

-- name: ForgetFiles :exec
select platform.forget_files(sqlc.arg(seen)::timestamptz);

-- name: FilesLetGo :one
select platform.files_let_go()::bigint as let_go;

-- name: BeginRemoval :one
-- No row: the last comparison is not finished, its files were removed, or another program does it. Two hours are more
-- than one part takes and the claims it leaves when the program is killed. After them the next one can go on.
update platform.file_check set written = pg_current_xact_id(), busy_until = now() + interval '2 hours', removed = coalesce(removed, 0)
where finished_at is not null and removal_ended_at is null and (busy_until is null or busy_until not between now() and now() + interval '1 day')
  and (written::text::numeric % 4294967296)::text = xmin::text -- not after a restore
returning started_at::timestamptz as started_at, marker, coalesce(kept_because, '')::text as kept_because, coalesce(loose, 0)::bigint as loose;

-- name: FilesToRemove :many
select f.storage_key::text as storage_key from platform.files_to_remove() f;

-- name: FileRemoved :exec
select platform.file_removed(sqlc.arg(claim)::bigint);

-- name: SaveRemoval :one
-- For so many seconds nobody goes on with it. No row: the next comparison began meanwhile, or a backup was
-- restored, and that must stay visible.
update platform.file_check set written = pg_current_xact_id(), busy_until = now() + sqlc.arg(seconds)::bigint * interval '1 second',
  removal_ended_at = case when sqlc.arg(ended)::boolean then now() end, alone = alone and sqlc.arg(alone)::boolean
where started_at = sqlc.arg(started_at)::timestamptz and (written::text::numeric % 4294967296)::text = xmin::text
returning removed::bigint as removed;

-- name: SamePicture :one
select platform.same_picture(sqlc.arg(id)::bigint, sqlc.arg(storage_key)::text)::boolean as same;

-- name: DropFile :exec
select platform.drop_file(sqlc.arg(id)::bigint);

-- name: FilesAdded :one
select a.mine::bigint as mine, a.shop::bigint as shop, a.my_seconds::integer as my_seconds, a.shop_seconds::integer as shop_seconds
from platform.files_added(sqlc.arg(kind)::text) a;

-- name: PicturesAdded :one
select a.files::bigint as files, a.seconds::integer as seconds from platform.pictures_added() a;
