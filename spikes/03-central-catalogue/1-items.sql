-- Spike 03, part 1: the central products, and the products of the shop. A draft to try the structure, not a
-- migration: no row security, no grants, no audit triggers. Runs after db/migrations.
--
-- drugref.item is what the project knows, and every shop has the same. catalog.product is what the shop has: a
-- copy of a central item, or something that the shop typed in itself. How the centre gets its data comes later.

create table drugref.release ( -- one set of central data
  id         bigint generated always as identity primary key,
  version    int not null unique,
  applied_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- ingredients (ADR 0025)

create table drugref.ingredient (
  id             bigint generated always as identity primary key,
  code           text not null unique, -- ING-00042
  name_en        text not null,
  name_th        text,
  merged_into_id bigint references drugref.ingredient, -- always the main one, never a chain
  check (merged_into_id <> id)
);
create unique index on drugref.ingredient (lower(name_en));
create table drugref.ingredient_alias (
  id            bigint generated always as identity primary key,
  ingredient_id bigint not null references drugref.ingredient,
  name          text not null
);
create unique index on drugref.ingredient_alias (lower(name));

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
  check (replaced_by_id <> id)
);

create table drugref.item_revision (
  id                   bigint generated always as identity primary key,
  item_id              bigint not null references drugref.item,
  no                   int not null,
  release_id           bigint not null references drugref.release,
  source               text not null, -- where this comes from
  category_id          bigint references drugref.item_category,
  group_id             bigint references drugref.item_group,
  brand                text,
  model                text,    -- of a device
  trade_name           text not null,
  name_th              text,
  generic_name         text,
  strength_text        text,    -- as it is written on the box
  dosage_form          text,
  route                text check (route in ('oral', 'oromucosal', 'topical', 'eye', 'ear', 'nasal', 'inhaled', 'vaginal', 'rectal', 'injection', 'other')), -- how it is used. Null: not known
  size_text            text,    -- 5 x 5 cm, size M
  color_text           text,    -- a shade of a cosmetic
  content_amount       numeric check (content_amount > 0), -- 60 mL in one bottle. Null: a tablet, or not known
  content_unit         text,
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
  strength_unit    text,
  per_amount       numeric check (per_amount > 0), -- 125 mg in 5 mL
  per_unit         text,
  primary key (item_revision_id, position),
  check (num_nonnulls(strength, strength_unit) in (0, 2)),
  check (num_nonnulls(per_amount, per_unit) in (0, 2)),
  check (per_amount is null or strength is not null)
);
create index on drugref.item_ingredient (ingredient_id);

-- A formula is every ingredient with its strength, and the form, as text: "tablet|ING-00001:10mg+ING-00002:5mg".
-- A label hangs on it, so one label serves every brand, and the label of one drug never fits a mixture.
-- Takes [[code, strength, unit, per, per unit]]. Null when anything is not known. It is always worked out and
-- never stored, so it cannot differ from the ingredients.
create function drugref.formula(form text, complete boolean, kit boolean, parts jsonb) returns text language sql immutable
  return (select case when form <> '' and complete and not kit and count(*) > 0 and count(*) = count(txt) then lower(form) || '|' || string_agg(txt, '+' order by txt collate "C") end from (
    select (p ->> 0) || ':' || trim_scale((p ->> 1)::numeric) || (p ->> 2)
      || case when p ->> 3 is null and p ->> 4 is null then '' else '/' || trim_scale((p ->> 3)::numeric) || (p ->> 4) end as txt from jsonb_array_elements(parts) p) x);

create view drugref.item_formula as
  select r.item_id, r.id as item_revision_id, drugref.formula(r.dosage_form, r.ingredients_complete, r.is_kit,
    (select jsonb_agg(jsonb_build_array(coalesce(m.code, i.code), g.strength, g.strength_unit, g.per_amount, g.per_unit)) from drugref.item_ingredient g
      join drugref.ingredient i on i.id = g.ingredient_id left join drugref.ingredient m on m.id = i.merged_into_id where g.item_revision_id = r.id)) as formula
  from drugref.item_revision r;

-- A blister, a box. The number of base units never changes: another number is another unit.
create table drugref.item_unit (
  id      bigint generated always as identity primary key,
  item_id bigint not null references drugref.item,
  name    text not null references drugref.unit_name,
  factor  int not null check (factor > 0),
  is_base boolean not null default false, -- what stock is counted in. A box of one bottle has 1 too, and its own barcode
  unique (item_id, name, factor),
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
  unique (item_unit_id, barcode)
);
create unique index item_barcode_one_unit on drugref.item_barcode (drugref.barcode_key(barcode)) where withdrawn_reason is null;

-- What a release did to an item. A shop that skips releases still sees everything in between.
create table drugref.item_change (
  release_id bigint not null references drugref.release,
  item_id    bigint not null references drugref.item,
  change     text not null check (change in ('added', 'text', 'drug', 'ended', 'back')), -- drug: ingredient, strength, form, route or amount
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
  name            text not null,
  unique (organization_id, id)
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
  kind                 text not null check (kind in ('drug', 'herbal', 'medical_supply', 'supplement', 'food', 'cosmetic', 'household', 'other')),
  category_id          bigint,  -- the central one. A product that the shop added may have one too
  trade_name           text not null,
  name_th              text,
  generic_name         text,
  strength_text        text,
  dosage_form          text,
  route                text check (route in ('oral', 'oromucosal', 'topical', 'eye', 'ear', 'nasal', 'inhaled', 'vaginal', 'rectal', 'injection', 'other')),
  size_text            text,
  color_text           text,
  brand                text,
  model                text,
  content_amount       numeric check (content_amount > 0),
  content_unit         text,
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
  check (kind not in ('drug', 'herbal') or num_nonnulls(pack_use_text, pack_caution_text) = 0),
  check (not ingredients_complete or has_ingredient is not null)
);
create index on catalog.product (item_id);

create table catalog.product_ingredient (
  product_id     bigint not null references catalog.product,
  position       int not null,
  substance_name text not null,
  ingredient_id  bigint references drugref.ingredient, -- null: not in the register, so "ตรวจไม่ได้"
  strength       numeric check (strength > 0),
  strength_unit  text,
  per_amount     numeric check (per_amount > 0),
  per_unit       text,
  primary key (product_id, position),
  check (num_nonnulls(strength, strength_unit) in (0, 2)),
  check (num_nonnulls(per_amount, per_unit) in (0, 2)),
  check (per_amount is null or strength is not null)
);
create index on catalog.product_ingredient (ingredient_id);

-- drug_key is everything that makes it this drug, known or not. A label that a pharmacist picked by hand counts
-- only while this is the same.
create view catalog.product_formula as
  select p.id as product_id, p.organization_id, drugref.formula(p.dosage_form, p.ingredients_complete, p.is_kit, x.parts) as formula,
    md5(jsonb_build_array(p.dosage_form, p.route, p.strength_text, p.content_amount, p.content_unit, p.is_kit, p.ingredients_complete, x.parts, x.names)::text) as drug_key
  from catalog.product p cross join lateral (
    select jsonb_agg(jsonb_build_array(coalesce(m.code, i.code), g.strength, g.strength_unit, g.per_amount, g.per_unit) order by g.position) as parts, jsonb_agg(g.substance_name order by g.position) as names
    from catalog.product_ingredient g left join drugref.ingredient i on i.id = g.ingredient_id left join drugref.ingredient m on m.id = i.merged_into_id where g.product_id = p.id) x;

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

create view catalog.barcode_to_review as
  select b.id as product_barcode_id, b.barcode, i.withdrawn_reason from catalog.product_barcode b
  join drugref.item_barcode i on i.id = b.item_barcode_id where i.withdrawn_reason is not null;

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
