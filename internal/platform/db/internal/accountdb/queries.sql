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

-- name: SetLimit :exec
-- How long one statement may take, for a transaction without a scope.
select set_config('statement_timeout', '30s', true);

-- name: PlanEachTime :exec
select set_config('plan_cache_mode', 'force_custom_plan', true);

-- name: SetJob :exec
-- Who works and how long one statement may take, for a transaction without a shop.
select set_config('pf.job', sqlc.arg(job)::text, true), set_config('statement_timeout', '30s', true);

-- name: ShopsOf :many
select org.shops_of(sqlc.arg(staff)::bigint)::bigint;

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
-- True when every account may call a function of ours that runs as the owner, as in a backup that was restored without
-- its rights (pg_restore -x). No migration leaves one like that (db/S11). Ours is what is in the schemas that belong to
-- the owner of the schema platform: a cloud database can have others.
select exists (
  select from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspowner = (select o.nspowner from pg_catalog.pg_namespace o where o.nspname = 'platform')
    and n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and p.prosecdef
    and exists (select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)
);

-- name: WithoutRowSecurity :many
-- The first table of ours that must have row security and has not, as in a backup that was restored with
-- --no-policies. No migration leaves one like that (db/S11).
select format('%I.%I', n.nspname, c.relname)::text from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where n.nspowner = (select o.nspowner from pg_catalog.pg_namespace o where o.nspname = 'platform')
  and n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and c.relkind in ('r', 'p') and not c.relrowsecurity
  and (n.nspname = 'org' or exists (select from pg_catalog.pg_attribute a where a.attrelid = c.oid and not a.attisdropped
    and a.attname in ('shop_id', 'legal_entity_id', 'organization_id')))
order by 1 limit 1;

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

-- name: HasVersions :one
-- False before the first migrate. To ask goose would create its table.
select exists (select from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'goose_db_version');

-- name: HasExtensions :one
-- False also when none is named.
select coalesce(bool_and(exists (select from pg_catalog.pg_extension e where e.extname = wanted.extension)), false)::bool
from unnest(sqlc.arg(names)::text[]) wanted (extension);

-- name: OwnerMustRun :many
-- The owner of the database and all that this account must run before an account that is not the owner can migrate:
-- the right to create schemas and extensions, when a missing migration does that (needsCreate in db.go), the right to
-- create the first table in public, and the right that CloseDatabase cannot take away.
select format('%s รัน: %s', pg_get_userbyid(d.datdba), must.run)::text from pg_catalog.pg_database d
  cross join (select not exists (select from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'goose_db_version') as is_first) this
  cross join lateral (select concat_ws('; ',
    case when sqlc.arg(creates)::bool and not has_database_privilege(session_user, d.oid, 'create')
      then format('grant create on database %I to %I', d.datname, session_user) end,
    case when this.is_first and not has_schema_privilege(session_user, 'public', 'create')
      then format('grant create on schema public to %I', session_user) end,
    case when has_database_privilege(sqlc.arg(app)::text, d.oid, 'temporary')
      then format('revoke temporary on database %I from public, %I', d.datname, sqlc.arg(app)::text) end) as run) must
where d.datname = current_database() and not pg_has_role(session_user, d.datdba, 'usage') and must.run <> '';

-- name: CloseDatabase :exec
select platform.close_database();

-- name: ReadPoint :one
-- See db.PointOf. The epoch is made of what no backup has in it: the cluster, the database in it, the line of its
-- history, which is another one after a restore to an earlier time, and the first table that migrate made.
select md5(concat_ws(' ', (select c.system_identifier from pg_catalog.pg_control_system() c), (select d.oid from pg_catalog.pg_database d where d.datname = current_database()),
    left(pg_walfile_name(pg_current_wal_lsn()), 8), 'public.goose_db_version'::regclass::oid))::text as epoch,
  pg_snapshot_xmin(pg_current_snapshot())::text::bigint as position, clock_timestamp()::timestamptz as at,
  (select i.id from platform.installation i)::text as installation;
