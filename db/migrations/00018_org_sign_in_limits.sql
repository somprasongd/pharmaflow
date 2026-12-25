-- +goose Up
-- How often a day somebody gets help with a PIN, and whose tries count for which browser (SYS-03/S66 to S68).

-- The server counts the codes of a person. It still cannot read their hashes.
grant select (staff_id, created_at) on org.pin_code to pharmaflow_app;

-- As before, but a browser whose session has ended counts alone, and not as the device that another browser may be by
-- now: org.password_attempt keeps it as minus the number of that session. Only for the name of the owner who signed it
-- in. Any other name counts with the browsers that nobody knows, so signing in again gives no new count for it.
-- +goose StatementBegin
create or replace function org.begin_password(login text, login_hash bytea, token_hash bytea)
  returns table (staff_id bigint, password_hash text, device_id bigint, wrong bigint, last_wrong timestamptz, at timestamptz)
  language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  device pg_catalog.int8 := (select case when s.ended_at is null then s.device_id
      when exists (select from org.account a where a.staff_id = s.staff_id and a.login = $1) then -s.id end from org.device_session s where s.token_hash = $3 order by s.id limit 1);
  moment pg_catalog.timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(encode($2, 'hex'), 12));
  moment := clock_timestamp();
  insert into org.password_attempt (organization_id, login_hash, device_id, at) select o.id, $2, device, moment
    from org.organization o, (select max(a.id) as id from org.password_attempt a where a.login_hash = $2 and a.device_id is not distinct from device and a.at > moment) f
    where f.id is not null and not exists (select from org.password_attempt c
      where c.login_hash = $2 and c.device_id is not distinct from device and c.was_right is null and c.id > f.id);
  return query with tries as (
      select least(a.at, (select min(c.at) from org.password_attempt c
          where c.login_hash = $2 and c.device_id is not distinct from device and c.was_right is null and c.id > a.id)) as at
      from org.password_attempt a where a.login_hash = $2 and a.device_id is not distinct from device and not a.was_right and a.at > moment - interval '25 hours'),
    last as (select max(w.at) as at from tries w)
    select o.staff_id, o.password_hash, device, (select count(*) from tries w where w.at > last.at - interval '24 hours'), last.at, moment
    from last left join org.account o on o.login = $1 and exists (select from org.staff_shop p where p.staff_id = o.staff_id and org.is_owner(p.shop_id, o.staff_id));
end $$;
-- +goose StatementEnd

-- +goose Down
-- The function stays: the one of 00012 and 00014 works with the same tables, and the Down of 00012 removes it.
revoke select (staff_id, created_at) on org.pin_code from pharmaflow_app;
