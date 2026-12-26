-- +goose Up
-- The central list of what a pharmacy sells (docs/design/13): the drug registrations, the items that a shop copies
-- to its own products, and the other names of ingredients and dosage forms. Only migrations change it.

-- ---------------------------------------------------------------- other names

-- Another spelling, or a salt of the ingredient: "amlodipine besylate" is ING of amlodipine. One name is one ingredient.
create table drugref.ingredient_alias (
  alias         text primary key check (alias = lower(btrim(alias)) and alias ~ '\S'),
  ingredient_id bigint not null references drugref.ingredient,
  kind          text not null check (kind in ('name', 'salt')) -- salt: its weight is not the weight of the ingredient
);
create index on drugref.ingredient_alias (ingredient_id);
-- +goose StatementBegin
create function drugref.alias_is_free() returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (select from drugref.ingredient i where lower(i.name_en) = new.alias and i.id <> new.ingredient_id) then
    raise exception '% already means another ingredient', new.alias;
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger alias_is_free before insert or update on drugref.ingredient_alias for each row execute function drugref.alias_is_free();
-- The other way round: a later release may not name an ingredient as another one is already called.
-- +goose StatementBegin
create function drugref.name_is_free() returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (select from drugref.ingredient_alias a where a.alias = lower(new.name_en) and a.ingredient_id <> new.id) then
    raise exception '% already means another ingredient', new.name_en;
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger name_is_free before insert or update of name_en on drugref.ingredient for each row execute function drugref.name_is_free();

create table drugref.dosage_form_alias (
  name        text primary key check (name = lower(btrim(name)) and name ~ '\S'), -- "film-coated tablet"
  dosage_form text not null references drugref.dosage_form
);

-- ---------------------------------------------------------------- drug registrations

-- What the registration says, as it was written. The program works with item, not with this.
create table drugref.drug_registration (
  id              bigint generated always as identity primary key,
  registration_no text not null unique check (registration_no = btrim(registration_no) and registration_no ~ '\S'),
  trade_name      text not null check (trade_name ~ '\S'),
  name_th         text,
  form_text       text, -- null here and below: not known
  legal_class     text references drugref.legal_class, -- of the registration. The pharmacist confirms the one of the product
  legal_text      text,
  status          text not null check (status in ('active', 'ended')),
  approved_on     date,
  expires_on      date, -- it may be past while the registration is still active: a renewal takes time
  holder          text,
  manufacturer    text,
  country         text,
  appearance_th   text, -- "เม็ดกลมสีส้ม"
  pack_text       text, -- the packs as one text. The units of the item are in item_unit
  essential_list  text,
  condition_text  text, -- "hospitals only"
  has_detail      boolean not null, -- false: only the name, form and class are known yet, so there is no ingredient
  release_id      bigint not null references drugref.release
);

-- One line of the formula. One registration may have several strengths, and variant tells them apart.
create table drugref.registration_ingredient (
  registration_id bigint not null references drugref.drug_registration,
  variant         int not null check (variant > 0),
  position        int not null check (position > 0),
  name_text       text check (name_text ~ '\S'), -- null: the registration has a line without a name
  amount_text     text, -- as registered, often the weight of the salt
  base_text       text, -- "eq. to 500 mg of amoxicillin"
  per_text        text,
  ingredient_id   bigint references drugref.ingredient, -- null: not matched, so the item is "ตรวจไม่ได้"
  primary key (registration_id, variant, position)
);
create index on drugref.registration_ingredient (ingredient_id);

create table drugref.registration_atc (
  registration_id bigint not null references drugref.drug_registration,
  atc_code        text not null check (atc_code ~ '^[A-Z][0-9]{2}([A-Z]([A-Z]([0-9]{2})?)?)?$'),
  primary key (registration_id, atc_code)
);

-- ---------------------------------------------------------------- items

-- generic: the drug by its ingredients, strength, form and route. product: one that is sold, with a trade name.
create table drugref.item (
  id                  bigint generated always as identity primary key,
  code                text not null unique, -- ITM-000001, for ever
  kind                text not null check (kind in ('drug', 'herbal', 'medical_supply', 'supplement', 'food', 'cosmetic', 'household', 'other')),
  level               text not null check (level in ('generic', 'product')),
  status              text not null default 'active' check (status in ('active', 'discontinued')),
  replaced_by_id      bigint references drugref.item,
  generic_item_id     bigint, -- of a product. Null: not a drug, or its formula is not known
  generic_level       text generated always as (case when generic_item_id is not null then 'generic' end) stored,
  generic_key         text, -- of a generic: drugref.formula with the main ingredients
  registration_id     bigint references drugref.drug_registration,
  variant             int check (variant > 0),
  current_revision_id bigint,
  unique (id, level),
  unique (registration_id, variant),
  foreign key (generic_item_id, generic_level) references drugref.item (id, level),
  check (replaced_by_id <> id),
  check ((level = 'generic') = (generic_key is not null)),
  check (level = 'product' or (kind = 'drug' and num_nonnulls(generic_item_id, registration_id) = 0)),
  check (num_nonnulls(registration_id, variant) in (0, 2)),
  check (num_nonnulls(registration_id, generic_item_id) = 0 or kind = 'drug')
);
create unique index item_one_generic on drugref.item (generic_key) where status = 'active';
create index on drugref.item (generic_item_id);

-- What an item says. A revision never changes, so a shop can see what is new since it made its copy.
create table drugref.item_revision (
  id                   bigint generated always as identity primary key,
  item_id              bigint not null,
  level                text not null,
  no                   int not null check (no > 0),
  release_id           bigint not null references drugref.release,
  trade_name           text check (trade_name ~ '\S'),
  name_th              text,
  generic_name         text,
  strength_text        text,
  dosage_form          text references drugref.dosage_form,
  route                text check (route in ('oral', 'oromucosal', 'topical', 'eye', 'ear', 'nasal', 'inhaled', 'vaginal', 'rectal', 'injection', 'other')),
  is_kit               boolean not null default false, -- several drugs in one pack. It gets no formula, so no label
  has_ingredient       boolean, -- false: a supply. Null: not known, so it cannot be checked
  ingredients_complete boolean not null default false, -- true: every line of the formula is matched to an ingredient
  manufacturer         text,
  registration_no      text,
  unique (item_id, no),
  unique (item_id, id),
  foreign key (item_id, level) references drugref.item (id, level),
  check (level = 'generic' or trade_name is not null),
  check (level = 'product' or (num_nonnulls(trade_name, manufacturer, registration_no) = 0 and num_nulls(generic_name, strength_text, dosage_form, route) = 0 and has_ingredient and ingredients_complete)),
  check (not ingredients_complete or has_ingredient)
);
alter table drugref.item add foreign key (id, current_revision_id) references drugref.item_revision (item_id, id) deferrable initially deferred;

create table drugref.item_ingredient (
  item_revision_id bigint not null references drugref.item_revision,
  position         int not null check (position > 0),
  ingredient_id    bigint not null references drugref.ingredient,
  strength         numeric check (strength > 0), -- of the ingredient, never of its salt. Null: not known, and then no label is chosen
  strength_unit    text references drugref.strength_unit,
  per_amount       numeric check (per_amount > 0), -- 125 mg in 5 mL
  per_unit         text references drugref.strength_unit,
  primary key (item_revision_id, position),
  unique (item_revision_id, ingredient_id),
  check (num_nonnulls(strength, strength_unit) in (0, 2)),
  check (num_nonnulls(per_amount, per_unit) in (0, 2)),
  check (strength is not null or per_amount is null)
);
create index on drugref.item_ingredient (ingredient_id);

-- The formula of every revision, to look for its label. Null when anything is not known.
create view drugref.item_formula with (security_invoker = true) as
  select r.id as item_revision_id, r.item_id, drugref.main_formula(drugref.formula(r.dosage_form, r.route, r.ingredients_complete, r.is_kit,
    (select jsonb_agg(jsonb_build_array(g.code, i.strength, i.strength_unit, i.per_amount, i.per_unit)) from drugref.item_ingredient i join drugref.ingredient g on g.id = i.ingredient_id where i.item_revision_id = r.id))) as formula
  from drugref.item_revision r;

create table drugref.item_unit ( -- a blister, a box. Another number is another unit
  id               bigint generated always as identity primary key,
  item_id          bigint not null references drugref.item,
  name             text not null references drugref.unit_name,
  factor           int not null check (factor > 0),
  is_base          boolean not null default false,
  withdrawn_reason text check (withdrawn_reason ~ '\S'),
  unique (item_id, name, factor),
  unique (item_id, id),
  check (not is_base or factor = 1)
);
create unique index item_one_base on drugref.item_unit (item_id) where is_base;

-- GS1: 8, 12, 13 or 14 digits, and the last one follows from the others.
create function drugref.gtin_ok(code text) returns boolean language sql immutable strict
  return code ~ '^([0-9]{8}|[0-9]{12,14})$' and (
    select sum(substr(lpad(code, 14, '0'), i, 1)::int * case when i % 2 = 1 then 3 else 1 end) % 10 = 0 from generate_series(1, 14) i);

create table drugref.item_barcode (
  id               bigint generated always as identity primary key,
  barcode          text not null check (drugref.gtin_ok(barcode)),
  item_id          bigint not null references drugref.item,
  item_unit_id     bigint, -- null: which pack it is on is not known, and the shop says so when it scans the first one
  is_confirmed     boolean not null, -- false: nobody compared it with the box. The program says so
  source           text not null check (source ~ '\S'),
  withdrawn_reason text check (withdrawn_reason ~ '\S'),
  foreign key (item_id, item_unit_id) references drugref.item_unit (item_id, id)
);
-- Twelve digits, and the same with zeros in front, are one number. One that was put on the wrong item is withdrawn, and then the right item can have it.
create unique index item_one_barcode on drugref.item_barcode (lpad(barcode, 14, '0')) where withdrawn_reason is null;
create index on drugref.item_barcode (item_id);

create table drugref.item_change ( -- what a release did to an item. A shop that skips releases still sees all of them
  item_id    bigint not null references drugref.item,
  release_id bigint not null references drugref.release,
  change     text not null check (change in ('added', 'text', 'drug', 'unit', 'barcode', 'ended', 'back')),
  primary key (item_id, release_id, change)
);

grant select on drugref.ingredient_alias, drugref.dosage_form_alias, drugref.drug_registration, drugref.registration_ingredient, drugref.registration_atc, drugref.item,
  drugref.item_revision, drugref.item_ingredient, drugref.item_formula, drugref.item_unit, drugref.item_barcode, drugref.item_change to pharmaflow_app;
-- item_formula calls these with the rights of who reads it.
grant execute on function drugref.formula(text, text, boolean, boolean, jsonb), drugref.main_formula(text) to pharmaflow_app;

-- +goose Down
revoke execute on function drugref.formula(text, text, boolean, boolean, jsonb), drugref.main_formula(text) from pharmaflow_app;
drop trigger name_is_free on drugref.ingredient;
drop view drugref.item_formula;
drop table drugref.item_change, drugref.item_barcode, drugref.item_unit, drugref.item_ingredient, drugref.item_revision, drugref.item, drugref.registration_atc,
  drugref.registration_ingredient, drugref.drug_registration, drugref.dosage_form_alias, drugref.ingredient_alias cascade;
drop function drugref.gtin_ok(text), drugref.alias_is_free(), drugref.name_is_free();
