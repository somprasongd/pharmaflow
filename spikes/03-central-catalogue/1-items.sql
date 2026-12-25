-- Spike 03, part 1: the central products, and the products of the shop. A draft to try the structure, not a
-- migration: no row security, no grants, no audit triggers. Runs after db/migrations.
--
-- drugref.item is what the project knows, and every shop has the same. catalog.product is what the shop has: a
-- copy of a central item, or something that the shop typed in itself. How the centre gets its data comes later.
--
-- The views in catalog and label that read drugref are here to try the structure. In the program a module does not read
-- the tables of another (docs/design/10): catalog gives the ingredients, form and route, and drugref answers.

create table drugref.release ( -- one set of central data
  id         bigint generated always as identity primary key,
  version    int not null unique,
  applied_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- ingredients (ADR 0025)

create table drugref.ingredient (
  id             bigint generated always as identity primary key,
  code           text not null unique, -- ING-00042. Of a shop: SHOP-..., so that a release never meets the same code
  organization_id bigint references org.organization, -- a shop added it, for itself. Null: the project
  name_en        text not null,
  name_th        text,
  merged_into_id bigint references drugref.ingredient, -- always the main one, never a chain
  check (merged_into_id <> id),
  check ((organization_id is not null) = (code like 'SHOP-%'))
);
create unique index on drugref.ingredient (organization_id, lower(name_en)) nulls not distinct;
create table drugref.ingredient_alias (
  id            bigint generated always as identity primary key,
  ingredient_id bigint not null references drugref.ingredient,
  organization_id bigint references org.organization, -- null: the project
  name          text not null
);
create unique index on drugref.ingredient_alias (organization_id, lower(name)) nulls not distinct;
-- One name is never two ingredients, also not when it is the name of one and an alias of the other.
-- +goose StatementBegin
create function drugref.one_name() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'ingredient' then
    if exists (select from drugref.ingredient_alias a where lower(a.name) = lower(new.name_en) and a.ingredient_id <> new.id and (a.organization_id is null or a.organization_id is not distinct from new.organization_id)) then
      raise exception 'the name is an alias of another ingredient';
    end if;
  elsif exists (select from drugref.ingredient i where lower(i.name_en) = lower(new.name) and i.id <> new.ingredient_id and (i.organization_id is null or i.organization_id is not distinct from new.organization_id)) then
    raise exception 'the alias is the name of another ingredient';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger one_name before insert or update on drugref.ingredient for each row execute function drugref.one_name();
create trigger one_name before insert or update on drugref.ingredient_alias for each row execute function drugref.one_name();
-- An ingredient that was merged counts as its main one, everywhere.
create view drugref.ingredient_main as
  select i.id, m.id as main_id, m.code from drugref.ingredient i join drugref.ingredient m on m.id = coalesce(i.merged_into_id, i.id);

-- Lists, so that "mg" and "MG" cannot be two units and a label is not missed because of the spelling.
create table drugref.dosage_form (code text primary key check (code = lower(code)), name_th text not null);
create table drugref.strength_unit (code text primary key);

-- ---------------------------------------------------------------- central items

create table drugref.item_category (
  id        bigint generated always as identity primary key,
  kind      text not null check (kind in ('drug', 'herbal', 'medical_supply', 'supplement', 'food', 'cosmetic', 'household', 'other')),
  code      text not null unique,
  name_th   text not null,
  parent_id bigint,
  unique (kind, id),
  foreign key (kind, parent_id) references drugref.item_category (kind, id),
  check (parent_id <> id)
);

-- The names of units, so that one is not written in three ways. A shop may still type its own.
create table drugref.unit_name (name text primary key, sort int not null default 0);

-- One thing in many sizes or colours: a knee support in S, M and L. Each is an item with its own barcode and stock.
create table drugref.item_group (
  id   bigint generated always as identity primary key,
  code text not null unique,
  name text not null
);

-- What the item is. What it says is in item_revision, which never changes once written.
create table drugref.item (
  id                  bigint generated always as identity primary key,
  code                text not null unique, -- ITM-000001
  kind                text not null check (kind in ('drug', 'herbal', 'medical_supply', 'supplement', 'food', 'cosmetic', 'household', 'other')),
  status              text not null default 'active' check (status in ('active', 'discontinued')),
  replaced_by_id      bigint references drugref.item,
  current_revision_id bigint,
  unique (id, kind),
  check (replaced_by_id <> id)
);

create table drugref.item_revision (
  id                   bigint generated always as identity primary key,
  item_id              bigint not null,
  kind                 text not null, -- of the item. It never changes: a wrong one is a new item
  no                   int not null,
  release_id           bigint not null references drugref.release,
  source               text not null, -- where this comes from
  category_id          bigint,
  group_id             bigint references drugref.item_group,
  brand                text,
  model                text,    -- of a device
  trade_name           text not null,
  name_th              text,
  generic_name         text,
  strength_text        text,    -- as it is written on the box
  dosage_form          text references drugref.dosage_form,
  route                text check (route in ('oral', 'oromucosal', 'topical', 'eye', 'ear', 'nasal', 'inhaled', 'vaginal', 'rectal', 'injection', 'other')), -- how it is used. Null: not known
  size_text            text,    -- 5 x 5 cm, size M
  color_text           text,    -- a shade of a cosmetic
  content_amount       numeric check (content_amount > 0), -- 60 mL in one bottle. Null: a tablet, or not known
  content_unit         text,
  tablets_per_base     int check (tablets_per_base > 0),     -- for the limits of the law. Null: not known, or not a tablet
  bottles_per_base     int check (bottles_per_base > 0),     -- the same for a liquid. Its mL are in content_amount
  manufacturer         text,
  importer             text,
  country              text,
  registration_kind    text check (registration_kind in ('drug', 'herbal', 'device', 'food', 'cosmetic', 'hazardous')),
  registration_no      text,
  pack_use_text        text,    -- what the maker wrote on the pack, to read on the screen. Never for a drug: that is a label
  pack_caution_text    text,
  storage              text check (storage in ('room', 'cool', 'refrigerated', 'frozen')), -- null: not known
  has_expiry           boolean, -- false: a walking stick, a souvenir. Null: not known
  has_serial           boolean not null default false, -- each piece has its own number: a blood pressure monitor
  warranty_months      int check (warranty_months > 0),
  is_kit               boolean not null default false, -- several drugs in one pack. It gets no formula, so no label
  has_ingredient       boolean, -- false: a supply. Null: not known, so it cannot be checked
  ingredients_complete boolean not null default false, -- somebody confirmed that item_ingredient leaves none out
  unique (item_id, no),
  unique (item_id, id),
  foreign key (item_id, kind) references drugref.item (id, kind),
  foreign key (kind, category_id) references drugref.item_category (kind, id),
  check (kind not in ('drug', 'herbal') or num_nonnulls(pack_use_text, pack_caution_text) = 0),
  check (registration_kind is null or (registration_kind = 'drug') = (kind = 'drug')),
  check (num_nonnulls(content_amount, content_unit) in (0, 2)),
  check (num_nonnulls(registration_kind, registration_no) in (0, 2)),
  check (not ingredients_complete or has_ingredient is not null)
);
alter table drugref.item add foreign key (id, current_revision_id) references drugref.item_revision (item_id, id) deferrable initially deferred;

create table drugref.item_ingredient (
  item_revision_id bigint not null references drugref.item_revision,
  position         int not null,
  ingredient_id    bigint not null references drugref.ingredient,
  strength         numeric check (strength > 0), -- null: not known
  strength_unit    text references drugref.strength_unit,
  per_amount       numeric check (per_amount > 0), -- 125 mg in 5 mL
  per_unit         text references drugref.strength_unit,
  primary key (item_revision_id, position),
  check (num_nonnulls(strength, strength_unit) in (0, 2)),
  check (num_nonnulls(per_amount, per_unit) in (0, 2)),
  check (per_amount is null or strength is not null)
);
create index on drugref.item_ingredient (ingredient_id);

-- A formula is every ingredient with its strength, the form and the route, as text:
-- "tablet|oral|ING-00001:10mg+ING-00002:5mg". A label hangs on it, so one label serves every brand, the label of
-- one drug never fits a mixture, and "take by mouth" never fits a vaginal tablet. 0.5 g is 500 mg.
-- Takes [[code, strength, unit, per, per unit]]. Null when anything is not known. It is always worked out and
-- never stored, so it cannot differ from the ingredients.
create function drugref.formula(form text, route text, complete boolean, kit boolean, parts jsonb) returns text language sql immutable
  return (select case when form <> '' and route <> 'other' and complete and not kit and count(*) > 0 and count(*) = count(txt) then lower(form) || '|' || route || '|' || string_agg(txt, '+' order by txt collate "C") end from (
    select (p ->> 0) || ':' || trim_scale((p ->> 1)::numeric * case p ->> 2 when 'g' then 1000 when 'mcg' then 0.001 else 1 end) || case when p ->> 2 in ('g', 'mcg') then 'mg' else p ->> 2 end
      || case when p ->> 3 is null and p ->> 4 is null then '' else '/' || trim_scale((p ->> 3)::numeric) || (p ->> 4) end as txt from jsonb_array_elements(parts) p) x);

create view drugref.item_formula as
  select r.item_id, r.id as item_revision_id, drugref.formula(r.dosage_form, r.route, r.ingredients_complete, r.is_kit,
    (select jsonb_agg(jsonb_build_array(m.code, g.strength, g.strength_unit, g.per_amount, g.per_unit)) from drugref.item_ingredient g
      join drugref.ingredient_main m on m.id = g.ingredient_id where g.item_revision_id = r.id)) as formula
  from drugref.item_revision r;

-- A blister, a box. The number of base units never changes: another number is another unit.
create table drugref.item_unit (
  id      bigint generated always as identity primary key,
  item_id bigint not null references drugref.item,
  name    text not null references drugref.unit_name,
  factor  int not null check (factor > 0),
  is_base boolean not null default false, -- what stock is counted in. A box of one bottle has 1 too, and its own barcode
  withdrawn_reason     text,   -- the factor was wrong. Not copied any more, and shops that have it are told
  withdrawn_release_id bigint references drugref.release,
  unique (item_id, name, factor),
  check (num_nonnulls(withdrawn_reason, withdrawn_release_id) in (0, 2)),
  check (not is_base or factor = 1)
);
create unique index on drugref.item_unit (item_id) where is_base;

-- GS1: 8, 12, 13 or 14 digits, and the last one follows from the others.
create function drugref.gtin_ok(code text) returns boolean language sql immutable strict
  return code ~ '^([0-9]{8}|[0-9]{12,14})$' and (
    select sum(substr(lpad(code, 14, '0'), i, 1)::int * case when i % 2 = 1 then 3 else 1 end) % 10 = 0 from generate_series(1, 14) i);

-- 12, 13 and 14 digits can be the same number with zeros in front, and a scanner gives any of them.
create function drugref.barcode_key(code text) returns text language sql immutable strict
  return case when drugref.gtin_ok(code) then lpad(code, 14, '0') else code end;

-- Barcodes that the project confirmed. One that was on the wrong item is withdrawn there and added to the right one.
create table drugref.item_barcode (
  id               bigint generated always as identity primary key,
  item_unit_id     bigint not null references drugref.item_unit,
  barcode          text not null check (drugref.gtin_ok(barcode)),
  source           text not null, -- who saw it on the box, and when
  withdrawn_reason text,          -- not copied any more, and shops that have it are told
  withdrawn_release_id bigint references drugref.release,
  unique (item_unit_id, barcode),
  check (num_nonnulls(withdrawn_reason, withdrawn_release_id) in (0, 2))
);
create unique index item_barcode_one_unit on drugref.item_barcode (drugref.barcode_key(barcode)) where withdrawn_reason is null;

-- What a release did to an item. A shop that skips releases still sees everything in between.
create table drugref.item_change (
  release_id bigint not null references drugref.release,
  item_id    bigint not null references drugref.item,
  change     text not null check (change in ('added', 'text', 'drug', 'unit', 'barcode', 'ended', 'back')), -- unit, barcode: withdrawn. drug: ingredient, strength, form, route or amount
  primary key (item_id, release_id, change)
);

-- ---------------------------------------------------------------- products: what the shop has

create table catalog.shop_category (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references org.organization,
  name            text not null,
  parent_id       bigint,
  unique (organization_id, id),
  foreign key (organization_id, parent_id) references catalog.shop_category (organization_id, id),
  check (parent_id <> id)
);

create table catalog.product_group (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references org.organization,
  item_group_id   bigint references drugref.item_group, -- copied. Null: made by the shop
  name            text not null,
  unique (organization_id, id),
  unique (organization_id, item_group_id)
);

-- Everything is copied, so a product reads the same whether it came from the centre or not, and new central data
-- changes nothing in it.
create table catalog.product (
  id                   bigint generated always as identity primary key,
  organization_id      bigint not null references org.organization,
  code                 text not null,
  -- where it was copied from. All null: the shop added it itself
  item_id              bigint,
  item_revision_id     bigint,
  seen_release_id      bigint references drugref.release, -- the shop has looked at the changes up to this one
  -- copied, and the shop may change it
  kind                 text check (kind in ('drug', 'herbal', 'medical_supply', 'supplement', 'food', 'cosmetic', 'household', 'other')), -- null: nobody said yet, so it cannot be sold (gate 2)
  kind_by              bigint,      -- the staff who said so. Null: the centre
  kind_at              timestamptz,
  kind_checked_by      bigint,      -- the pharmacist who agreed that it is not a drug
  kind_checked_at      timestamptz,
  category_id          bigint,  -- the central one. A product that the shop added may have one too
  trade_name           text not null,
  name_th              text,
  generic_name         text,
  strength_text        text,
  dosage_form          text references drugref.dosage_form,
  route                text check (route in ('oral', 'oromucosal', 'topical', 'eye', 'ear', 'nasal', 'inhaled', 'vaginal', 'rectal', 'injection', 'other')),
  size_text            text,
  color_text           text,
  brand                text,
  model                text,
  content_amount       numeric check (content_amount > 0),
  content_unit         text,
  tablets_per_base     int check (tablets_per_base > 0),     -- for the limits of the law. Null: not known, or not a tablet
  bottles_per_base     int check (bottles_per_base > 0),     -- the same for a liquid. Its mL are in content_amount
  manufacturer         text,
  importer             text,
  country              text,
  registration_kind    text check (registration_kind in ('drug', 'herbal', 'device', 'food', 'cosmetic', 'hazardous')),
  registration_no      text,
  pack_use_text        text,
  pack_caution_text    text,
  storage              text check (storage in ('room', 'cool', 'refrigerated', 'frozen')),
  has_expiry           boolean, -- false: receiving does not ask for a date
  has_serial           boolean not null default false,
  warranty_months      int check (warranty_months > 0),
  is_kit               boolean not null default false,
  has_ingredient       boolean, -- null: not known, so "ตรวจไม่ได้"
  ingredients_complete boolean not null default false,
  ingredients_key      text,    -- of catalog.product_formula when somebody confirmed that. Another list must be confirmed again
  ingredients_by       bigint,  -- the pharmacist. Null: the centre
  ingredients_at       timestamptz,
  -- only the shop knows
  print_name           text,    -- on the receipt and the label. Null: trade_name
  aliases              text[] not null default '{}',
  shop_category_id     bigint,  -- the shop's own way to sort, if it wants one
  group_id             bigint,
  legal_class          text,    -- of a drug. Null: not known, and a drug cannot be sold (gate 2)
  legal_class_by       bigint,  -- the pharmacist who confirmed it
  legal_class_at       timestamptz,
  tramadol_type        text check (tramadol_type in ('single_tablet', 'mixture_tablet', 'other')), -- null: is not one
  tax_type             text not null check (tax_type in ('vat', 'exempt')),
  infant_formula       boolean not null default false, -- no promotion
  no_label             boolean not null default false,
  sale_note            text,
  default_sale_qty     int not null default 1 check (default_sale_qty > 0),
  merged_into_id       bigint references catalog.product,
  version              int not null default 1,
  unique (organization_id, code),
  unique (organization_id, id),
  foreign key (item_id, item_revision_id) references drugref.item_revision (item_id, id),
  foreign key (kind, category_id) references drugref.item_category (kind, id),
  foreign key (organization_id, shop_category_id) references catalog.shop_category (organization_id, id),
  foreign key (organization_id, group_id) references catalog.product_group (organization_id, id),
  check (num_nonnulls(item_id, item_revision_id, seen_release_id) in (0, 3)),
  check (num_nonnulls(content_amount, content_unit) in (0, 2)),
  check (num_nonnulls(registration_kind, registration_no) in (0, 2)),
  check (num_nonnulls(legal_class, legal_class_by, legal_class_at) in (0, 3)),
  check (num_nonnulls(pack_use_text, pack_caution_text) = 0 or (kind is not null and kind not in ('drug', 'herbal'))),
  check (category_id is null or kind is not null),
  check (registration_kind is null or kind is null or (registration_kind = 'drug') = (kind = 'drug')),
  check (kind is null or item_id is not null or kind_by is not null),
  check (num_nonnulls(kind_by, kind_at) in (0, 2)),
  check (num_nonnulls(kind_checked_by, kind_checked_at) in (0, 2)),
  check (ingredients_complete = (ingredients_key is not null)),
  check (not ingredients_complete or has_ingredient)
);
create index on catalog.product (item_id);
-- Another kind is another decision: somebody signs for it, and the pharmacist looks again.
-- +goose StatementBegin
create function catalog.kind_changed() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.kind is distinct from old.kind then
    if new.kind is not null and (new.kind_at is null or new.kind_at is not distinct from old.kind_at) then
      raise exception 'say who changed the kind of the product';
    end if;
    new.kind_checked_by := null;
    new.kind_checked_at := null;
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger kind_changed before update on catalog.product for each row execute function catalog.kind_changed();
create view catalog.kind_to_review as
  select id as product_id, organization_id, kind, kind_by, kind_at from catalog.product
  where merged_into_id is null and (kind is null or (kind not in ('drug', 'herbal') and kind_by is not null and kind_checked_at is null));

create table catalog.product_ingredient (
  product_id     bigint not null references catalog.product,
  position       int not null,
  substance_name text not null,
  ingredient_id  bigint references drugref.ingredient, -- null: not in the register, so "ตรวจไม่ได้"
  strength       numeric check (strength > 0),
  strength_unit  text references drugref.strength_unit,
  per_amount     numeric check (per_amount > 0),
  per_unit       text references drugref.strength_unit,
  primary key (product_id, position),
  check (num_nonnulls(strength, strength_unit) in (0, 2)),
  check (num_nonnulls(per_amount, per_unit) in (0, 2)),
  check (per_amount is null or strength is not null)
);
create index on catalog.product_ingredient (ingredient_id);

-- What can be known about the drug in a product.
--   formula          null when anything is missing, and no_formula says what
--   check_state      nothing: it has no ingredient. complete: every ingredient can be checked. partly: warn about what is
--                    known and say that it is not all. cannot: "ตรวจไม่ได้"
--   ingredients_key  the list as it is. The one that was confirmed is in product
--   drug_key         everything that makes it this drug. A label that a pharmacist picked by hand counts only while this is the same
create view catalog.product_formula as
  select p.id as product_id, p.organization_id, x.key as ingredients_key, drugref.formula(p.dosage_form, p.route, y.confirmed, p.is_kit, x.parts) as formula,
    case when p.has_ingredient = false then null when p.is_kit then 'kit' when not y.confirmed then 'ingredients_not_confirmed' when x.known < x.n then 'ingredient_not_in_register'
      when x.strengths < x.n then 'strength_not_known' when p.dosage_form is null then 'form_not_known' when p.route is null or p.route = 'other' then 'route_not_known' end as no_formula,
    case when p.has_ingredient = false and x.n = 0 then 'nothing' when y.confirmed and x.known = x.n then 'complete' when x.known > 0 then 'partly' else 'cannot' end as check_state,
    md5(jsonb_build_array(p.dosage_form, p.route, p.strength_text, p.content_amount, p.content_unit, p.is_kit, y.confirmed, x.key)::text) as drug_key
  from catalog.product p cross join lateral (
    select count(*) as n, count(m.id) as known, count(g.strength) as strengths, jsonb_agg(jsonb_build_array(m.code, g.strength, g.strength_unit, g.per_amount, g.per_unit)) as parts,
      md5(jsonb_agg(jsonb_build_array(g.substance_name, g.ingredient_id, trim_scale(g.strength), g.strength_unit, trim_scale(g.per_amount), g.per_unit) order by g.position)::text) as key
    from catalog.product_ingredient g left join drugref.ingredient_main m on m.id = g.ingredient_id where g.product_id = p.id) x
  cross join lateral (select coalesce(p.ingredients_complete and p.ingredients_key = x.key, false) as confirmed) y;

-- A name that the shop typed because the register did not have it, and now it does.
create view catalog.ingredient_to_match as
  select g.product_id, g.position, g.substance_name, i.ingredient_id from catalog.product_ingredient g join (
    select id as ingredient_id, name_en as name from drugref.ingredient where organization_id is null union select ingredient_id, name from drugref.ingredient_alias where organization_id is null) i
  on lower(i.name) = lower(g.substance_name) where g.ingredient_id is null;

create table catalog.product_unit (
  id                  bigint generated always as identity primary key,
  product_id          bigint not null references catalog.product,
  item_unit_id        bigint references drugref.item_unit, -- null: added by the shop
  name                text not null,
  factor              int not null check (factor > 0), -- may not change once the unit is used
  is_base             boolean not null default false,
  is_default_purchase boolean not null default false,
  is_default_sale     boolean not null default false,
  fda_package_code    text, -- for Track and Trace
  unique (product_id, name, factor),
  check (not is_base or factor = 1)
);
create unique index on catalog.product_unit (product_id) where is_base;
create unique index on catalog.product_unit (product_id) where is_default_purchase;
create unique index on catalog.product_unit (product_id) where is_default_sale;

create table catalog.product_barcode (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references org.organization,
  product_unit_id bigint not null references catalog.product_unit,
  item_barcode_id bigint references drugref.item_barcode, -- null: the shop scanned or made it
  barcode         text not null check (barcode ~ '^[!-~]{1,48}$'),
  in_shop         boolean not null default false, -- made by the shop, for goods without one
  confirmed_by    bigint, -- null: copied. Somebody must scan the box first (PRD-05)
  confirmed_at    timestamptz,
  unique (product_unit_id, barcode),
  check (item_barcode_id is not null or confirmed_at is not null), -- the shop had the box in hand
  check (num_nonnulls(confirmed_by, confirmed_at) in (0, 2))
);
create unique index product_barcode_one_unit on catalog.product_barcode (organization_id, drugref.barcode_key(barcode)) where confirmed_at is not null;

create table catalog.product_image (
  product_id bigint not null references catalog.product,
  position   int not null,
  file_id    bigint not null, -- platform.file
  primary key (product_id, position)
);

-- What the shop is told about its own products. It takes the new values or keeps its own, and either way
-- seen_release_id moves up, so the task goes away.
create view catalog.product_to_review as
  select p.id as product_id, p.item_id, i.status, i.replaced_by_id, bool_or(c.change = 'drug') as drug_changed, array_agg(distinct c.change order by c.change) as changes
  from catalog.product p join drugref.item i on i.id = p.item_id join drugref.item_change c on c.item_id = p.item_id and c.release_id > p.seen_release_id
  where p.merged_into_id is null group by p.id, i.id;

-- Withdrawn by the centre since the shop looked last.
create view catalog.barcode_to_review as
  select p.id as product_id, b.id as product_barcode_id, b.barcode, i.withdrawn_reason from catalog.product p join catalog.product_unit u on u.product_id = p.id
  join catalog.product_barcode b on b.product_unit_id = u.id join drugref.item_barcode i on i.id = b.item_barcode_id where i.withdrawn_release_id > p.seen_release_id and p.merged_into_id is null;
create view catalog.unit_to_review as
  select p.id as product_id, u.id as product_unit_id, u.name, u.factor, i.withdrawn_reason from catalog.product p join catalog.product_unit u on u.product_id = p.id
  join drugref.item_unit i on i.id = u.item_unit_id where i.withdrawn_release_id > p.seen_release_id and p.merged_into_id is null;

-- ---------------------------------------------------------------- for each branch: selling, price, stock

create table catalog.shop_product ( -- no row: this branch does not sell it
  shop_id             bigint not null references org.shop,
  product_id          bigint not null references catalog.product,
  reorder_point       int check (reorder_point >= 0), -- in base units. Null: not set
  max_qty             int check (max_qty >= reorder_point),
  fixture_id          bigint, -- where it is kept: cabinet, shelf, order on the shelf
  shelf_no            int,
  shelf_order         int,
  default_supplier_id bigint,
  suspended           boolean not null default false,
  primary key (shop_id, product_id)
);

-- A price is never changed: a new row starts later. The price now is the last one that has started.
create table catalog.product_price (
  id              bigint generated always as identity,
  shop_id         bigint not null references org.shop,
  product_unit_id bigint not null references catalog.product_unit,
  price_type      text not null check (price_type in ('retail', 'member', 'wholesale_1', 'wholesale_2', 'wholesale_3', 'wholesale_4', 'wholesale_5')),
  min_qty         int not null default 1 check (min_qty > 0), -- from this many units on
  price_satang    bigint check (price_satang >= 0),           -- null: this price ends
  is_total        boolean not null default false,             -- true: for min_qty units together, 3 for 100 baht
  starts_at       timestamptz not null default now(),
  created_by      bigint not null,
  primary key (shop_id, id),
  unique (shop_id, product_unit_id, price_type, min_qty, starts_at)
);

create table stock.lot (
  shop_id     bigint not null references org.shop,
  id          bigint generated always as identity,
  product_id  bigint not null references catalog.product,
  lot_no      text,    -- null: not known
  mfg_date    date,
  exp_date    date,    -- null: not known
  unit_cost   numeric check (unit_cost >= 0), -- satang for one base unit, not rounded. Null: not known, never 0
  supplier_id bigint,
  receipt_line_id bigint,  -- of purchase. One row for each line received: forms 10 and 11 need it. Null: opening stock
  consigned   boolean not null default false, -- it belongs to the supplier until it is sold. Not in the value of the stock
  received_at timestamptz not null default now(),
  primary key (shop_id, id),
  check (not consigned or supplier_id is not null)
);
create index on stock.lot (shop_id, product_id, exp_date);

create table stock.stock_balance (
  shop_id bigint not null,
  lot_id  bigint not null,
  status  text not null check (status in ('sellable', 'quarantine', 'to_destroy')),
  qty     bigint not null check (qty >= 0), -- base units
  primary key (shop_id, lot_id, status),
  foreign key (shop_id, lot_id) references stock.lot (shop_id, id)
);

create table stock.serial ( -- one piece with its own number
  shop_id   bigint not null,
  id        bigint generated always as identity,
  lot_id    bigint not null,
  serial_no text not null,
  status    text not null check (status in ('in_stock', 'sold', 'returned', 'destroyed')),
  primary key (shop_id, id),
  unique (shop_id, lot_id, serial_no),
  foreign key (shop_id, lot_id) references stock.lot (shop_id, id)
);

-- What the shop owes for one base unit of consigned goods that is sold. A new agreement is a new row.
create table purchase.consignment_term (
  shop_id     bigint not null references org.shop,
  id          bigint generated always as identity,
  supplier_id bigint not null,
  product_id  bigint not null references catalog.product,
  pay_satang  bigint check (pay_satang >= 0), -- a fixed amount for one base unit
  shop_share  numeric check (shop_share between 0 and 100), -- or: the shop keeps this many percent of the price
  starts_on   date not null,
  primary key (shop_id, id),
  unique (shop_id, supplier_id, product_id, starts_on),
  check (num_nonnulls(pay_satang, shop_share) = 1)
);

create table stock.stock_movement ( -- rows are only added
  shop_id    bigint not null,
  id         bigint generated always as identity,
  lot_id     bigint not null,
  status     text not null check (status in ('sellable', 'quarantine', 'to_destroy')),
  qty_delta  bigint not null check (qty_delta <> 0),
  type       text not null check (type in ('receive', 'sale', 'return', 'void', 'adjust', 'count', 'quarantine_in', 'quarantine_out', 'destroy', 'supplier_return', 'transfer_in', 'transfer_out')),
  ref        text not null,
  reason     text,
  created_at timestamptz not null default now(),
  created_by bigint not null,
  primary key (shop_id, id),
  foreign key (shop_id, lot_id) references stock.lot (shop_id, id)
);
