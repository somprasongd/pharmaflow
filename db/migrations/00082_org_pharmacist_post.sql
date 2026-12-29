-- +goose Up
-- Who is the pharmacist in charge of a shop, or stands in for one, and since when (SYS-04, docs/design/04-legal.md section 4, which a pharmacist
-- still has to confirm). Rows are only added: a change or a cancellation is another row, and the one that it replaces does not count any more.
create table org.pharmacist_post (
  shop_id           bigint not null default org.shop() references org.shop,
  id                bigint generated always as identity,
  staff_id          bigint not null references org.staff,
  type              text not null check (type in ('in_charge', 'substitute')),
  replaces_staff_id bigint references org.staff, -- whom a substitute stands in for
  starts_on         date not null, -- these are Thai days
  ends_on           date check (ends_on >= starts_on), -- the last day. Null: no end is known
  notified_on       date, -- when the authority was told. Null: not known
  notice_ref        text check (org.is_detail(notice_ref, 100)),
  replaces_id       bigint, -- the row that this one takes the place of
  is_cancelled      boolean not null default false, -- true: nothing takes the place of that row, and the rest is as it was there
  reason            text check (org.is_detail(reason, 200)),
  created_at        timestamptz not null default now(), -- a bill that was sold before this cannot go by the row. The server may not set it
  created_by        bigint not null default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, replaces_id) references org.pharmacist_post,
  constraint pharmacist_post_replaced_once unique (shop_id, replaces_id),
  constraint pharmacist_post_why check ((replaces_id is null) = (reason is null) and (replaces_id is not null or not is_cancelled)),
  constraint pharmacist_post_substitute check (case type when 'substitute'
    then coalesce(replaces_staff_id <> staff_id and ends_on - starts_on < 60 and notified_on < starts_on, false) else replaces_staff_id is null end)
);

-- +goose StatementBegin
create function org.keep_pharmacist_post() returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'who was in charge stays as it is' using errcode = 'restrict_violation', constraint = 'pharmacist_post_stays';
end $$;
-- +goose StatementEnd
create trigger keep before update or delete on org.pharmacist_post for each row execute function org.keep_pharmacist_post();
create trigger trace after insert or update or delete on org.pharmacist_post for each row
  execute function platform.trace('staff_id', 'type', 'replaces_staff_id', 'starts_on', 'ends_on', 'notified_on', 'replaces_id', 'is_cancelled');

alter table org.pharmacist_post enable row level security;
create policy see on org.pharmacist_post for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.pharmacist_post for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (staff_id, type, replaces_staff_id, starts_on, ends_on, notified_on, notice_ref, replaces_id, is_cancelled, reason) on org.pharmacist_post to pharmaflow_app;

-- +goose Down
drop table org.pharmacist_post;
drop function org.keep_pharmacist_post();
