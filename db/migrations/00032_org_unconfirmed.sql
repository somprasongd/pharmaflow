-- +goose Up
-- What nobody has confirmed that a shop may do (ADR 0022, SYS-09): closed until somebody of the shop opens it. No row:
-- closed. The list with the warnings is in internal/modules/org/topics.go. A later migration adds a key to this check.
create table org.shop_option (
  shop_id     bigint not null references org.shop,
  id          bigint generated always as identity,
  key         text not null constraint shop_option_known check (key in ('drug_item_discount', 'drug_bulk_price', 'drug_bill_discount', 'sell_tramadol')),
  enabled     boolean not null,
  reason      text check (org.is_detail(reason, 200)), -- why it was opened, or that an answer closed it. Null: somebody closed it, which needs no reason
  switched_at timestamptz, -- when it was opened or closed the last time, and by whom. Null: never
  switched_by bigint references org.staff,
  answer      text check (answer in ('can', 'conditional', 'cannot')), -- the last one in org.shop_option_answer. Null: there is none
  version     integer not null default 1,
  updated_at  timestamptz not null default now(),
  updated_by  bigint not null references org.staff,
  primary key (shop_id, id),
  unique (shop_id, key),
  constraint shop_option_said_why check (num_nonnulls(switched_at, switched_by) in (0, 2) and (switched_at is not null or reason is null) and (not enabled or reason is not null)),
  constraint shop_option_refused check (not enabled or answer is distinct from 'cannot')
);

-- The answers that a shop got, for example from the provincial health office. Only added, never changed. An entry of the
-- audit log holds neither who answered nor any text, because they may name a person. None confirms anything before its
-- letter can be attached (document 02 section 12).
create table org.shop_option_answer (
  shop_id     bigint not null references org.shop,
  id          bigint generated always as identity,
  option_id   bigint not null,
  answer      text not null check (answer in ('can', 'conditional', 'cannot')),
  condition   text check (org.is_detail(condition, 1000)),
  letter_no   text check (org.is_detail(letter_no, 100)), -- null: not known
  answered_by text not null check (org.is_detail(answered_by, 100)),
  answered_on date not null,
  message     text not null check (org.is_detail(message, 1000)),
  created_at  timestamptz not null default now(),
  created_by  bigint not null references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, option_id) references org.shop_option,
  constraint shop_option_answer_condition check ((answer = 'conditional') = (condition is not null))
);
create index on org.shop_option_answer (shop_id, option_id);

-- A PIN that somebody enters to approve one thing, while the device stays with who unlocked it. It counts like the others.
alter table org.pin_attempt drop constraint pin_attempt_source_check,
  add constraint pin_attempt_source_check check (source in ('unlock', 'change', 'code', 'owner', 'clock', 'approve'));

create trigger trace after insert or update or delete on org.shop_option for each row execute function platform.trace('key', 'enabled', 'answer');
create trigger trace after insert or update or delete on org.shop_option_answer for each row execute function platform.trace('option_id', 'answer', 'answered_on');

alter table org.shop_option enable row level security;
alter table org.shop_option_answer enable row level security;
create policy see on org.shop_option for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.shop_option for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on org.shop_option for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on org.shop_option_answer for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.shop_option_answer for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert, update (enabled, reason, switched_at, switched_by, answer, version, updated_at, updated_by) on org.shop_option to pharmaflow_app;
grant select, insert on org.shop_option_answer to pharmaflow_app;

-- +goose Down
drop table org.shop_option_answer, org.shop_option;
update org.pin_attempt set source = 'unlock' where source = 'approve';
alter table org.pin_attempt drop constraint pin_attempt_source_check,
  add constraint pin_attempt_source_check check (source in ('unlock', 'change', 'code', 'owner', 'clock'));
