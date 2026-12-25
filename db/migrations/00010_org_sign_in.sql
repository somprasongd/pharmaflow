-- +goose Up
-- Signing in a device with the account of an owner, and unlocking it with a PIN (SYS-03). The server can add a hash of
-- a PIN, a password, a code or a session, but has no right to read one from a table: a function below gives those of one
-- person, and internal/modules/org decides what is right.

-- A till or a browser. Its code is in the number of a bill, so it never changes and is never used again. SYS-05 adds
-- the rest, and the right to revoke: a revoked one is already refused by org.session_of.
create table org.device (
  shop_id    bigint not null references org.shop,
  id         bigint generated always as identity,
  code       text not null check (code ~ '^[A-Z]{1,3}$'),
  name       text not null check (name = btrim(name) and char_length(name) between 1 and 60 and org.plain_text(name) <> ''),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  created_by bigint not null references org.staff,
  primary key (shop_id, id),
  unique (shop_id, code)
);
create unique index device_name_once on org.device (shop_id, org.plain_text(name));

-- The account of one owner. It works in every shop that this person owns, and in no other.
create table org.account (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references org.organization,
  staff_id        bigint not null unique references org.staff,
  login           text not null unique check (login ~ '^[a-z0-9][a-z0-9._-]{2,49}$'),
  password_hash   text not null check (password_hash like '$argon2id$%'),
  created_at      timestamptz not null default now(),
  created_by      bigint references org.staff -- null: made together with the first shop
);

-- Every password that was tried. The name that was typed is only here as a hash: people type a password there too.
create table org.password_attempt (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references org.organization,
  login_hash      bytea not null check (octet_length(login_hash) = 32),
  device_id       bigint, -- the browser was signed in as this one before. Null: a browser that nobody knows
  staff_id        bigint references org.staff, -- null: there is no such account
  was_right       boolean, -- null: nobody tried. The clock of the server had gone back, see org.begin_password
  at              timestamptz not null default clock_timestamp()
);
create index on org.password_attempt (login_hash, at);
create index on org.password_attempt (at) where staff_id is null; -- to remove them
create index password_attempt_clock on org.password_attempt (login_hash, id) where was_right is null;

create table org.device_session (
  shop_id    bigint not null references org.shop,
  id         bigint generated always as identity,
  device_id  bigint not null,
  staff_id   bigint not null references org.staff, -- the owner whose account signed it in
  token_hash bytea not null check (octet_length(token_hash) = 32),
  created_at timestamptz not null default now(),
  ended_at   timestamptz,
  ended_by   bigint references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, device_id) references org.device,
  check (num_nonnulls(ended_at, ended_by) <> 1)
);
create unique index device_session_one_live on org.device_session (shop_id, device_id) where ended_at is null;
create index on org.device_session (token_hash);

-- Who worked on which device, from when until when. Issue 41 adds what happens without a network.
create table org.staff_unlock (
  shop_id     bigint not null references org.shop,
  id          bigint generated always as identity,
  device_id   bigint not null,
  session_id  bigint not null,
  staff_id    bigint not null references org.staff,
  unlocked_at timestamptz not null default now(),
  active_at   timestamptz not null default now(), -- when the page last said that somebody is using it
  locked_at   timestamptz,
  locked_why  text check (locked_why in ('locked', 'idle', 'next_person', 'signed_out', 'changed')),
  primary key (shop_id, id),
  foreign key (shop_id, device_id) references org.device,
  foreign key (shop_id, session_id) references org.device_session,
  check (num_nonnulls(locked_at, locked_why) <> 1)
);
create unique index staff_unlock_one_live on org.staff_unlock (shop_id, device_id) where locked_at is null;
create index on org.staff_unlock (shop_id, session_id, active_at);

-- A code that lets one person set a PIN once. It is used when a row of org.staff_pin names it.
create table org.pin_code (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references org.organization,
  staff_id        bigint not null references org.staff,
  hash            text not null check (hash like '$argon2id$%'),
  valid_until     timestamptz not null,
  created_at      timestamptz not null default now(),
  created_by      bigint not null references org.staff,
  unique (staff_id, id)
);

-- Every PIN that a person ever had: the last row is the one of today. Hint is the first byte of
-- SHA-256(hint_salt, PIN). It can only be made while the PIN is known, and issue 41 sends it to a till, where it finds
-- a typing mistake. There is one for each PIN: two would leave some 15 possible PINs.
create table org.staff_pin (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references org.organization,
  staff_id        bigint not null references org.staff,
  pin_code_id     bigint unique, -- null: changed with the PIN from before
  hash            text not null check (hash like '$argon2id$%'),
  hint_salt       bytea not null check (octet_length(hint_salt) = 16),
  hint            smallint not null check (hint between 0 and 255),
  valid_from      timestamptz not null default now(),
  foreign key (staff_id, pin_code_id) references org.pin_code (staff_id, id)
);
create index on org.staff_pin (staff_id, id);

-- Every PIN and code that was tried, without what was typed, and every pause that an owner ended. Counted per person
-- over all shops, so a row belongs to the group. A row 'clock' says that the clock of the server had gone back: what
-- was tried before that row and is later counts as of that row, so it keeps nobody out for long and is not forgotten either.
create table org.pin_attempt (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references org.organization,
  staff_id        bigint not null references org.staff,
  at_shop_id      bigint not null,
  device_id       bigint not null,
  source          text not null check (source in ('unlock', 'change', 'code', 'owner', 'clock')),
  result          text not null check (result in ('right', 'wrong', 'lifted', 'clock')),
  at              timestamptz not null default clock_timestamp(), -- after the wait for the lock, not when the transaction began
  created_by      bigint references org.staff, -- the owner who ended the pause
  foreign key (at_shop_id, device_id) references org.device,
  check ((result = 'lifted') = (source = 'owner') and (result = 'lifted') = (created_by is not null) and (result = 'clock') = (source = 'clock'))
);
create index on org.pin_attempt (staff_id, at);
create index pin_attempt_clock on org.pin_attempt (staff_id, id) where source = 'clock';

-- An owner of a shop now, who may manage it: the same as in org.keep_owner.
create function org.is_owner(shop bigint, staff bigint) returns boolean language sql stable
  return exists (select from org.staff_shop p join org.staff s on s.id = p.staff_id
    where p.shop_id = $1 and s.id = $2 and p.role = 'owner' and s.active and (p.valid_until is null or p.valid_until >= org.today())
      and not exists (select from org.staff_permission c where c.shop_id = $1 and c.staff_id = $2 and c.permission = 'manage-shop' and not c.allowed));

-- After how long without use a screen locks. Null: this person does not work in the shop today. The settings of the shop
-- come with SYS-01.
create function org.idle_limit(shop bigint, staff bigint) returns interval language sql stable
  return (select case when bool_or(p.role = 'pharmacist') then interval '2 minutes' else interval '10 minutes' end
    from org.staff_shop p join org.staff s on s.id = p.staff_id
    where p.shop_id = $1 and s.id = $2 and s.active and (p.valid_until is null or p.valid_until >= org.today()) having count(*) > 0);

-- Who sends a request, from the hash of what is in the cookie. No row: sign in again. No person: locked. It is asked
-- before there is a scope, for every request, so what was taken away from somebody counts at once. The page locks
-- itself. This is later by 30 seconds, for a report that is still on its way. Use that lies in the future is no use: the
-- clock went back, and nobody knows when it was.
create function org.session_of(token_hash bytea) returns table (shop_id bigint, device_id bigint, session_id bigint, unlock_id bigint, staff_id bigint)
  language sql stable security definer set search_path = '' as $$
  select s.shop_id, s.device_id, s.id, u.id, u.staff_id
  from org.device_session s join org.device d on d.shop_id = s.shop_id and d.id = s.device_id
    left join org.staff_unlock u on u.shop_id = s.shop_id and u.session_id = s.id and u.locked_at is null
      and u.active_at between now() - org.idle_limit(u.shop_id, u.staff_id) - interval '30 seconds' and now() + interval '30 seconds'
  where s.token_hash = $1 and s.ended_at is null and d.revoked_at is null and org.is_owner(s.shop_id, s.staff_id)
    and greatest(s.created_at, (select max(l.active_at) from org.staff_unlock l where l.shop_id = s.shop_id and l.session_id = s.id)) > now() - interval '30 days'
$$;

-- What decides about one password: the hash, and how often this name was tried wrong in the 24 hours before the last
-- wrong time. A browser that was signed in once is counted apart, so nobody outside can stop it. The lock lets one
-- request for a name through at a time. When the clock went back, the first request writes that down, and what was tried
-- before and is later counts as of then. Older than 25 hours is nothing that a pause can still come from.
-- +goose StatementBegin
create function org.begin_password(login text, login_hash bytea, token_hash bytea)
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
    from last left join org.account o on o.login = $1;
end $$;
-- +goose StatementEnd

-- Writes down how it ended. What was typed for a name that does not exist is kept for a day, and the note about the
-- clock for as long as something can still count because of it.
-- +goose StatementBegin
create function org.end_password(login_hash bytea, device_id bigint, staff_id bigint, was_right boolean) returns void
  language sql security definer set search_path = '' as $$
  delete from org.password_attempt a where a.staff_id is null and a.at < now() - interval '1 day'
    and (a.was_right is not null or not exists (select from org.password_attempt l
      where l.login_hash = a.login_hash and l.was_right is not null and l.at > now() - interval '25 hours'));
  insert into org.password_attempt (organization_id, login_hash, device_id, staff_id, was_right) select o.id, $1, $2, $3, $4 from org.organization o;
$$;
-- +goose StatementEnd

-- The PINs of one person who works in the shop of this transaction, the one of today first.
create function org.pins_of(staff bigint) returns table (hash text, hint_salt bytea, hint smallint)
  language sql stable security definer set search_path = '' as $$
  select p.hash, p.hint_salt, p.hint from org.staff_pin p where p.staff_id = $1 and org.idle_limit(org.shop(), $1) is not null order by p.id desc
$$;

-- The last code of such a person, when it can still be used.
create function org.pin_code_of(staff bigint) returns table (id bigint, hash text)
  language sql stable security definer set search_path = '' as $$
  select c.id, c.hash from org.pin_code c
  where c.id = (select max(l.id) from org.pin_code l where l.staff_id = $1) and c.valid_until > clock_timestamp()
    and not exists (select from org.staff_pin p where p.pin_code_id = c.id) and org.idle_limit(org.shop(), $1) is not null
$$;

-- The first shop with its owner. The server may not add a shop, and this one refuses a second time, by the index
-- organization_only_one.
-- +goose StatementBegin
create function org.create_first_shop(organization text, legal_entity text, shop text, owner text, login text, password_hash text) returns bigint
  language sql security definer set search_path = ''
begin atomic
  with o as (insert into org.organization (name) values ($1) returning id),
    e as (insert into org.legal_entity (organization_id, name) select o.id, $2 from o returning id),
    h as (insert into org.shop (legal_entity_id, name) select e.id, $3 from e returning id),
    p as (insert into org.staff (organization_id, name) select o.id, $4 from o returning id),
    r as (insert into org.staff_shop (shop_id, staff_id, role) select h.id, p.id, 'owner' from h, p),
    a as (insert into org.account (organization_id, staff_id, login, password_hash) select o.id, p.id, $5, $6 from o, p)
  select h.id from h;
end;
-- +goose StatementEnd

-- A shop keeps an owner with an account, without a last day. Otherwise no device could be signed in any more, and those
-- that are would stop at once (org.session_of). It is like org.keep_owner, and takes the same lock.
-- +goose StatementBegin
create function org.keep_account() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  person pg_catalog.int8 := case when tg_table_name = 'staff' then to_jsonb(old) ->> 'id' else to_jsonb(coalesce(old, new)) ->> 'staff_id' end;
  shop   pg_catalog.int8 := to_jsonb(coalesce(old, new)) ->> 'shop_id'; -- null for staff: every shop of that person
begin
  perform from org.organization for no key update;
  if exists (select from org.account a where a.staff_id = person) and exists (
    select from org.shop h where (h.id = shop or shop is null and exists (
        select from org.staff_shop p where p.shop_id = h.id and p.staff_id = person and p.role = 'owner'))
      and not exists (select from org.account a join org.staff_shop p on p.staff_id = a.staff_id
        where p.shop_id = h.id and p.role = 'owner' and p.valid_until is null and org.is_owner(h.id, a.staff_id))
  ) then
    raise exception 'a shop keeps an owner with an account' using errcode = 'restrict_violation', constraint = 'shop_keeps_account';
  end if;
  return null;
end $$;
-- +goose StatementEnd
create trigger keep_account after update on org.staff for each row when (old.active and not new.active) execute function org.keep_account();
create trigger keep_account after update or delete on org.staff_shop for each row when (old.role = 'owner') execute function org.keep_account();
create trigger keep_account after insert or update on org.staff_permission for each row
  when (new.permission = 'manage-shop' and not new.allowed) execute function org.keep_account();

-- Whoever gets a new PIN, another role, or is closed has to unlock again, on every device: somebody else may be there in
-- their name. The device that sets the PIN goes on. What was idle for too long ended back then, as in LockScreens.
-- +goose StatementBegin
create function org.end_unlocks() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  person pg_catalog.int8 := to_jsonb(coalesce(new, old)) ->> case when tg_table_name = 'staff' then 'id' else 'staff_id' end;
  here   pg_catalog.int8 := case when tg_table_name = 'staff_pin' then nullif(current_setting('pf.device_id', true), '') end;
begin
  update org.staff_unlock u set (locked_at, locked_why) =
    (select least(l.at, now()), case when l.at < now() then 'idle' else 'changed' end
      from (select u.active_at + coalesce(org.idle_limit(u.shop_id, u.staff_id), interval '10 minutes') as at) l)
  where u.staff_id = person and u.locked_at is null and (u.shop_id = org.shop() and u.device_id = here) is not true;
  return null;
end $$;
-- +goose StatementEnd
create trigger end_unlocks after insert on org.staff_pin for each row execute function org.end_unlocks();
create trigger end_unlocks after insert or update or delete on org.staff_shop for each row execute function org.end_unlocks();
create trigger end_unlocks after update on org.staff for each row when (old.active and not new.active) execute function org.end_unlocks();

create trigger trace after insert or update or delete on org.device for each row execute function platform.trace('code', 'name', 'revoked_at');
create trigger trace after insert or update or delete on org.account for each row execute function platform.trace('staff_id');
create trigger trace after insert or update or delete on org.device_session for each row execute function platform.trace('device_id', 'staff_id');
create trigger trace after insert or update or delete on org.pin_code for each row execute function platform.trace('staff_id', 'valid_until');
create trigger trace after insert or update or delete on org.staff_pin for each row execute function platform.trace('staff_id', 'pin_code_id');

alter table org.device enable row level security;
alter table org.account enable row level security;
alter table org.password_attempt enable row level security;
alter table org.device_session enable row level security;
alter table org.staff_unlock enable row level security;
alter table org.pin_code enable row level security;
alter table org.staff_pin enable row level security;
alter table org.pin_attempt enable row level security;
create policy share on org.account using (organization_id = (select org.organization()));
create policy share on org.password_attempt using (organization_id = (select org.organization()));
create policy share on org.pin_code using (organization_id = (select org.organization()));
create policy share on org.staff_pin using (organization_id = (select org.organization()));
create policy share on org.pin_attempt using (organization_id = (select org.organization()));
create policy see on org.device for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.device for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on org.device_session for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.device_session for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on org.device_session for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on org.staff_unlock for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.staff_unlock for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on org.staff_unlock for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));

grant select, insert on org.device, org.staff_unlock, org.pin_attempt to pharmaflow_app;
grant select (shop_id, id, device_id, staff_id, created_at, ended_at, ended_by), insert, update (ended_at, ended_by) on org.device_session to pharmaflow_app;
grant update (active_at, locked_at, locked_why) on org.staff_unlock to pharmaflow_app;
grant insert on org.pin_code, org.staff_pin to pharmaflow_app;
grant execute on function org.is_owner(bigint, bigint), org.idle_limit(bigint, bigint), org.session_of(bytea), org.begin_password(text, bytea, bytea),
  org.end_password(bytea, bigint, bigint, boolean), org.pins_of(bigint), org.pin_code_of(bigint), org.create_first_shop(text, text, text, text, text, text) to pharmaflow_app;

-- +goose Down
drop trigger keep_account on org.staff;
drop trigger keep_account on org.staff_shop;
drop trigger keep_account on org.staff_permission;
drop trigger end_unlocks on org.staff;
drop trigger end_unlocks on org.staff_shop;
drop trigger end_unlocks on org.staff_pin;
drop function org.end_unlocks(), org.keep_account(), org.create_first_shop(text, text, text, text, text, text), org.pin_code_of(bigint), org.pins_of(bigint),
  org.end_password(bytea, bigint, bigint, boolean), org.begin_password(text, bytea, bytea), org.session_of(bytea), org.idle_limit(bigint, bigint), org.is_owner(bigint, bigint);
drop table org.pin_attempt, org.staff_pin, org.pin_code, org.staff_unlock, org.device_session, org.password_attempt, org.account, org.device;
