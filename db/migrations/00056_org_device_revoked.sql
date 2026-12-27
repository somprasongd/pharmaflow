-- +goose Up
-- Whether a cookie is of a device that was revoked. Its bills are refused, and it must hear why, or it would sign in again
-- and lose them (BIL-01/S21). org.session_of says the same for this as for no session at all.
create function org.is_revoked(token_hash bytea) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from org.device_session s join org.device d on d.shop_id = s.shop_id and d.id = s.device_id where s.token_hash = $1 and d.revoked_at is not null)
$$;
grant execute on function org.is_revoked(bytea) to pharmaflow_app;

-- +goose Down
drop function org.is_revoked(bytea);
