-- +goose Up
-- When a shop wants its shifts cut, by day of the week and Thai time (PAY-08, docs/design/02 section 5). No row: it has no such time, and what it would have is in
-- cash.ReadPlan. Nothing cuts a shift yet.
create table cash.cutoff_plan (
  shop_id          bigint not null default org.shop() references org.shop,
  id               bigint generated always as identity,
  mode             text not null check (mode in ('cut', 'remind')), -- remind: the shift goes on until somebody closes it
  count_minutes    smallint not null check (count_minutes between 5 and 720), -- a shift that nobody counted for longer than this is told to the owner
  mode_changed_at  timestamptz not null default clock_timestamp(),
  version          integer not null default 1,
  updated_at       timestamptz not null default now(),
  updated_by       bigint not null references org.staff,
  primary key (shop_id, id),
  unique (shop_id)
);
create trigger trace after insert or update or delete on cash.cutoff_plan for each row execute function platform.trace('mode', 'count_minutes');
alter table cash.cutoff_plan enable row level security;
create policy see on cash.cutoff_plan for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on cash.cutoff_plan for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on cash.cutoff_plan for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (mode, count_minutes, updated_by), update (mode, count_minutes, mode_changed_at, version, updated_at, updated_by) on cash.cutoff_plan to pharmaflow_app;

-- A row is added and removed, and never changed, so an entry of the audit log has all of it.
create table cash.shift_cutoff (
  shop_id    bigint not null default org.shop() references cash.cutoff_plan (shop_id),
  id         bigint generated always as identity,
  minute     smallint not null check (minute between 0 and 1439), -- of the day in Thailand: 1080 is 18:00
  weekdays   smallint not null check (weekdays between 1 and 127), -- the sum of 1 for Monday, 2 for Tuesday, 4 for Wednesday, up to 64 for Sunday
  is_on      boolean not null,
  created_at timestamptz not null default clock_timestamp(), -- no device cuts at a time of this row before it, or before the mode changed
  created_by bigint not null references org.staff,
  primary key (shop_id, id)
);
-- Whoever adds rows locks the plan first (cash.LockPlan): two at once do not see the rows of each other.
-- +goose StatementBegin
create function cash.fits() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select count(*) >= 20 or bool_or(t.minute = new.minute and t.weekdays & new.weekdays > 0) from cash.shift_cutoff t where t.shop_id = new.shop_id) then
    raise exception 'a shop has at most 20 of these, and no time twice on one day' using errcode = 'check_violation', constraint = 'shift_cutoff_fits', schema = 'cash', table = 'shift_cutoff';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger fits before insert on cash.shift_cutoff for each row execute function cash.fits();
create trigger trace after insert or update or delete on cash.shift_cutoff for each row execute function platform.trace('minute', 'weekdays', 'is_on');
alter table cash.shift_cutoff enable row level security;
create policy see on cash.shift_cutoff for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on cash.shift_cutoff for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy remove on cash.shift_cutoff for delete using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, delete, insert (minute, weekdays, is_on, created_by) on cash.shift_cutoff to pharmaflow_app;

-- +goose Down
drop table cash.shift_cutoff, cash.cutoff_plan;
drop function cash.fits();
