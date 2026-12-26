-- +goose Up
-- An owner changes their own password (SYS-03/S73 to S76). The server still reads and changes no hash in the table.

-- Whether this is the hash of the password that somebody of the group of the transaction has now. A password that was
-- right a moment ago counts only while this holds.
create function org.is_password(staff bigint, hash text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from org.account a where a.staff_id = $1 and a.password_hash = $2 and a.organization_id = org.organization())
$$;

-- Only for who can say the hash of now.
-- +goose StatementBegin
create function org.change_password(staff bigint, old_hash text, new_hash text) returns void language plpgsql security definer set search_path = '' as $$
begin
  update org.account a set password_hash = $3 where a.staff_id = $1 and a.password_hash = $2 and a.organization_id = org.organization();
  if not found then
    raise exception 'the password is another one by now' using errcode = 'restrict_violation';
  end if;
end $$;
-- +goose StatementEnd
grant execute on function org.is_password(bigint, text), org.change_password(bigint, text, text) to pharmaflow_app;

-- +goose Down
drop function org.change_password(bigint, text, text), org.is_password(bigint, text);
