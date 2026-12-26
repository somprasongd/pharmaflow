-- +goose Up
-- What nobody has confirmed that a shop may do (ADR 0022, SYS-09): closed until somebody of the shop opens it. No row:
-- closed. The list with the warnings is in internal/modules/org/topics.go. A later migration adds a key to this check.
create table org.shop_option (
  shop_id     bigint not null references org.shop,
  id          bigint generated always as identity,
  key         text not null constraint shop_option_known check (key in ('drug_item_discount', 'drug_bulk_price', 'drug_bill_discount', 'sell_tramadol')),
  enabled     boolean not null,
  reason      text check (org.is_detail(reason, 200)), -- why it was opened or closed the last time, by whom and when. Null: never
  switched_at timestamptz,
  switched_by bigint references org.staff,
  can         boolean, -- what the last answer in org.shop_option_answer says. Null: there is none
  version     integer not null default 1,
  updated_at  timestamptz not null default now(),
  updated_by  bigint not null references org.staff,
  primary key (shop_id, id),
  unique (shop_id, key),
  constraint shop_option_said_why check (num_nonnulls(reason, switched_at, switched_by) = 3 or num_nonnulls(reason, switched_at, switched_by) = 0 and not enabled),
  constraint shop_option_refused check (not enabled or can is not false)
);

-- The answers that a shop got, for example from the provincial health office. Only added, never changed. An entry of the
-- audit log holds neither who answered nor the text, because both may name a person.
create table org.shop_option_answer (
  shop_id     bigint not null references org.shop,
  id          bigint generated always as identity,
  option_id   bigint not null,
  can         boolean not null,
  answered_by text not null check (org.is_detail(answered_by, 100)),
  answered_on date not null,
  message     text not null check (org.is_detail(message, 1000)),
  created_at  timestamptz not null default now(),
  created_by  bigint not null references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, option_id) references org.shop_option
);
create index on org.shop_option_answer (shop_id, option_id);

-- A PIN that somebody enters to approve one thing, while the device stays with who unlocked it. It counts like the others.
alter table org.pin_attempt drop constraint pin_attempt_source_check,
  add constraint pin_attempt_source_check check (source in ('unlock', 'change', 'code', 'owner', 'clock', 'approve'));

create trigger trace after insert or update or delete on org.shop_option for each row execute function platform.trace('key', 'enabled', 'can');
create trigger trace after insert or update or delete on org.shop_option_answer for each row execute function platform.trace('option_id', 'can', 'answered_on');

alter table org.shop_option enable row level security;
alter table org.shop_option_answer enable row level security;
create policy see on org.shop_option for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.shop_option for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on org.shop_option for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on org.shop_option_answer for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.shop_option_answer for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert, update (enabled, reason, switched_at, switched_by, can, version, updated_at, updated_by) on org.shop_option to pharmaflow_app;
grant select, insert on org.shop_option_answer to pharmaflow_app;

-- +goose Down
drop table org.shop_option_answer, org.shop_option;
update org.pin_attempt set source = 'unlock' where source = 'approve';
alter table org.pin_attempt drop constraint pin_attempt_source_check,
  add constraint pin_attempt_source_check check (source in ('unlock', 'change', 'code', 'owner', 'clock'));
