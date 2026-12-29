-- +goose Up
-- A label that the shop wrote itself for a product. Every shop of the legal entity has it, and no other one sees it. What it says is in its revisions, and
-- the last one that a pharmacist accepted is used. A row stays when nobody wants the label any more.
create table label.own_label (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null default org.legal_entity() references org.legal_entity,
  product_id      bigint not null references catalog.product,
  version         int not null default 1, -- another one with every revision and every decision
  ended_at        timestamptz, -- for good. Null: not
  ended_by        bigint references org.staff,
  constraint own_label_of_entity unique (legal_entity_id, id),
  constraint own_label_of_product unique (legal_entity_id, product_id, id),
  constraint own_label_ended_by_one check (num_nonnulls(ended_at, ended_by) in (0, 2))
);
create index on label.own_label (product_id);

-- What it says never changes. Only the answer of the pharmacist is added, once.
create table label.own_revision (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null default org.legal_entity() references org.legal_entity,
  own_label_id    bigint not null,
  number          int not null check (number > 0),
  drug_key        text not null, -- what was in the product then, as in product_label
  name            text not null check (org.is_detail(name, 100)),
  audience        text not null check (audience in ('any', 'adult', 'child')),
  min_age_months  int check (min_age_months > 0), -- as in drugref.label
  max_age_months  int check (max_age_months > 0),
  written_at      timestamptz not null default now(),
  written_by      bigint not null references org.staff,
  is_accepted     boolean, -- null: it waits for a pharmacist, or did until there was a newer one
  reason          text check (org.is_detail(reason, 200)), -- why not
  decided_at      timestamptz,
  decided_by      bigint references org.staff,
  foreign key (legal_entity_id, own_label_id) references label.own_label (legal_entity_id, id),
  constraint own_revision_of_entity unique (legal_entity_id, id),
  constraint own_revision_once unique (own_label_id, number),
  constraint own_revision_decided_by_one check (num_nonnulls(is_accepted, decided_at, decided_by) in (0, 3)),
  constraint own_revision_says_why_not check ((reason is not null) = (is_accepted is false)),
  check (min_age_months < max_age_months)
);

-- As drugref.label_line, with the same check of the numbers.
create table label.own_line (
  legal_entity_id    bigint not null default org.legal_entity() references org.legal_entity,
  revision_id        bigint not null,
  position           int not null,
  field              text not null check (field in ('used_for', 'dose', 'frequency', 'meal', 'warning')),
  phrase_revision_id bigint references drugref.phrase,
  numbers            jsonb not null default '{}' check (drugref.values_ok(numbers)),
  text_th            text check (org.is_detail(text_th, 300) and text_th !~ '[{}]'),
  primary key (revision_id, position),
  foreign key (legal_entity_id, revision_id) references label.own_revision (legal_entity_id, id),
  check (num_nonnulls(phrase_revision_id, text_th) = 1),
  check (text_th is null or numbers = '{}')
);
create trigger line_fits before insert on label.own_line for each row execute function drugref.line_fits();
grant execute on function drugref.values_ok(jsonb), drugref.marks(text) to pharmaflow_app;

create trigger trace after insert or update or delete on label.own_label for each row execute function platform.trace('product_id', 'ended_at', 'ended_by');
create trigger trace after insert or update or delete on label.own_revision for each row execute function platform.trace('own_label_id', 'number', 'audience', 'written_at', 'written_by', 'is_accepted', 'decided_at', 'decided_by');
alter table label.own_label enable row level security;
alter table label.own_revision enable row level security;
alter table label.own_line enable row level security;
create policy share on label.own_label using (legal_entity_id = (select org.legal_entity()));
create policy see on label.own_revision for select using (legal_entity_id = (select org.legal_entity()));
create policy add on label.own_revision for insert with check (legal_entity_id = (select org.legal_entity()));
create policy decide on label.own_revision for update using (legal_entity_id = (select org.legal_entity()) and is_accepted is null) with check (legal_entity_id = (select org.legal_entity()));
create policy share on label.own_line using (legal_entity_id = (select org.legal_entity()));
grant select, insert (product_id), update (version, ended_at, ended_by) on label.own_label to pharmaflow_app;
grant select, insert (own_label_id, number, drug_key, name, audience, min_age_months, max_age_months, written_by, is_accepted, decided_at, decided_by), update (is_accepted, reason, decided_at, decided_by) on label.own_revision to pharmaflow_app;
grant select, insert (revision_id, position, field, phrase_revision_id, numbers, text_th) on label.own_line to pharmaflow_app;

-- A choice may be one of these, of the same product.
alter table label.product_label add column own_label_id bigint,
  add constraint product_label_own foreign key (legal_entity_id, product_id, own_label_id) references label.own_label (legal_entity_id, product_id, id),
  add constraint product_label_of_one check (num_nonnulls(code, own_label_id) < 2);
grant insert (own_label_id), update (own_label_id) on label.product_label to pharmaflow_app;
drop trigger trace on label.product_label;
create trigger trace after insert or update or delete on label.product_label for each row execute function platform.trace('product_id', 'audience', 'code', 'own_label_id', 'chosen_at', 'chosen_by');

-- +goose Down
revoke execute on function drugref.values_ok(jsonb), drugref.marks(text) from pharmaflow_app;
drop trigger trace on label.product_label;
create trigger trace after insert or update or delete on label.product_label for each row execute function platform.trace('product_id', 'audience', 'code', 'chosen_at', 'chosen_by');
alter table label.product_label drop column own_label_id;
drop table label.own_line, label.own_revision, label.own_label;
