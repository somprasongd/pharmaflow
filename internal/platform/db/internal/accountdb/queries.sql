-- name: SetScope :execrows
-- What row security and the audit log read, and how long one statement may take. It ends with the transaction: the next
-- user of the connection may be another shop. The legal entity comes from the database, never from
-- the request. No row means that there is no such shop.
select set_config('pf.organization_id', s.organization_id::text, true),
  set_config('pf.legal_entity_id', s.legal_entity_id::text, true),
  set_config('pf.shop_id', sqlc.arg(shop)::bigint::text, true),
  set_config('pf.shop_ids', array[sqlc.arg(shop)::bigint]::text, true),
  set_config('pf.staff_id', coalesce(nullif(sqlc.arg(staff)::bigint, 0)::text, ''), true),
  set_config('pf.device_id', coalesce(nullif(sqlc.arg(device)::bigint, 0)::text, ''), true),
  set_config('pf.job', sqlc.arg(job)::text, true),
  set_config('pf.action', '', true), set_config('pf.reason', '', true), -- audit.Do says these
  set_config('statement_timeout', '30s', true)
from org.scope_of(sqlc.arg(shop)::bigint) s;

-- name: IsTooStrong :one
-- True for an account that has a right that the server does not need, owns anything in this database, or is a member of
-- another account. Each of these can be a way around row security.
select exists (
  select from pg_catalog.pg_roles me where me.rolname = session_user
    and (me.rolsuper or me.rolbypassrls or me.rolreplication or me.rolcreaterole or me.rolcreatedb
      or exists (select from pg_catalog.pg_roles r where r.oid <> me.oid and pg_has_role(me.oid, r.oid, 'member'))
      or exists (select from pg_catalog.pg_shdepend d
        join pg_catalog.pg_database here on here.datname = current_database()
          and (d.dbid = here.oid or d.classid = 'pg_catalog.pg_database'::regclass and d.objid = here.oid)
        where d.refclassid = 'pg_catalog.pg_authid'::regclass and d.refobjid = me.oid and d.deptype = 'o'))
);

-- name: IsAccount :one
select session_user = sqlc.arg(name)::text;

-- name: HasAccount :one
select exists (select from pg_catalog.pg_roles where rolname = sqlc.arg(name)::text);

-- name: LostRights :one
-- True in a backup that was restored without its rights (pg_restore -x): there every account may call the functions
-- that run as the owner. No migration leaves one like that (db/S11), so a database that was only migrated is never this.
select exists (
  select from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('platform', 'org') and p.prosecdef
    and exists (select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)
);

-- name: IsMigrated :one
-- False too when the migration that lets this account look at the version did not run yet, and in a copy
-- where this account may create temporary types: Migrate takes that away.
select exists (
  select from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'goose_db_version' and has_table_privilege(c.oid, 'select')
    and not has_database_privilege(current_database(), 'temporary')
);

-- name: OtherOwner :many
-- The owner of the tables, when that is another account. No other account, not even an administrator, may change
-- rows without saying why (platform.trace), so its upgrade would stop halfway.
select pg_get_userbyid(c.relowner)::text from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'goose_db_version' and pg_get_userbyid(c.relowner) <> session_user;

-- name: MustBeClosed :many
-- The owner of the database and what that account must run, when CloseDatabase would fail for this one. Taking
-- the right away needs nothing but being the owner, and gives nothing to the account that migrates.
select format('%s รัน: revoke temporary on database %I from public, %I', pg_get_userbyid(d.datdba), d.datname, sqlc.arg(app)::text)::text from pg_catalog.pg_database d
where d.datname = current_database() and not pg_has_role(session_user, d.datdba, 'usage')
  and has_database_privilege(sqlc.arg(app)::text, d.oid, 'temporary');

-- name: CloseDatabase :exec
select platform.close_database();
