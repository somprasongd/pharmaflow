-- +goose Up
-- The files that show an answer (SYS-09/S40, document 02 section 12): the letter, or more pages of it. Only added, never
-- changed. The last answer of a topic with a number of its letter and one of these is what confirms the topic, and
-- internal/modules/org/evidence.go decides that when it is read, so that nothing here has to follow a new answer.
create table org.shop_option_file (
  shop_id    bigint not null references org.shop,
  id         bigint generated always as identity,
  answer_id  bigint not null,
  file_id    bigint not null,
  reason     text constraint shop_option_file_known check (reason in ('wrong_file', 'incomplete', 'more')), -- why there is another one. Null: the first
  created_at timestamptz not null default now(),
  created_by bigint not null references org.staff,
  primary key (shop_id, id),
  unique (shop_id, file_id),
  foreign key (shop_id, answer_id) references org.shop_option_answer,
  foreign key (shop_id, file_id) references platform.file_object (shop_id, id)
);
create unique index shop_option_file_first on org.shop_option_file (shop_id, answer_id) where reason is null;

create trigger trace after insert or update or delete on org.shop_option_file for each row execute function platform.trace('answer_id', 'file_id', 'reason');
alter table org.shop_option_file enable row level security;
create policy see on org.shop_option_file for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on org.shop_option_file for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert on org.shop_option_file to pharmaflow_app;

-- +goose Down
drop table org.shop_option_file;
