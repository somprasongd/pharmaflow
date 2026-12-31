-- +goose Up
-- A warning that the pharmacists of a legal entity keep to put on labels again. A label has the words themselves and no number of this row, so it never changes with it.
-- Other words are another row. The row stays when nobody wants it any more.
create table label.own_warning (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null default org.legal_entity() references org.legal_entity,
  text_th         text not null check (org.is_detail(text_th, 300) and text_th !~ '[{}]'), -- as in own_line
  added_at        timestamptz not null default now(),
  added_by        bigint not null references org.staff,
  ended_at        timestamptz, -- for good. Null: not
  ended_by        bigint references org.staff,
  constraint own_warning_ended_by_one check (num_nonnulls(ended_at, ended_by) in (0, 2))
);
create unique index own_warning_once on label.own_warning (legal_entity_id, text_th) where ended_at is null;

create trigger trace after insert or update or delete on label.own_warning for each row execute function platform.trace('added_at', 'added_by', 'ended_at', 'ended_by');
alter table label.own_warning enable row level security;
create policy share on label.own_warning using (legal_entity_id = (select org.legal_entity()));
grant select, insert (text_th, added_by), update (ended_at, ended_by) on label.own_warning to pharmaflow_app;

-- Of which product somebody copied the words, and what that product was when they were saved: whoever accepts them sees how it is not this one, also after it was changed.
alter table label.own_revision
  add column copied_from bigint references catalog.product,
  add column copied_version int,
  add column copied_details jsonb check (jsonb_typeof(copied_details) = 'object'), -- as GET /api/products/{id} said it
  add constraint own_revision_copied_whole check (num_nonnulls(copied_from, copied_version, copied_details) in (0, 3));
grant insert (copied_from, copied_version, copied_details) on label.own_revision to pharmaflow_app;

-- +goose Down
alter table label.own_revision drop constraint own_revision_copied_whole, drop column copied_from, drop column copied_version, drop column copied_details;
drop table label.own_warning;
