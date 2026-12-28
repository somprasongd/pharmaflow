-- +goose Up
-- The pictures that people sent who may not edit products (PRD-01/S78). One waits for each product until somebody who may takes
-- or declines it, or the next one comes in its place. Only then the product has it. The rows stay: a picture that is sent
-- again, because the first answer was lost, finds its own.
create table catalog.sent_picture (
  id              bigint generated always as identity primary key,
  organization_id bigint not null default org.organization() references org.organization,
  product_id      bigint not null references catalog.product,
  file_id         bigint not null,
  event_id        uuid not null, -- the page made it, one for each picture that somebody sends
  from_shop       bigint not null default org.shop() references org.shop, -- where it was sent. The product is of the whole group
  seen_file_id    bigint, -- the picture that the product had then. Null: none
  is_renamed      boolean not null default false, -- the name or the strength changed while it waited
  outcome         text constraint sent_picture_outcome_known check (outcome in ('taken', 'declined', 'replaced')), -- null: it waits
  ended_at        timestamptz,
  ended_by        bigint references org.staff,
  created_at      timestamptz not null default now(),
  created_by      bigint not null references org.staff,
  constraint sent_picture_of_group foreign key (organization_id, file_id) references platform.file_object (organization_id, id),
  constraint sent_picture_file_once unique (file_id),
  constraint sent_picture_once unique (product_id, created_by, event_id),
  constraint sent_picture_ended_by_one check (num_nonnulls(outcome, ended_at, ended_by) in (0, 3))
);
create unique index sent_picture_one_waits on catalog.sent_picture (product_id) where outcome is null;

create trigger trace after insert or update or delete on catalog.sent_picture for each row
  execute function platform.trace('product_id', 'file_id', 'from_shop', 'seen_file_id', 'is_renamed', 'outcome', 'ended_at', 'ended_by');
alter table catalog.sent_picture enable row level security;
create policy share on catalog.sent_picture using (organization_id = (select org.organization()));
grant select, insert (product_id, file_id, event_id, seen_file_id, created_by), update (is_renamed, outcome, ended_at, ended_by) on catalog.sent_picture to pharmaflow_app;

-- +goose Down
drop table catalog.sent_picture;
