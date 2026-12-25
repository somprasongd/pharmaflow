-- +goose Up
-- The register of devices (SYS-05): changing the name, and revoking.
alter table org.device
  add column revoked_by bigint references org.staff, -- null for a revoked one: from before this was written down
  add column revoked_reason text check (org.is_detail(revoked_reason, 200)),
  add constraint device_revoked_all check (revoked_at is not null or num_nonnulls(revoked_by, revoked_reason) = 0);

-- The device that comes after a revoked one may have its name. The code stays taken.
drop index org.device_name_once;
create unique index device_name_once on org.device (shop_id, org.plain_text(name)) where revoked_at is null;

-- A revoked device stays as it is, with who did it and why.
-- +goose StatementBegin
create function org.keep_revoked() returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'a revoked device stays as it is' using errcode = 'restrict_violation';
end $$;
-- +goose StatementEnd
create trigger keep_revoked before update of code, name, revoked_at, revoked_by, revoked_reason on org.device for each row
  when (old.revoked_at is not null) execute function org.keep_revoked();

grant update (name, revoked_at, revoked_by, revoked_reason) on org.device to pharmaflow_app;

-- How many devices somebody of the group of this transaction added in 24 hours, in every shop, and when the last but
-- (most - 1) of them was, null for fewer: a day later there is room for one more. A transaction sees only its own shop.
-- A time that is still to come is from before the clock went back, and does not count.
create function org.devices_added(staff bigint, most integer) returns table (made bigint, frees_at timestamptz) language sql stable security definer set search_path = '' as $$
  select count(*), (array_agg(d.created_at order by d.created_at desc))[$2] from org.device d join org.staff s on s.id = d.created_by
  where s.id = $1 and s.organization_id = org.organization() and d.created_at > clock_timestamp() - interval '24 hours' and d.created_at <= clock_timestamp()
$$;
grant execute on function org.devices_added(bigint, integer) to pharmaflow_app;

-- +goose Down
drop function org.devices_added(bigint, integer);
revoke update (name, revoked_at, revoked_by, revoked_reason) on org.device from pharmaflow_app;
drop trigger keep_revoked on org.device;
drop function org.keep_revoked();
drop index org.device_name_once;
update org.device set name = left(name, 50) || ' (' || code || ')' where revoked_at is not null; -- another one may have its name
create unique index device_name_once on org.device (shop_id, org.plain_text(name));
alter table org.device drop column revoked_by, drop column revoked_reason;
