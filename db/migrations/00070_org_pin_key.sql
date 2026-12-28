-- +goose Up
-- The keys that a till seals a PIN with while it has no server, so that only the server can open it (ADR 0031, OFF-01/S172). The secret
-- half is here and not in a file: a backup has to have it, and a shop has no other place for a key. No column of it is granted.
create table org.pin_key (
  id              uuid primary key default gen_random_uuid(), -- not a number: a server that was restored would give the same one again
  legal_entity_id bigint not null references org.legal_entity,
  public_key      bytea not null check (octet_length(public_key) = 65), -- a point of P-256, not compressed
  private_key     bytea check (octet_length(private_key) = 32), -- null: removed
  created_at      timestamptz not null default now(),
  replaced_at     timestamptz, -- null: the one of now
  check (private_key is not null or replaced_at is not null)
);
create unique index pin_key_one_now on org.pin_key (legal_entity_id) where replaced_at is null;

alter table org.pin_key enable row level security;
create policy share on org.pin_key using (legal_entity_id = (select org.legal_entity()));
grant select (id, legal_entity_id, public_key, created_at, replaced_at) on org.pin_key to pharmaflow_app;

-- The key to seal with. No row: there is none, it is 90 days old, or it is from a time that is still to come. Then the clock went back and
-- nobody knows how old it is.
create function org.pin_key_now() returns table (id uuid, public_key bytea) language sql stable set search_path = '' as $$
  select k.id, k.public_key from org.pin_key k where k.legal_entity_id = org.legal_entity() and k.replaced_at is null
    and k.created_at > now() - interval '90 days' and k.created_at < now() + interval '1 day'
$$;

-- Takes a new key when there is none to seal with. Of two at once the second finds the key of the first. The one before counts as
-- replaced no earlier than when it is 90 days old: with a clock that went back it would be removed too early once the clock is right.
-- +goose StatementBegin
create function org.keep_pin_key(public_key bytea, private_key bytea) returns void
  language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('org.pin_key', org.legal_entity()));
  if org.legal_entity() is null or exists (select from org.pin_key_now()) then
    return;
  end if;
  update org.pin_key k set replaced_at = greatest(now(), k.created_at + interval '90 days')
    where k.legal_entity_id = org.legal_entity() and k.replaced_at is null;
  insert into org.pin_key (legal_entity_id, public_key, private_key) values (org.legal_entity(), $1, $2);
end $$;
-- +goose StatementEnd

-- The secret half of one key of the legal entity of this transaction, for 60 days after it was replaced. Null: there is none.
create function org.pin_key_secret(id uuid) returns bytea language sql stable security definer set search_path = '' as $$
  select k.private_key from org.pin_key k
  where k.id = $1 and k.legal_entity_id = org.legal_entity() and (k.replaced_at is null or k.replaced_at > now() - interval '60 days')
$$;

-- Removes the secret halves that nobody may use any more, of every legal entity. With a clock that is right, none is replaced more than
-- 90 days from now, even when the clock went back before. So one that is, was made or replaced by a clock that ran ahead, and goes when
-- the key of now is 60 days old: it was replaced before that.
create function org.forget_pin_keys() returns void language sql security definer set search_path = '' as $$
  update org.pin_key k set private_key = null where k.private_key is not null and (k.replaced_at <= now() - interval '60 days'
    or k.replaced_at > now() + interval '90 days' and exists (select from org.pin_key n
      where n.legal_entity_id = k.legal_entity_id and n.replaced_at is null and n.created_at <= now() - interval '60 days'))
$$;

-- What finds a typing mistake, for everybody who works in the shop of this transaction today: of the PIN of now, never of one from
-- before. Two for one person would leave some 15 possible PINs.
create function org.pin_hints() returns table (staff_id bigint, hint_salt bytea, hint smallint)
  language sql stable security definer set search_path = '' as $$
  select distinct on (p.staff_id) p.staff_id, p.hint_salt, p.hint from org.staff_pin p
  where org.idle_limit(org.shop(), p.staff_id) is not null order by p.staff_id, p.id desc
$$;

grant execute on function org.pin_key_now(), org.keep_pin_key(bytea, bytea), org.pin_key_secret(uuid), org.forget_pin_keys(), org.pin_hints() to pharmaflow_app;

-- +goose Down
drop function org.pin_hints(), org.forget_pin_keys(), org.pin_key_secret(uuid), org.keep_pin_key(bytea, bytea), org.pin_key_now();
drop table org.pin_key;
