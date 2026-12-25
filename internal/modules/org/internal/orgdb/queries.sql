-- name: Working :one
-- What decides the rights of one person in the shop of this transaction today. No row: closed, or not there. Each
-- role has its last day in last_days, "" for none.
select s.licensed, s.sales_scope, org.today()::text as today,
  array(select p.role from org.staff_shop p where p.shop_id = org.shop() and p.staff_id = s.id
    and (p.valid_until is null or p.valid_until >= org.today()) order by p.role)::text[] as roles,
  array(select coalesce(p.valid_until::text, '') from org.staff_shop p where p.shop_id = org.shop() and p.staff_id = s.id
    and (p.valid_until is null or p.valid_until >= org.today()) order by p.role)::text[] as last_days,
  array(select c.permission from org.staff_permission c where c.shop_id = org.shop() and c.staff_id = s.id and c.allowed)::text[] as given,
  array(select c.permission from org.staff_permission c where c.shop_id = org.shop() and c.staff_id = s.id and not c.allowed)::text[] as taken
from org.staff s where s.id = sqlc.arg(staff) and s.active;

-- name: ListStaff :many
-- Everyone who works or worked in this shop. Somebody of another shop only is not here.
select s.id, s.name, s.license_no, s.active, s.sales_scope, s.version, org.owns_other_shops_of(s.id)::boolean as mine,
  org.today()::text as today
from org.staff s where exists (select from org.staff_shop p where p.shop_id = org.shop() and p.staff_id = s.id)
order by s.active desc, s.name, s.id;

-- name: ListRoles :many
select p.staff_id, p.role, coalesce(p.valid_until::text, '')::text as valid_until from org.staff_shop p where p.shop_id = org.shop()
order by p.staff_id, array_position(array['owner', 'pharmacist', 'assistant', 'accountant'], p.role);

-- name: ListPermissions :many
select c.staff_id, c.permission, c.allowed from org.staff_permission c where c.shop_id = org.shop() order by c.staff_id, c.permission;

-- name: LockPeople :exec
-- In one order, whoever asks.
select s.id from org.staff s where s.id = any (sqlc.arg(people)::bigint[]) order by s.id for no key update;

-- name: ReadStaff :one
-- After LockPeople, so that two people who save the same person come one after the other.
select s.id, s.name, s.license_no, s.active, s.sales_scope, s.version, org.owns_other_shops_of(s.id)::boolean as mine
from org.staff s where s.id = sqlc.arg(staff) and exists (select from org.staff_shop p where p.shop_id = org.shop() and p.staff_id = s.id);

-- name: RolesOf :many
select p.role, coalesce(p.valid_until::text, '')::text as valid_until from org.staff_shop p where p.shop_id = org.shop() and p.staff_id = sqlc.arg(staff) order by p.role;

-- name: PermissionsOf :many
select c.permission, c.allowed from org.staff_permission c where c.shop_id = org.shop() and c.staff_id = sqlc.arg(staff) order by c.permission;

-- name: NameIsTaken :one
-- Two people with one name in a shop cannot be told apart on a bill. org.keep_name holds it at the same moment too.
select exists (select from org.staff s join org.staff_shop p on p.staff_id = s.id
  where p.shop_id = org.shop() and (p.valid_until is null or p.valid_until >= org.today()) and s.active
    and org.plain_text(s.name) = org.plain_text(sqlc.arg(name)) and s.id <> sqlc.arg(staff));

-- name: AddStaff :one
insert into org.staff (organization_id, name, license_no, sales_scope, created_by, updated_by)
values (org.organization(), sqlc.arg(name), sqlc.narg(license_no), sqlc.arg(sales_scope), sqlc.arg(by)::bigint, sqlc.arg(by)::bigint) returning id;

-- name: SaveStaff :exec
update org.staff set name = sqlc.arg(name), license_no = sqlc.narg(license_no), sales_scope = sqlc.arg(sales_scope), active = sqlc.arg(active),
  version = version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint where id = sqlc.arg(staff);

-- name: SaveRole :exec
insert into org.staff_shop (shop_id, staff_id, role, valid_until, created_by, updated_by)
values (org.shop(), sqlc.arg(staff), sqlc.arg(role), sqlc.narg(valid_until)::text::date, sqlc.arg(by)::bigint, sqlc.arg(by)::bigint)
on conflict (shop_id, staff_id, role) do update set valid_until = excluded.valid_until, updated_at = now(), updated_by = excluded.updated_by
  where staff_shop.valid_until is distinct from excluded.valid_until;

-- name: DropRoles :exec
delete from org.staff_shop where shop_id = org.shop() and staff_id = sqlc.arg(staff) and role <> all (sqlc.arg(keep)::text[]);

-- name: SavePermission :exec
insert into org.staff_permission (shop_id, staff_id, permission, allowed, created_by, updated_by)
values (org.shop(), sqlc.arg(staff), sqlc.arg(permission), sqlc.arg(allowed), sqlc.arg(by)::bigint, sqlc.arg(by)::bigint)
on conflict (shop_id, staff_id, permission) do update set allowed = excluded.allowed, updated_at = now(), updated_by = excluded.updated_by
  where staff_permission.allowed is distinct from excluded.allowed;

-- name: DropPermissions :exec
delete from org.staff_permission where shop_id = org.shop() and staff_id = sqlc.arg(staff) and permission <> all (sqlc.arg(keep)::text[]);
