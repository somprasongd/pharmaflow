-- +goose Up
-- The label of the central data that a pharmacist chose for a product. Every shop of the legal entity has it, and no other one sees it. It is one
-- for each audience, and one more for each symptom that the shop named. The row stays when the drug or the label is another one: the program does
-- not use it then, and says that somebody has to choose again. It also stays when nobody wants the choice any more: no code.
create table label.product_label (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null default org.legal_entity() references org.legal_entity,
  product_id      bigint not null references catalog.product,
  audience        text not null check (audience in ('any', 'adult', 'child')), -- whom it was chosen for. The label says itself whom it is for, and that comes first
  symptom         text check (org.is_detail(symptom, 60)), -- null: whatever it is for
  code            text references drugref.content (code),
  drug_key        text not null, -- what was in the product then
  label_key       text not null, -- for which drug, strength and age the label was then
  version         int not null default 1,
  chosen_at       timestamptz not null default now(), -- or no longer wanted
  chosen_by       bigint not null references org.staff,
  constraint product_label_one_each unique nulls not distinct (legal_entity_id, product_id, audience, symptom)
);
create index on label.product_label (product_id);
create trigger trace after insert or update or delete on label.product_label for each row execute function platform.trace('product_id', 'audience', 'code', 'chosen_at', 'chosen_by');
alter table label.product_label enable row level security;
create policy share on label.product_label using (legal_entity_id = (select org.legal_entity()));
grant select, insert (product_id, audience, symptom, code, drug_key, label_key, chosen_by), update (code, drug_key, label_key, version, chosen_at, chosen_by) on label.product_label to pharmaflow_app;

-- One row whenever the ingredients, the form, the route or a strength of a product became another, or its name when no strength is known. The whole group shares the product, so this is of the group. It is a part
-- of the drug key: after 5 mg, 10 mg and 5 mg again nobody has chosen a label for the product as it is now.
create table label.drug_change (
  id              bigint generated always as identity primary key,
  organization_id bigint not null default org.organization() references org.organization,
  product_id      bigint not null references catalog.product,
  created_at      timestamptz not null default now(),
  created_by      bigint not null references org.staff
);
create index on label.drug_change (product_id);
alter table label.drug_change enable row level security;
create policy share on label.drug_change using (organization_id = (select org.organization()));
grant select, insert (product_id, created_by) on label.drug_change to pharmaflow_app;

-- +goose Down
drop table label.product_label, label.drug_change;
