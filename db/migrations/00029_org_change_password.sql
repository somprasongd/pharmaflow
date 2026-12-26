-- +goose Up
-- An owner changes their own password (SYS-03/S73 to S76). The server still reads and changes no hash in the table.

-- Whether this is the hash of the password that somebody of the group of the transaction has now. A password that was
-- right a moment ago counts only while this holds.
create function org.is_password(staff bigint, hash text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from org.account a where a.staff_id = $1 and a.password_hash = $2 and a.organization_id = org.organization())
$$;

-- Only for who can say the hash of now. A code for a PIN that this owner made and nobody has used ends too: it was made
-- with the password that may be known to others.
-- +goose StatementBegin
create function org.change_password(staff bigint, old_hash text, new_hash text) returns void language plpgsql security definer set search_path = '' as $$
begin
  update org.account a set password_hash = $3 where a.staff_id = $1 and a.password_hash = $2 and a.organization_id = org.organization();
  if not found then
    raise exception 'the password is another one by now' using errcode = 'restrict_violation';
  end if;
  update org.pin_code c set valid_until = now() where c.created_by = $1 and c.valid_until > now() and c.organization_id = org.organization()
    and not exists (select from org.staff_pin p where p.pin_code_id = c.id);
end $$;
-- +goose StatementEnd
-- As in 00012, and the code stays as it is until the end: whoever ends it now waits, or was first and then there is none.
create or replace function org.pin_code_of(staff bigint) returns table (id bigint, hash text)
  language sql volatile security definer set search_path = '' as $$
  select c.id, c.hash from org.pin_code c
  where c.id = (select max(l.id) from org.pin_code l where l.staff_id = $1) and c.valid_until > clock_timestamp()
    and not exists (select from org.staff_pin p where p.pin_code_id = c.id) and org.idle_limit(org.shop(), $1) is not null
  for share of c
$$;
grant execute on function org.is_password(bigint, text), org.change_password(bigint, text, text) to pharmaflow_app;

-- +goose Down
create or replace function org.pin_code_of(staff bigint) returns table (id bigint, hash text)
  language sql stable security definer set search_path = '' as $$
  select c.id, c.hash from org.pin_code c
  where c.id = (select max(l.id) from org.pin_code l where l.staff_id = $1) and c.valid_until > clock_timestamp()
    and not exists (select from org.staff_pin p where p.pin_code_id = c.id) and org.idle_limit(org.shop(), $1) is not null
$$;
drop function org.change_password(bigint, text, text), org.is_password(bigint, text);
