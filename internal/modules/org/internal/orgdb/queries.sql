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

-- name: PeopleAt :many
-- What decided the rights of these people in this shop at a time that is over, for those whom somebody had added by then.
-- is_changed: somebody saved one of the three since, and what it was is not known. A role or right that is taken away leaves
-- no row here, but whoever does that saves the person too (changeStaff).
select s.id, s.active, s.licensed,
  (greatest(s.updated_at, (select max(p.updated_at) from org.staff_shop p where p.shop_id = org.shop() and p.staff_id = s.id),
    (select max(c.updated_at) from org.staff_permission c where c.shop_id = org.shop() and c.staff_id = s.id)) > sqlc.arg(at)::timestamptz)::boolean as is_changed,
  array(select p.role from org.staff_shop p where p.shop_id = org.shop() and p.staff_id = s.id
    and (p.valid_until is null or p.valid_until >= (sqlc.arg(at)::timestamptz at time zone 'Asia/Bangkok')::date))::text[] as roles,
  array(select c.permission from org.staff_permission c where c.shop_id = org.shop() and c.staff_id = s.id and c.allowed)::text[] as given,
  array(select c.permission from org.staff_permission c where c.shop_id = org.shop() and c.staff_id = s.id and not c.allowed)::text[] as taken
from org.staff s where s.id = any (sqlc.arg(people)::bigint[]) and s.created_at <= sqlc.arg(at)::timestamptz;

-- name: NotAddedBy :many
-- Also the numbers that nobody has yet.
select n::bigint as id from unnest(sqlc.arg(people)::bigint[]) n where not exists (select from org.staff s where s.id = n and s.created_at <= sqlc.arg(at)::timestamptz);

-- name: ListStaff :many
-- Everyone who works or worked in this shop. Somebody of another shop only is not here.
select s.id, s.name, s.license_no, s.active, s.sales_scope, s.version, org.owns_other_shops_of(s.id)::boolean as mine,
  org.today()::text as today
from org.staff s where exists (select from org.staff_shop p where p.shop_id = org.shop() and p.staff_id = s.id)
order by s.name, s.id;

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

-- name: SessionOf :one
select s.shop_id::bigint as shop_id, s.device_id::bigint as device_id, s.session_id::bigint as session_id,
  coalesce(s.unlock_id, 0)::bigint as unlock_id, coalesce(s.staff_id, 0)::bigint as staff_id from org.session_of(sqlc.arg(token_hash)::bytea) s;

-- name: BeginPassword :one
select coalesce(b.staff_id, 0)::bigint as staff_id, coalesce(b.password_hash, '')::text as password_hash, coalesce(b.device_id, 0)::bigint as device_id,
  b.wrong::bigint as wrong, coalesce(b.last_wrong, 'epoch')::timestamptz as last_wrong, b.at::timestamptz as at
from org.begin_password(sqlc.arg(login)::text, sqlc.arg(login_hash)::bytea, sqlc.arg(token_hash)::bytea) b;

-- name: EndPassword :exec
select org.end_password(sqlc.arg(login_hash)::bytea, nullif(sqlc.arg(device)::bigint, 0), nullif(sqlc.arg(staff)::bigint, 0), sqlc.arg(was_right)::boolean);

-- name: IsPassword :one
-- Whether this is still the hash of the password of an owner. After LockPeople with that owner.
select org.is_password(sqlc.arg(staff)::bigint, sqlc.arg(hash)::text)::boolean;

-- name: ChangePassword :exec
select org.change_password(sqlc.arg(staff)::bigint, sqlc.arg(old)::text, sqlc.arg(new)::text);

-- name: CreateFirstShop :one
select org.create_first_shop(sqlc.arg(organization)::text, sqlc.arg(legal_entity)::text, sqlc.arg(shop)::text, sqlc.arg(owner)::text, sqlc.arg(login)::text, sqlc.arg(password_hash)::text)::bigint;

-- name: IsShopNeeded :one
-- Whether nothing was ever written to the table of the group. It is asked before there is a shop, when row security shows no
-- row. The size says so without another function of the owner, and nothing about the rows. After a first shop that failed half way it is false.
select (pg_relation_size('org.organization') = 0)::boolean as is_needed;

-- name: ShopName :one
select h.name from org.shop h where h.id = org.shop();

-- name: ShopNow :one
select h.name, h.legal_entity_id from org.shop h where h.id = org.shop();

-- name: LockDevices :exec
-- One browser signs in to a shop at a time: which code is free, and who uses a device, hold until the end.
select pg_advisory_xact_lock(hashtextextended('org.device', org.shop()));

-- name: ListDevices :many
-- In use: by another browser than the one with the session mine, which can still work there.
select d.id, d.code, d.name, exists (select from org.device_session s where s.shop_id = d.shop_id and s.device_id = d.id
  and s.id <> sqlc.arg(mine)::bigint and org.session_lives(s.shop_id, s.id)) as in_use
from org.device d where d.shop_id = org.shop() and d.revoked_at is null order by char_length(d.code), d.code;

-- name: CountDevices :one
-- Also the revoked ones: a code is never used again.
select count(*) from org.device d where d.shop_id = org.shop();

-- name: ReadDevice :one
select d.id, d.code, d.name, d.created_at from org.device d where d.shop_id = org.shop() and d.id = sqlc.arg(device) and d.revoked_at is null;

-- name: AddDevice :one
insert into org.device (shop_id, code, name, created_by, epoch) values (org.shop(), sqlc.arg(code), sqlc.arg(name), sqlc.arg(by), sqlc.arg(epoch)::text) returning id;

-- name: HasDevicesFromBefore :one
select exists (select from org.device d where d.shop_id = org.shop() and d.epoch <> sqlc.arg(epoch)::text);

-- name: DevicesOfDay :one
-- Those that this owner added, in every shop. After LockPeople. Hours: until fewer than most of them are from the last day. Others: in this shop,
-- that are not revoked.
select a.made::bigint as made, coalesce(ceil(extract(epoch from a.frees_at + interval '24 hours' - clock_timestamp()) / 3600), 0)::integer as hours,
  exists (select from org.device o where o.shop_id = org.shop() and o.revoked_at is null and o.id <> sqlc.arg(but)::bigint)::boolean as others
from org.devices_added(sqlc.arg(owner)::bigint, sqlc.arg(most)::integer) a;

-- name: ReadRegister :many
-- Every device of the shop, or one, also the revoked ones. Seen: when it was last signed in, or somebody last worked on it.
select d.id, d.code, d.name, d.version, d.revoked_at, r.name as revoked_by, d.revoked_reason,
  exists (select from org.device_session s where s.shop_id = d.shop_id and s.device_id = d.id and org.session_lives(s.shop_id, s.id))::boolean as signed_in,
  greatest((select max(s.created_at) from org.device_session s where s.shop_id = d.shop_id and s.device_id = d.id),
    (select max(u.active_at) from org.staff_unlock u where u.shop_id = d.shop_id and u.device_id = d.id))::timestamptz as seen_at
from org.device d left join org.staff r on r.id = d.revoked_by
where d.shop_id = org.shop() and (sqlc.arg(device)::bigint = 0 or d.id = sqlc.arg(device)::bigint) order by char_length(d.code), d.code;

-- name: RenameDevice :exec
update org.device set name = sqlc.arg(name), version = version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint
where shop_id = org.shop() and id = sqlc.arg(device);

-- name: RevokeDevice :exec
update org.device set revoked_at = now(), revoked_by = sqlc.arg(by)::bigint, revoked_reason = sqlc.arg(reason)::text,
  version = version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint
where shop_id = org.shop() and id = sqlc.arg(device);

-- name: WhoUsedDevice :many
-- Whose right PIN was typed there, or may have been, while it had no server. Also who left the shop: the PIN is the same in every shop.
-- org.pin_attempt has every right one, also those of org.device_event, but not of a pause. Of a pause everybody is here, right or not,
-- or this would tell which guess was right. A device says any staff_id: only people who are or were in this shop, as in ListStaff. Nobody typed a PIN for one that is opened.
select s.id, s.name from org.staff s where s.active and (exists (select from org.pin_attempt a
  where a.staff_id = s.id and a.at_shop_id = org.shop() and a.device_id = sqlc.arg(device) and a.result = 'right')
  or exists (select from org.staff_shop p where p.shop_id = org.shop() and p.staff_id = s.id) and (
    exists (select from org.device_event e where e.shop_id = org.shop() and e.device_id = sqlc.arg(device) and e.staff_id = s.id and e.kind <> 'opened' and (e.in_pause or e.result = 'unknown'))
    or exists (select from org.device_event_other o where o.shop_id = org.shop() and o.device_id = sqlc.arg(device) and o.staff_id = s.id)))
order by s.name, s.id;

-- name: AddSession :exec
insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (org.shop(), sqlc.arg(device), sqlc.arg(staff), sqlc.arg(token_hash));

-- name: EndSession :exec
-- Of a device, or the one with this id.
update org.device_session set ended_at = now(), ended_by = sqlc.arg(by)::bigint
where shop_id = org.shop() and ended_at is null and (device_id = sqlc.arg(device) or id = sqlc.arg(session));

-- name: LockSession :one
-- One PIN at a time on a device. Whoever ends the session now waits too, or was first and then there is no row.
select s.id from org.device_session s where s.shop_id = org.shop() and s.id = sqlc.arg(session) and s.ended_at is null for no key update;

-- name: IsRevoked :one
select org.is_revoked(sqlc.arg(token_hash)::bytea)::boolean as is_revoked;

-- name: LockSessionOfDevice :one
-- After LockPeople, like LockSession. Whoever revokes the device waits, or was first and then there is no row.
select s.id from org.device_session s where s.shop_id = org.shop() and s.device_id = sqlc.arg(device) and s.ended_at is null for no key update;

-- name: LockScreens :exec
-- Ends every unlock of sessions that have ended, and of this device. One that was idle for too long ended back then.
update org.staff_unlock u set
  locked_at = case when u.active_at + org.idle_limit(u.shop_id, u.staff_id) < now() then u.active_at + org.idle_limit(u.shop_id, u.staff_id) else now() end,
  locked_why = case when u.active_at + org.idle_limit(u.shop_id, u.staff_id) < now() then 'idle' else sqlc.arg(why)::text end
where u.shop_id = org.shop() and u.locked_at is null and (u.device_id = sqlc.arg(device)
  or exists (select from org.device_session s where s.shop_id = u.shop_id and s.id = u.session_id and s.ended_at is not null));

-- name: Unlock :exec
insert into org.staff_unlock (shop_id, device_id, session_id, staff_id) values (org.shop(), sqlc.arg(device), sqlc.arg(session), sqlc.arg(staff));

-- name: LockScreen :exec
update org.staff_unlock set locked_at = now(), locked_why = 'locked' where shop_id = org.shop() and id = sqlc.arg(unlock) and locked_at is null;

-- name: StayActive :exec
-- Not when it is too late already: the same limit as in org.session_of.
update org.staff_unlock set active_at = now() where shop_id = org.shop() and id = sqlc.arg(unlock) and locked_at is null
  and active_at between now() - org.idle_limit(shop_id, staff_id) - interval '30 seconds' and now() + interval '30 seconds';

-- name: ListPeople :many
-- Who may be chosen on a locked screen. Nothing else about them: nobody has said who they are yet.
select s.id, s.name from org.staff s where s.active and exists (select from org.staff_shop p
  where p.shop_id = org.shop() and p.staff_id = s.id and (p.valid_until is null or p.valid_until >= org.today())) order by s.name, s.id;

-- name: Me :one
select s.name, extract(epoch from org.idle_limit(org.shop(), s.id))::int as idle_seconds,
  array(select p.role from org.staff_shop p where p.shop_id = org.shop() and p.staff_id = s.id
    and (p.valid_until is null or p.valid_until >= org.today()) order by p.role)::text[] as roles
from org.staff s where s.id = sqlc.arg(staff) and org.idle_limit(org.shop(), s.id) is not null;

-- name: NoteClock :exec
-- Before PinTries: writes down, once, that something was tried later than the clock says now.
insert into org.pin_attempt (organization_id, staff_id, at_shop_id, device_id, source, result)
select org.organization(), sqlc.arg(staff), org.shop(), sqlc.arg(device), 'clock', 'clock'
from (select max(a.id) as id from org.pin_attempt a where a.staff_id = sqlc.arg(staff) and a.at > clock_timestamp()) f
where f.id is not null and not exists (select from org.pin_attempt c where c.staff_id = sqlc.arg(staff) and c.source = 'clock' and c.id > f.id);

-- name: PinTries :one
-- The wrong ones in the 24 hours before the last wrong one, and whether an owner ended the pause after it. After
-- LockPeople, so that nobody else is in between. What was tried before a row of NoteClock and is later counts
-- as of that row. org.begin_password does the same for passwords.
with t as (select clock_timestamp() as at),
  tries as (select a.id, least(a.at, (select min(c.at) from org.pin_attempt c
      where c.staff_id = sqlc.arg(staff) and c.source = 'clock' and c.id > a.id)) as at
    from org.pin_attempt a, t where a.staff_id = sqlc.arg(staff) and a.result = 'wrong' and a.at > t.at - interval '25 hours'),
  last as (select w.id, w.at from tries w order by w.at desc, w.id desc limit 1)
select coalesce(last.at, 'epoch')::timestamptz as last_wrong, t.at::timestamptz as at,
  (select count(*) from tries w where w.at > last.at - interval '24 hours') as wrong,
  exists (select from org.pin_attempt a where a.staff_id = sqlc.arg(staff) and a.result = 'lifted' and a.id > last.id) as lifted
from t left join last on true;

-- name: AddPinTry :exec
insert into org.pin_attempt (organization_id, staff_id, at_shop_id, device_id, source, result, created_by)
values (org.organization(), sqlc.arg(staff), org.shop(), sqlc.arg(device), sqlc.arg(source), sqlc.arg(result), nullif(sqlc.arg(by)::bigint, 0));

-- name: LiftsOfDay :one
-- After LockPeople, like PinTries. A time that is still to come is from before the clock went back: it does not count, or
-- a wrong clock could keep somebody out for long.
select count(*) from org.pin_attempt a
where a.staff_id = sqlc.arg(staff) and a.result = 'lifted' and a.at > clock_timestamp() - interval '24 hours' and a.at <= clock_timestamp();

-- name: CodesOfDay :one
-- Like LiftsOfDay. Hours: until the first of them is a day old.
select count(*) as made, coalesce(ceil(extract(epoch from min(c.created_at) + interval '24 hours' - clock_timestamp()) / 3600), 0)::integer as hours
from org.pin_code c where c.staff_id = sqlc.arg(staff) and c.created_at > clock_timestamp() - interval '24 hours' and c.created_at <= clock_timestamp();

-- name: PinsOf :many
select p.hash::text as hash, p.hint_salt::bytea as hint_salt, p.hint::smallint as hint from org.pins_of(sqlc.arg(staff)::bigint) p;

-- name: HasPin :one
select exists (select from org.pins_of(sqlc.arg(staff)::bigint))::boolean;

-- name: PeopleOffline :many
-- Everybody who can unlock a device of this shop today, as in ListPeople and Working. No salt: they have not set a PIN.
select s.id, s.name, s.licensed, s.sales_scope, extract(epoch from org.idle_limit(org.shop(), s.id))::integer as idle_seconds, h.hint_salt::bytea as hint_salt, coalesce(h.hint, 0)::smallint as hint,
  array(select p.role from org.staff_shop p where p.shop_id = org.shop() and p.staff_id = s.id
    and (p.valid_until is null or p.valid_until >= org.today()) order by p.role)::text[] as roles,
  array(select coalesce(p.valid_until::text, '') from org.staff_shop p where p.shop_id = org.shop() and p.staff_id = s.id
    and (p.valid_until is null or p.valid_until >= org.today()) order by p.role)::text[] as last_days,
  array(select c.permission from org.staff_permission c where c.shop_id = org.shop() and c.staff_id = s.id and c.allowed)::text[] as given,
  array(select c.permission from org.staff_permission c where c.shop_id = org.shop() and c.staff_id = s.id and not c.allowed)::text[] as taken
from org.staff s left join org.pin_hints() h on h.staff_id = s.id where org.idle_limit(org.shop(), s.id) is not null order by s.name, s.id;

-- name: PinKeyNow :one
select k.id::text as id, k.public_key::bytea as public_key, now()::timestamptz as at from org.pin_key_now() k;

-- name: KeepPinKey :exec
select org.keep_pin_key(sqlc.arg(public_key)::bytea, sqlc.arg(private_key)::bytea);

-- name: PinKeySecret :one
select org.pin_key_secret(sqlc.arg(id)::text::uuid)::bytea;

-- name: ForgetPinKeys :exec
select org.forget_pin_keys();

-- name: LockDeviceEvents :exec
-- One event at a time from each device, so that two with the same number see each other. Before LockPeople.
select pg_advisory_xact_lock(hashtextextended('org.device_event ' || org.shop() || ' ' || sqlc.arg(device)::bigint, 0));

-- name: EventBefore :one
-- What the device has already under this event_id, or else under this number of the series.
select e.content, e.kind, coalesce(e.result, '')::text as result, e.in_pause from org.device_event e
where e.shop_id = org.shop() and e.device_id = sqlc.arg(device) and (e.event_id = sqlc.arg(event)::text::uuid
  or coalesce(e.series, '') = coalesce(sqlc.narg(series)::text, '') and e.device_seq = sqlc.arg(seq)) order by e.event_id = sqlc.arg(event)::text::uuid desc limit 1;

-- name: AddEvent :exec
insert into org.device_event (event_id, series, device_seq, kind, happened_at, staff_id, content, result, in_pause, pin_key_id, sealed_pin, checked_at, approved_hash, staff_unlock_id, duty_why)
values (sqlc.arg(event)::text::uuid, sqlc.narg(series), sqlc.arg(seq), sqlc.arg(kind), sqlc.arg(at), nullif(sqlc.arg(staff)::bigint, 0), sqlc.arg(content), nullif(sqlc.arg(result)::text, ''),
  sqlc.arg(in_pause), sqlc.narg(key)::text::uuid, sqlc.narg(sealed), case when sqlc.arg(result)::text not in ('', 'waiting') then clock_timestamp() end, sqlc.narg(approved), sqlc.narg(unlock), nullif(sqlc.arg(duty_why)::text, ''));

-- name: InChargeAt :many
-- Of whom a post held at a time, by what somebody had saved by then: neither a row of later nor a change of later counts.
select distinct p.staff_id from org.pharmacist_post p where p.shop_id = org.shop() and not p.is_cancelled and p.created_at <= sqlc.arg(saved_until)::timestamptz
  and (sqlc.arg(at)::timestamptz at time zone 'Asia/Bangkok')::date between p.starts_on and coalesce(p.ends_on, 'infinity')
  and not exists (select from org.pharmacist_post n where n.shop_id = p.shop_id and n.replaces_id = p.id and n.created_at <= sqlc.arg(at)::timestamptz);

-- name: DutiesAt :many
-- The last that each device said of each person until then: the last number of each series, and of those the last by the clock.
-- In the series of what is asked about its number decides what was before it, whatever the clock said, and what that series has goes before the others.
with last as (select distinct on (e.device_id, e.staff_id, coalesce(e.series, '')) e.*, e.device_id = sqlc.arg(device) and coalesce(e.series, '') = coalesce(sqlc.narg(series)::text, '') and sqlc.arg(seq)::bigint > 0 as is_same
  from org.device_event e where e.shop_id = org.shop() and e.kind in ('duty', 'off_duty', 'duty_approve')
  and case when e.device_id = sqlc.arg(device) and coalesce(e.series, '') = coalesce(sqlc.narg(series)::text, '') and sqlc.arg(seq)::bigint > 0 then e.device_seq < sqlc.arg(seq) else e.happened_at <= sqlc.arg(at) end order by e.device_id, e.staff_id, coalesce(e.series, ''), e.device_seq desc)
select distinct on (l.device_id, l.staff_id) l.device_id, l.staff_id::bigint as staff, l.kind, coalesce(l.series, '')::text as series, l.device_seq, l.happened_at, coalesce(l.result, '')::text as result, l.in_pause,
  coalesce(l.duty_why, '')::text as why, coalesce(d.revoked_at <= sqlc.arg(at), false)::boolean as is_revoked
from last l join org.device d on d.shop_id = l.shop_id and d.id = l.device_id order by l.device_id, l.staff_id, l.is_same desc, l.happened_at desc, l.device_seq desc, l.id desc;

-- name: DevicesAt :many
-- This one, whatever its clock says, and those that were of the shop at a time and not revoked by then.
select d.id from org.device d where d.shop_id = org.shop() and (d.id = sqlc.arg(device) or d.created_at <= sqlc.arg(at) and (d.revoked_at is null or d.revoked_at > sqlc.arg(at))) order by d.id;

-- name: HasClash :one
-- Whether something from one number to another of a series was only kept, as its number or its event was used before: it may say that somebody left. Reads body as EventNumbers does.
select exists (select from (select substring(encode(o.body, 'escape') from '(?i)"seq"\s*:\s*([0-9]{1,16})(?![0-9])')::bigint as n, coalesce(substring(encode(o.body, 'escape') from '(?i)"series"\s*:\s*"([0-9A-Za-z]{1,20})"'), '') as series
  from org.device_event_other o where o.shop_id = org.shop() and o.device_id = sqlc.arg(device)) k where k.series = sqlc.arg(series)::text and k.n between sqlc.arg(since)::bigint and sqlc.arg(until)::bigint)::boolean as is_so;

-- name: NextAfter :one
-- The first number after one of a series that went to something later than a time, or 0. Also 0 when any of them came more than five
-- minutes before its own time (aroundUnlock): then the clock of the device does not say what was before.
select coalesce(case when bool_or(e.happened_at > e.created_at + interval '5 minutes') then 0 else min(e.device_seq) filter (where e.happened_at > sqlc.arg(at)) end, 0)::bigint as seq
from org.device_event e where e.shop_id = org.shop() and e.device_id = sqlc.arg(device) and coalesce(e.series, '') = sqlc.arg(series)::text and e.device_seq >= sqlc.arg(since)::bigint;

-- name: UnlockToTell :one
-- The unlock with the server that an event of this person tells of: the nearest one of which no event told yet. After LockDeviceEvents.
select u.id from org.staff_unlock u where u.shop_id = org.shop() and u.device_id = sqlc.arg(device) and u.staff_id = sqlc.arg(staff) and u.unlocked_at between sqlc.arg(since) and sqlc.arg(until)
  and not exists (select from org.device_event e where e.shop_id = u.shop_id and e.staff_unlock_id = u.id)
order by abs(extract(epoch from u.unlocked_at - sqlc.arg(at)::timestamptz)), u.id limit 1;

-- name: AddOtherEvent :one
-- Whether it is there, also from before. Not when the device has as many as most.
with new as (insert into org.device_event_other (why, staff_id, content, body) select sqlc.arg(why), nullif(sqlc.arg(staff)::bigint, 0), sqlc.arg(content), sqlc.arg(body)
  where (select count(*) from org.device_event_other o where o.shop_id = org.shop() and o.device_id = sqlc.arg(device)) < sqlc.arg(most)::integer
  on conflict do nothing returning id)
select (exists (select from new) or exists (select from org.device_event_other o
  where o.shop_id = org.shop() and o.device_id = sqlc.arg(device) and o.content = sqlc.arg(content)))::boolean as is_kept;

-- name: PinsWaiting :many
select w.shop_id::bigint as shop_id, w.id::bigint as id, w.device_id::bigint as device_id, w.staff_id::bigint as staff_id from org.pins_waiting() w;

-- name: WaitingEvent :one
-- After LockPeople. No row: it was checked meanwhile.
select e.event_id::text as event, e.device_seq, e.kind, e.approved_hash, e.pin_key_id::text as key, e.sealed_pin from org.device_event e
where e.shop_id = org.shop() and e.id = sqlc.arg(id) and e.result = 'waiting';

-- name: EventChecked :exec
update org.device_event set result = sqlc.arg(result)::text, pin_key_id = null, sealed_pin = null, checked_at = clock_timestamp()
where shop_id = org.shop() and id = sqlc.arg(id) and result = 'waiting';

-- name: ScreenBefore :one
-- Not an approval: whoever approves may be somebody else than who uses the device.
select e.event_id::text as event, e.device_seq, e.kind, coalesce(e.staff_id, 0)::bigint as staff, e.happened_at, coalesce(e.result, '')::text as result, e.in_pause, coalesce(e.staff_unlock_id, 0)::bigint as unlock from org.device_event e
where e.shop_id = org.shop() and e.device_id = sqlc.arg(device) and coalesce(e.series, '') = coalesce(sqlc.narg(series)::text, '') and e.device_seq < sqlc.arg(seq)
  and e.kind in ('unlock', 'lock', 'opened')
order by e.device_seq desc limit 1;

-- name: ScreenByTime :one
-- The same by the clock of the device, of its other series: for the first things of a new one. What this series has comes after seq then. Without a seq: of any.
select e.event_id::text as event, 0::bigint as device_seq, e.kind, coalesce(e.staff_id, 0)::bigint as staff, e.happened_at, coalesce(e.result, '')::text as result, e.in_pause, coalesce(e.staff_unlock_id, 0)::bigint as unlock from org.device_event e
where e.shop_id = org.shop() and e.device_id = sqlc.arg(device) and e.happened_at <= sqlc.arg(at) and e.kind in ('unlock', 'lock', 'opened')
  and (sqlc.arg(seq)::bigint = 0 or coalesce(e.series, '') <> coalesce(sqlc.narg(series)::text, ''))
order by e.happened_at desc, e.device_seq desc limit 1;

-- name: UnlocksAround :many
-- Who unlocked the device with the server: the last one until since, and all after it until the end. Two parts, so that each finds its rows in the index.
-- seq: the number that the device gave to it in this series. 0: none that came.
select u.id, u.staff_id, u.unlocked_at, u.locked_at, coalesce(u.locked_why, '')::text as why, coalesce(e.device_seq, 0)::bigint as seq from (
  (select * from org.staff_unlock b where b.shop_id = org.shop() and b.device_id = sqlc.arg(device) and b.unlocked_at <= sqlc.arg(since) order by b.unlocked_at desc, b.id desc limit 1)
  union all select * from org.staff_unlock a where a.shop_id = org.shop() and a.device_id = sqlc.arg(device) and a.unlocked_at > sqlc.arg(since) and a.unlocked_at <= sqlc.arg(until)) u
left join org.device_event e on e.shop_id = u.shop_id and e.staff_unlock_id = u.id and e.series = sqlc.narg(series)::text
order by u.unlocked_at, u.id;

-- name: EventsBetween :many
-- The numbers between two of a series that went to an event which could be read. Another one may have been a lock.
select e.device_seq from org.device_event e where e.shop_id = org.shop() and e.device_id = sqlc.arg(device) and e.device_seq > sqlc.arg(after)::bigint and e.device_seq < sqlc.arg(until)::bigint and e.series = sqlc.arg(series)::text;

-- name: Approvals :many
select e.event_id::text as event, e.staff_id::bigint as staff, e.happened_at, e.result::text as result, e.in_pause, e.approved_hash from org.device_event e
where e.shop_id = org.shop() and e.device_id = sqlc.arg(device) and e.event_id = any (sqlc.arg(events)::text[]::uuid[]) and e.kind in ('approve', 'duty_approve');

-- name: PinCodeOf :one
select c.id::bigint as id, c.hash::text as hash from org.pin_code_of(sqlc.arg(staff)::bigint) c;

-- name: AddPinCode :exec
insert into org.pin_code (organization_id, staff_id, hash, valid_until, created_by)
values (org.organization(), sqlc.arg(staff), sqlc.arg(hash), now() + interval '15 minutes', sqlc.arg(by));

-- name: AddPin :exec
insert into org.staff_pin (organization_id, staff_id, pin_code_id, hash, hint_salt, hint)
values (org.organization(), sqlc.arg(staff), nullif(sqlc.arg(code)::bigint, 0), sqlc.arg(hash), sqlc.arg(hint_salt), sqlc.arg(hint));

-- name: ReadShop :one
select h.name, h.address_short, h.tax_address, h.province, h.phone, h.license_no, h.license_hours, h.tax_branch, h.version from org.shop h where h.id = org.shop();

-- name: ReadLogo :one
-- 0: none. After LockShop when it will be changed.
select coalesce(h.logo_file_id, 0)::bigint as file from org.shop h where h.id = org.shop();

-- name: SaveLogo :exec
-- Not updated_at: AtTime takes it for a change of what is printed on a bill, and one that comes in late would get a reason. The audit log says who and when.
update org.shop set logo_file_id = nullif(sqlc.arg(file)::bigint, 0) where id = org.shop();

-- name: ReadLegalEntity :one
select e.kind, e.name, e.tax_id, e.vat_registered, e.vat_rate, e.version from org.legal_entity e where e.id = org.legal_entity();

-- name: OtherShops :one
select o.shops::bigint as shops, o.mine::boolean as mine from org.other_shops() o;

-- name: LockShop :exec
-- Before ReadShop, so that two people who save the same form come one after the other.
select from org.shop h where h.id = org.shop() for no key update;

-- name: LockLegalEntity :exec
select from org.legal_entity e where e.id = org.legal_entity() for no key update;

-- name: SaveShop :exec
update org.shop set name = sqlc.arg(name), address_short = sqlc.narg(address_short), tax_address = sqlc.narg(tax_address), province = sqlc.narg(province),
  phone = sqlc.narg(phone), license_no = sqlc.narg(license_no), license_hours = sqlc.narg(license_hours), tax_branch = sqlc.narg(tax_branch),
  version = version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint where id = org.shop();

-- name: SaveLegalEntity :exec
update org.legal_entity set kind = sqlc.narg(kind), name = sqlc.arg(name), tax_id = sqlc.narg(tax_id), vat_registered = sqlc.narg(vat_registered),
  vat_rate = sqlc.narg(vat_rate), version = version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint where id = org.legal_entity();

-- name: ReadSettings :many
-- Of this shop, also those that nobody set: version 0, with the default of org.setting.
select k.key::text as key, org.setting(org.shop(), k.key)::text as value, (s.key is not null)::boolean as is_set, coalesce(s.version, 0)::integer as version
from unnest(sqlc.arg(keys)::text[]) with ordinality k (key, nr) left join org.shop_setting s on s.shop_id = org.shop() and s.key = k.key order by k.nr;

-- name: SaveSetting :exec
insert into org.shop_setting as s (shop_id, key, value, updated_by) values (org.shop(), sqlc.arg(key), sqlc.arg(value), sqlc.arg(by)::bigint)
on conflict (shop_id, key) do update set value = excluded.value, version = s.version + 1, updated_at = now(), updated_by = excluded.updated_by;

-- name: ReadPayChannels :many
-- Also those that are not in use any more. After LockShop when one is to change.
select c.id, c.name, c.method, c.promptpay_id, c.needs_reference, (c.retired_at is not null)::boolean as is_retired, c.version, c.created_by from org.pay_channel c where c.shop_id = org.shop() order by c.id;

-- name: AddPayChannel :exec
insert into org.pay_channel (name, method, promptpay_id, needs_reference, created_by, updated_by) values (sqlc.arg(name), sqlc.arg(method), sqlc.narg(promptpay_id), sqlc.arg(needs_reference), sqlc.arg(by)::bigint, sqlc.arg(by)::bigint);

-- name: ChangePayChannel :exec
update org.pay_channel set name = sqlc.arg(name), method = sqlc.arg(method), promptpay_id = sqlc.narg(promptpay_id), needs_reference = sqlc.arg(needs_reference), retired_at = case when sqlc.arg(is_retired)::boolean then coalesce(retired_at, now()) end,
  version = version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint where shop_id = org.shop() and id = sqlc.arg(id);

-- name: ReadTopics :many
-- Of this shop, also those that nobody touched: closed, version 0 and no answer. After LockShop when it is to change.
select k.key::text as key, coalesce(o.enabled, false)::boolean as enabled, coalesce(o.version, 0)::integer as version, coalesce(o.answer, '')::text as answer,
  coalesce(o.reason, '')::text as reason, o.switched_at, coalesce(o.switched_by, 0)::bigint as switched_by_id, coalesce(p.name, '')::text as switched_by, org.today()::text as today
from unnest(sqlc.arg(keys)::text[]) with ordinality k (key, nr) left join org.shop_option o on o.shop_id = org.shop() and o.key = k.key
  left join org.staff p on p.id = o.switched_by order by k.nr;

-- name: ReadAnswers :many
-- The last one first.
select o.key, a.id, a.answer, coalesce(a.condition, '')::text as condition, coalesce(a.letter_no, '')::text as letter_no, a.answered_by, a.answered_on::text as answered_on, a.message, a.created_at, a.created_by as saved_by_id, p.name as saved_by
from org.shop_option_answer a join org.shop_option o on o.shop_id = a.shop_id and o.id = a.option_id join org.staff p on p.id = a.created_by
where a.shop_id = org.shop() and o.key = any (sqlc.arg(keys)::text[]) order by a.id desc;

-- name: SwitchTopic :exec
insert into org.shop_option as o (shop_id, key, enabled, reason, switched_at, switched_by, updated_by)
values (org.shop(), sqlc.arg(key), sqlc.arg(enabled), nullif(sqlc.arg(reason)::text, ''), now(), sqlc.arg(by)::bigint, sqlc.arg(by)::bigint)
on conflict (shop_id, key) do update set enabled = excluded.enabled, reason = excluded.reason, switched_at = excluded.switched_at, switched_by = excluded.switched_by,
  version = o.version + 1, updated_at = now(), updated_by = excluded.updated_by;

-- name: AnswerTopic :one
-- Keeps the last answer with the topic. Before AddAnswer, and after SwitchTopic when the answer closes it.
insert into org.shop_option as o (shop_id, key, enabled, answer, updated_by) values (org.shop(), sqlc.arg(key), false, sqlc.arg(answer)::text, sqlc.arg(by)::bigint)
on conflict (shop_id, key) do update set answer = excluded.answer, version = o.version + 1, updated_at = now(), updated_by = excluded.updated_by returning o.id;

-- name: AddAnswer :exec
insert into org.shop_option_answer (shop_id, option_id, answer, condition, letter_no, answered_by, answered_on, message, created_by)
values (org.shop(), sqlc.arg(option), sqlc.arg(answer), nullif(sqlc.arg(condition)::text, ''), nullif(sqlc.arg(letter_no)::text, ''), sqlc.arg(answered_by), sqlc.arg(answered_on)::text::date, sqlc.arg(message), sqlc.arg(by)::bigint);

-- name: ReadAnswerFiles :many
-- Of all answers of this shop, the last one first.
select f.answer_id, f.file_id, coalesce(f.reason, '')::text as reason, f.created_at, p.name as attached_by
from org.shop_option_file f join org.staff p on p.id = f.created_by where f.shop_id = org.shop() order by f.id desc;

-- name: AnswerToAttach :one
-- No row: this shop has no such answer. File: the last one that it has, 0 for none. Files: how many. After LockShop when one is to be added.
select o.key, coalesce(not exists (select from org.shop_option_answer n where n.shop_id = a.shop_id and n.option_id = a.option_id and n.id > a.id), false)::boolean as is_last,
  coalesce((select f.file_id from org.shop_option_file f where f.shop_id = a.shop_id and f.answer_id = a.id order by f.id desc limit 1), 0)::bigint as file,
  (select count(*) from org.shop_option_file f where f.shop_id = a.shop_id and f.answer_id = a.id) as files
from org.shop_option_answer a join org.shop_option o on o.shop_id = a.shop_id and o.id = a.option_id
where a.shop_id = org.shop() and a.id = sqlc.arg(id)::bigint;

-- name: AttachFile :exec
insert into org.shop_option_file (shop_id, answer_id, file_id, reason, created_by)
values (org.shop(), sqlc.arg(answer)::bigint, sqlc.arg(file)::bigint, nullif(sqlc.arg(reason)::text, ''), sqlc.arg(by)::bigint);

-- name: TopicIsOpen :one
select exists (select from org.shop_option o where o.shop_id = org.shop() and o.key = sqlc.arg(key) and o.enabled);

-- name: OpenTopics :many
select o.key from org.shop_option o where o.shop_id = org.shop() and o.enabled;

-- name: AtTime :one
-- What this shop knows of a time that is over. Only the last change of each thing has a time: one that changed since is
-- said to be changed, and what it was is not known.
select h.name, h.address_short, h.tax_address, h.phone, h.license_no, h.tax_branch, e.name as legal_name, e.tax_id, e.vat_registered, e.vat_rate,
  coalesce(greatest(h.updated_at, e.updated_at) > sqlc.arg(at)::timestamptz, false)::boolean as is_shop_changed,
  array(select o.key from org.shop_option o where o.shop_id = h.id and o.enabled)::text[] as open,
  exists (select from org.shop_option o where o.shop_id = h.id and o.key = any (sqlc.arg(topics)::text[]) and o.switched_at > sqlc.arg(at)::timestamptz) as is_topic_changed,
  org.setting(h.id, 'cash_rounding')::bigint as cash_rounding,
  exists (select from org.shop_setting g where g.shop_id = h.id and g.key = 'cash_rounding' and g.updated_at > sqlc.arg(at)::timestamptz) as is_rounding_changed
from org.shop h join org.legal_entity e on e.id = h.legal_entity_id where h.id = org.shop();

-- name: LockIdle :exec
-- Before a lock time changes. Locks who was idle for too long: this person, or null for everybody in the shop. They
-- ended back then, as org.session_of does at the next request.
update org.staff_unlock u set locked_at = u.active_at + org.idle_limit(u.shop_id, u.staff_id), locked_why = 'idle'
where u.shop_id = org.shop() and u.locked_at is null and u.staff_id = coalesce(sqlc.narg(staff)::bigint, u.staff_id)
  and u.active_at < now() - org.idle_limit(u.shop_id, u.staff_id) - interval '30 seconds';

-- name: IdleLimits :many
-- What the others have until it changes.
select u.id, extract(epoch from org.idle_limit(u.shop_id, u.staff_id))::integer as seconds from org.staff_unlock u
where u.shop_id = org.shop() and u.locked_at is null and u.staff_id = coalesce(sqlc.narg(staff)::bigint, u.staff_id) and org.idle_limit(u.shop_id, u.staff_id) is not null;

-- name: LockShortened :exec
-- After it changed. Who has less time now and is over it ends now, because until now they had more, and without the 30
-- seconds: org.session_of would write down a moment before the change.
update org.staff_unlock u set locked_at = now(), locked_why = 'idle'
where u.shop_id = org.shop() and u.locked_at is null
  and org.idle_limit(u.shop_id, u.staff_id) < make_interval(secs => (sqlc.arg(seconds)::integer[])[array_position(sqlc.arg(ids)::bigint[], u.id)]) and u.active_at < now() - org.idle_limit(u.shop_id, u.staff_id);

-- name: ReadColorMode :one
select coalesce(d.color_mode, 'light')::text as value, (d.color_mode is not null)::boolean as is_set, d.version
from org.device d where d.shop_id = org.shop() and d.id = sqlc.arg(device) and d.revoked_at is null;

-- name: LockDevice :exec
-- Before ReadColorMode, so that two people who save it come one after the other.
select from org.device d where d.shop_id = org.shop() and d.id = sqlc.arg(device) for no key update;

-- name: SaveColorMode :exec
update org.device set color_mode = sqlc.arg(value)::text, version = version + 1, updated_at = now(), updated_by = sqlc.arg(by)::bigint
where shop_id = org.shop() and id = sqlc.arg(device);

-- name: TracedRows :many
-- The person or device that a row is about, for entries of the audit log that do not say it. Rows that are gone are not here.
select 'org.staff_shop'::text as entity, p.id, p.staff_id as subject from org.staff_shop p where p.shop_id = org.shop() and p.id = any (sqlc.arg(ids)::bigint[])
union all select 'org.staff_permission', c.id, c.staff_id from org.staff_permission c where c.shop_id = org.shop() and c.id = any (sqlc.arg(ids)::bigint[])
union all select 'org.pharmacist_post', t.id, t.staff_id from org.pharmacist_post t where t.shop_id = org.shop() and t.id = any (sqlc.arg(ids)::bigint[])
union all select 'org.device_session', e.id, e.device_id from org.device_session e where e.shop_id = org.shop() and e.id = any (sqlc.arg(ids)::bigint[]);

-- name: ReplacedPosts :many
select o.id, o.created_at from org.pharmacist_post p join org.pharmacist_post o on o.shop_id = p.shop_id and o.id = p.replaces_id where p.shop_id = org.shop() and p.id = any (sqlc.arg(ids)::bigint[]);

-- name: NamesOfStaff :many
-- Of the whole group: a handler sends only a name that belongs to something of this shop.
select s.id, s.name from org.staff s;

-- name: Today :one
select org.today()::text;

-- name: NameOfStaff :many
select s.name from org.staff s where s.id = sqlc.arg(staff);

-- name: NamesOfShop :many
-- Who has a role in this shop, or had one.
select s.id, s.name from org.staff s where s.id = any (sqlc.arg(staff)::bigint[]) and exists (select from org.staff_shop r where r.shop_id = org.shop() and r.staff_id = s.id);

-- name: NamesOfDevices :many
select d.id, d.name, d.code, (d.revoked_at is not null)::boolean as is_revoked from org.device d where d.shop_id = org.shop();

-- name: EventNumbers :many
-- Those in body are of what nobody could read, or came twice.
select x.at::integer as at, e.n::bigint as n from (select i as at, (sqlc.arg(devices)::bigint[])[i] as device, (sqlc.arg(series)::text[])[i] as series, (sqlc.arg(seqs)::bigint[])[i] as seq, coalesce(nullif((sqlc.arg(untils)::bigint[])[i], 0), 9007199254740991) as until
  from generate_subscripts(sqlc.arg(devices)::bigint[], 1) i) x
cross join lateral (
  select d.device_seq as n from org.device_event d where d.shop_id = org.shop() and d.device_id = x.device and coalesce(d.series, '') = x.series and d.device_seq between x.seq and x.until
  union select k.n from (select substring(encode(o.body, 'escape') from '(?i)"seq"\s*:\s*([0-9]{1,16})(?![0-9])')::bigint as n, coalesce(substring(encode(o.body, 'escape') from '(?i)"series"\s*:\s*"([0-9A-Za-z]{1,20})"'), '') as series
    from org.device_event_other o where o.shop_id = org.shop() and o.device_id = x.device) k where k.series = x.series and k.n between x.seq and x.until) e;

-- name: ReadPosts :many
-- All that was ever saved in this shop. replaced_by 0: nothing took its place.
select p.id, p.staff_id, p.type, coalesce(p.replaces_staff_id, 0)::bigint as replaces_staff_id, p.starts_on::text as starts_on, coalesce(p.ends_on::text, '')::text as ends_on,
  coalesce(p.notified_on::text, '')::text as notified_on, coalesce(p.notice_ref, '')::text as notice_ref, coalesce(p.replaces_id, 0)::bigint as replaces_id, p.is_cancelled, coalesce(p.reason, '')::text as reason,
  p.created_at, p.created_by, s.name as staff, coalesce(o.name, '')::text as replaces_staff, b.name as saved_by, coalesce(n.id, 0)::bigint as replaced_by
from org.pharmacist_post p join org.staff s on s.id = p.staff_id left join org.staff o on o.id = p.replaces_staff_id join org.staff b on b.id = p.created_by
  left join org.pharmacist_post n on n.shop_id = p.shop_id and n.replaces_id = p.id
where p.shop_id = org.shop() order by p.starts_on desc, p.id desc;

-- name: ListPharmacists :many
-- Who works in this shop today as a pharmacist with a licence number.
select s.id, s.name from org.staff s where s.active and s.licensed and exists (select from org.staff_shop p
  where p.shop_id = org.shop() and p.staff_id = s.id and p.role = 'pharmacist' and (p.valid_until is null or p.valid_until >= org.today())) order by s.name, s.id;

-- name: AddPost :exec
insert into org.pharmacist_post (staff_id, type, replaces_staff_id, starts_on, ends_on, notified_on, notice_ref, replaces_id, is_cancelled, reason)
values (sqlc.arg(staff), sqlc.arg(type), nullif(sqlc.arg(replaces_staff)::bigint, 0), sqlc.arg(starts_on)::text::date, nullif(sqlc.arg(ends_on)::text, '')::date, nullif(sqlc.arg(notified_on)::text, '')::date,
  nullif(sqlc.arg(notice_ref)::text, ''), nullif(sqlc.arg(replaces)::bigint, 0), sqlc.arg(is_cancelled), nullif(sqlc.arg(reason)::text, ''));
