-- +goose Up
-- What the screens for signing in need from the functions of 00012 (SYS-03/S39 to S43).

-- Whether a browser can still work with a session: org.session_of lets it in, and org.device shows it as in use.
create or replace function org.session_lives(shop bigint, session bigint) returns boolean language sql stable set search_path = '' as $$
  select exists (select from org.device_session s join org.device d on d.shop_id = s.shop_id and d.id = s.device_id
    where s.shop_id = $1 and s.id = $2 and s.ended_at is null and d.revoked_at is null and org.is_owner(s.shop_id, s.staff_id)
      and greatest(s.created_at, (select max(l.active_at) from org.staff_unlock l where l.shop_id = s.shop_id and l.session_id = s.id)) > now() - interval '30 days')
$$;
grant execute on function org.session_lives(bigint, bigint) to pharmaflow_app;

-- As before, and a screen that is locked by the server ends then and there: only a PIN opens it again, whatever the
-- clock says later. The page locks itself, and this is later by 30 seconds, for a report that is still on its way. It
-- locks when nobody used it for too long, when the last day of the person has passed, and when it was used at a time
-- that is still to come: the clock went back, and nobody knows when that was.
-- +goose StatementBegin
create or replace function org.session_of(token_hash bytea) returns table (shop_id bigint, device_id bigint, session_id bigint, unlock_id bigint, staff_id bigint)
  language sql volatile security definer set search_path = '' as $$
  update org.staff_unlock u set
    locked_at = least(u.active_at + coalesce(org.idle_limit(u.shop_id, u.staff_id), interval '10 minutes'), now()),
    locked_why = case when org.idle_limit(u.shop_id, u.staff_id) is null then 'changed' else 'idle' end
  from org.device_session s where s.token_hash = $1 and u.shop_id = s.shop_id and u.session_id = s.id and u.locked_at is null
    and (u.active_at between now() - org.idle_limit(u.shop_id, u.staff_id) - interval '30 seconds' and now() + interval '30 seconds') is not true;
  select s.shop_id, s.device_id, s.id, u.id, u.staff_id
  from org.device_session s left join org.staff_unlock u on u.shop_id = s.shop_id and u.session_id = s.id and u.locked_at is null
  where s.token_hash = $1 and org.session_lives(s.shop_id, s.id)
$$;
-- +goose StatementEnd

-- As before, but the account of somebody who owns no shop now is no account: the right password counts as a wrong one.
-- +goose StatementBegin
create or replace function org.begin_password(login text, login_hash bytea, token_hash bytea)
  returns table (staff_id bigint, password_hash text, device_id bigint, wrong bigint, last_wrong timestamptz, at timestamptz)
  language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  device pg_catalog.int8 := (select s.device_id from org.device_session s where s.token_hash = $3 order by s.id limit 1);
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

-- As before, but what was typed for a name that does not exist is kept for as long as it can count: the 25 hours of
-- org.begin_password.
-- +goose StatementBegin
create or replace function org.end_password(login_hash bytea, device_id bigint, staff_id bigint, was_right boolean) returns void
  language sql security definer set search_path = '' as $$
  delete from org.password_attempt a where a.staff_id is null and a.at < now() - interval '25 hours'
    and (a.was_right is not null or not exists (select from org.password_attempt l
      where l.login_hash = a.login_hash and l.was_right is not null and l.at > now() - interval '25 hours'));
  insert into org.password_attempt (organization_id, login_hash, device_id, staff_id, was_right) select o.id, $1, $2, $3, $4 from org.organization o;
$$;
-- +goose StatementEnd

-- +goose Down
-- Nothing: the functions of 00012 work with its tables also like this, and its Down removes them.
