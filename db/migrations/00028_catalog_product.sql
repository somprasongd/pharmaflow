-- +goose Up
-- The products of the shops: shared by the whole group (docs/design/13 section 3). Here only what a shop types itself;
-- barcodes, prices, pictures, categories and what a branch sells come with the jobs that need them.
-- Null means not known, but for per_amount and per_unit: the strength is then in one of the base unit.
create table catalog.product (
  id                   bigint generated always as identity primary key,
  organization_id      bigint not null default org.organization() references org.organization,
  -- The revision it was copied from, and up to which release its changes were looked at. All null: the shop added it.
  item_id              bigint,
  item_revision_id     bigint,
  seen_release_id      bigint references drugref.release,
  -- What it is. Null: not said yet, and it cannot be sold. There is none for tobacco or alcohol (docs/design/04).
  kind                 text constraint product_kind_known check (kind in ('drug', 'herbal', 'medical_supply', 'supplement', 'food', 'cosmetic', 'household', 'other')),
  kind_by              bigint references org.staff,
  kind_at              timestamptz,
  was_drug             boolean not null default false, -- somebody made something else of a drug, and no pharmacist has looked: it cannot be sold
  named_like_drug      boolean not null default false, -- not a drug, they say, but a drug in the central data has its name, and no pharmacist has looked: it cannot be sold
  legal_class          text references drugref.legal_class, -- of a drug. Null: not known, and it cannot be sold
  -- The pharmacist who confirmed the kind, the legal class and what is in it, all as they are now. A change of one of
  -- them takes it back. Null: nobody has. Such a drug cannot be sold, and anything else waits for the pharmacist to look.
  checked_by           bigint references org.staff,
  checked_at           timestamptz,
  trade_name           text not null check (org.is_detail(trade_name, 200)),
  name_th              text check (org.is_detail(name_th, 200)),
  generic_name         text check (org.is_detail(generic_name, 500)),
  strength_text        text check (org.is_detail(strength_text, 500)),
  dosage_form          text references drugref.dosage_form,
  route                text constraint product_route_known check (route in ('oral', 'oromucosal', 'topical', 'eye', 'ear', 'nasal', 'inhaled', 'vaginal', 'rectal', 'injection', 'other')),
  is_kit               boolean not null default false,
  has_ingredient       boolean, -- false: there is none, such as gauze. Null: not known, so nothing can be checked
  ingredients_complete boolean not null default false, -- false with has_ingredient: only some are known
  manufacturer         text check (org.is_detail(manufacturer, 200)),
  registration_no      text check (org.is_detail(registration_no, 100)),
  version              integer not null default 1,
  created_at           timestamptz not null default now(),
  created_by           bigint references org.staff,
  updated_at           timestamptz not null default now(),
  updated_by           bigint references org.staff,
  foreign key (item_id, item_revision_id) references drugref.item_revision (item_id, id),
  constraint product_copied_whole check (num_nonnulls(item_id, item_revision_id, seen_release_id) in (0, 3)),
  constraint product_kind_said check (num_nonnulls(kind, kind_by, kind_at) in (0, 3)),
  constraint product_class_of_drug check (legal_class is null or kind is not distinct from 'drug'),
  constraint product_class_is_one check (legal_class <> 'unknown'), -- "look at the registration" is not a class
  constraint product_checked_by_one check (num_nonnulls(checked_by, checked_at) in (0, 2)),
  constraint product_checked_what check (checked_at is null or kind is not null and (kind <> 'drug' or legal_class is not null)),
  constraint product_was_drug check (not was_drug or checked_at is null and kind is distinct from 'drug'),
  constraint product_named_like_drug check (not named_like_drug or checked_at is null and kind is not null and kind <> 'drug'),
  constraint product_drug_has_ingredient check (not (kind is not distinct from 'drug' and has_ingredient is false)), -- it would skip every check for allergy and interactions
  constraint product_complete check (not ingredients_complete or has_ingredient is true)
);
create index on catalog.product (item_id);

create table catalog.product_ingredient (
  id              bigint generated always as identity primary key,
  organization_id bigint not null default org.organization() references org.organization,
  product_id      bigint not null references catalog.product,
  position        integer not null check (position > 0),
  ingredient_id   bigint references drugref.ingredient, -- null: not in the register, so it cannot be checked
  substance_name  text not null check (org.is_detail(substance_name, 200)), -- with an ingredient_id: its name in the register
  strength        numeric check (strength > 0), -- of the ingredient, never of its salt
  strength_unit   text references drugref.strength_unit,
  per_amount      numeric check (per_amount > 0), -- 125 mg in 5 mL
  per_unit        text references drugref.strength_unit,
  created_at      timestamptz not null default now(),
  created_by      bigint references org.staff,
  unique (product_id, position),
  unique (product_id, ingredient_id),
  check (num_nonnulls(strength, strength_unit) in (0, 2)),
  check (num_nonnulls(per_amount, per_unit) in (0, 2)),
  check (strength is not null or per_amount is null)
);
create index on catalog.product_ingredient (ingredient_id);

create table catalog.product_unit (
  id              bigint generated always as identity primary key,
  organization_id bigint not null default org.organization() references org.organization,
  product_id      bigint not null references catalog.product,
  name            text not null check (org.is_detail(name, 50)),
  factor          integer not null check (factor > 0), -- how many of the base unit. It never changes: another number is another unit
  is_base         boolean not null,
  created_at      timestamptz not null default now(),
  created_by      bigint references org.staff,
  updated_at      timestamptz not null default now(),
  updated_by      bigint references org.staff,
  unique (product_id, name, factor),
  constraint product_unit_base_is_one check (not is_base or factor = 1)
);
create unique index product_one_base_unit on catalog.product_unit (product_id) where is_base;

create trigger trace after insert or update or delete on catalog.product for each row
  execute function platform.trace('item_id', 'item_revision_id', 'seen_release_id', 'kind', 'kind_by', 'kind_at', 'was_drug', 'named_like_drug', 'legal_class', 'checked_by', 'checked_at',
    'trade_name', 'name_th', 'generic_name', 'strength_text', 'dosage_form', 'route', 'is_kit', 'has_ingredient', 'ingredients_complete', 'manufacturer', 'registration_no');
create trigger trace after insert or update or delete on catalog.product_ingredient for each row
  execute function platform.trace('product_id', 'position', 'ingredient_id', 'substance_name', 'strength', 'strength_unit', 'per_amount', 'per_unit');
create trigger trace after insert or update or delete on catalog.product_unit for each row execute function platform.trace('product_id', 'name', 'factor', 'is_base');

alter table catalog.product enable row level security;
alter table catalog.product_ingredient enable row level security;
alter table catalog.product_unit enable row level security;
create policy share on catalog.product using (organization_id = (select org.organization()));
create policy share on catalog.product_ingredient using (organization_id = (select org.organization()));
create policy share on catalog.product_unit using (organization_id = (select org.organization()));
grant select, insert, update on catalog.product to pharmaflow_app; -- never removed: bills point at it
grant select, insert, delete on catalog.product_ingredient to pharmaflow_app;
grant select, insert, update (name, updated_at, updated_by) on catalog.product_unit to pharmaflow_app;

-- +goose Down
drop table catalog.product_unit, catalog.product_ingredient, catalog.product;
