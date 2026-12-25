-- Spike 03, part 1: the central catalogue, and the products of the shop. A draft to try the structure, not a
-- migration: no row security, no grants and no audit triggers. Runs after db/migrations.
--
-- The items in drugref are what the project knows. Only migrations write them, so every shop has the same.
-- catalog is what the shop has. A product is a copy of a central item, or something the shop typed in itself.

-- One set of data that a migration brought. The data itself is kept in a private repository.
create table drugref.release (
  id         bigint generated always as identity primary key,
  version    int not null unique, -- 1, 2, 3 and none left out
  sha256     text not null,       -- of the rows in the migration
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

-- ---------------------------------------------------------------- items: drugs and supplies

-- What the item is. What it says is in item_revision, which never changes once written.
create table drugref.item (
  id                  bigint generated always as identity primary key,
  code                text not null unique, -- ITM-000001
  kind                text not null check (kind in ('drug', 'medical_supply', 'supplement', 'cosmetic', 'other')),
  status              text not null default 'active' check (status in ('active', 'discontinued')),
  replaced_by_id      bigint references drugref.item, -- what to use instead
  current_revision_id bigint,
  check (replaced_by_id <> id)
);

create table drugref.item_revision (
  id              bigint generated always as identity primary key,
  item_id         bigint not null references drugref.item,
  no              int not null,
  release_id      bigint not null references drugref.release,
  -- what differs from the revision before: drug = ingredient, strength, form or amount
  change          text not null check (change in ('new', 'text', 'drug')),
  trade_name      text not null,
  name_th         text,
  generic_name    text,
  strength_text   text,
  dosage_form     text,
  content_amount  numeric check (content_amount > 0), -- 60 mL in one bottle. Null: a tablet, or not known
  content_unit    text,
  formula         text,    -- see drugref.formula. Null: not every part is known
  manufacturer    text,
  registration_no text,
  is_kit          boolean not null default false, -- several drugs in one pack. It gets no formula, so no label
  has_ingredient  boolean, -- false: a supply. null: not known, so it cannot be checked
  unique (item_id, no),
  unique (item_id, id)
);
alter table drugref.item add foreign key (id, current_revision_id) references drugref.item_revision (item_id, id) deferrable initially deferred;

create table drugref.item_ingredient (
  item_revision_id bigint not null references drugref.item_revision,
  position         int not null,
  ingredient_id    bigint not null references drugref.ingredient,
  strength         numeric check (strength > 0), -- null: not known
  strength_unit    text,
  per_amount       numeric check (per_amount > 0), -- 125 mg in 5 ml
  per_unit         text,
  primary key (item_revision_id, position)
);
create index on drugref.item_ingredient (ingredient_id);

-- A formula is every ingredient with its strength, and the form, as text: "tablet|ING-00001:10mg+ING-00002:5mg".
-- A label hangs on it, so one label serves every brand, and the label of one drug never fits a mixture.
-- Takes [[code, strength, unit, per, per unit]]. Null when a part is not known.
create function drugref.formula(form text, parts jsonb) returns text language sql immutable
  return (select case when form <> '' and count(*) = count(txt) then lower(form) || '|' || string_agg(txt, '+' order by txt collate "C") end from (
    select (p ->> 0) || ':' || trim_scale((p ->> 1)::numeric) || (p ->> 2) || coalesce('/' || trim_scale((p ->> 3)::numeric) || (p ->> 4), '') as txt from jsonb_array_elements(parts) p) x);

-- A blister, a box. The number of base units never changes: another number is another unit.
create table drugref.item_unit (
  id      bigint generated always as identity primary key,
  item_id bigint not null references drugref.item,
  name    text not null,
  factor  int not null check (factor > 0),
  is_base boolean not null default false, -- what stock is counted in. A box of one bottle has 1 too, and its own barcode
  unique (item_id, name, factor),
  unique (id, item_id),
  check (not is_base or factor = 1)
);
create unique index on drugref.item_unit (item_id) where is_base;

-- GS1: 8, 12, 13 or 14 digits, and the last one follows from the others.
create function drugref.gtin_ok(code text) returns boolean language sql immutable strict
  return code ~ '^([0-9]{8}|[0-9]{12,14})$' and (
    select sum(substr(lpad(code, 14, '0'), i, 1)::int * case when i % 2 = 1 then 3 else 1 end) % 10 = 0 from generate_series(1, 14) i);

-- Barcodes that the project confirmed. What a shop finds or makes itself is in catalog.product_barcode.
create table drugref.item_barcode (
  id           bigint generated always as identity primary key,
  item_unit_id bigint not null references drugref.item_unit,
  barcode      text not null unique check (drugref.gtin_ok(barcode)),
  source       text not null, -- who saw it on the box, and when
  withdrawn_reason text -- it was wrong. Then it is not copied any more, and shops that have it are told
);
create index on drugref.item_barcode (item_unit_id);

-- What a release did, one row for each item that it touched.
create table drugref.item_change (
  release_id       bigint not null references drugref.release,
  item_id          bigint not null references drugref.item,
  change           text not null check (change in ('added', 'text', 'drug', 'ended', 'back')),
  from_revision_id bigint references drugref.item_revision,
  to_revision_id   bigint references drugref.item_revision,
  primary key (release_id, item_id, change)
);

-- ---------------------------------------------------------------- products: what the shop has

-- Everything is copied, so a product reads the same whether it came from the centre or not, and a new release
-- changes nothing in it.
create table catalog.product (
  id               bigint generated always as identity primary key,
  organization_id  bigint not null references org.organization,
  code             text not null,
  item_id          bigint, -- null: the shop added it itself
  item_revision_id bigint, -- the revision it was copied from or last compared with
  kind             text not null check (kind in ('drug', 'medical_supply', 'supplement', 'cosmetic', 'other')),
  trade_name       text not null,
  name_th          text,
  aliases          text[] not null default '{}',
  generic_name     text,
  strength_text    text,
  dosage_form      text,
  content_amount   numeric check (content_amount > 0),
  content_unit     text,
  formula          text,
  manufacturer     text,
  registration_no  text,
  is_kit           boolean not null default false,
  has_ingredient   boolean, -- null: not known, so it cannot be checked
  legal_class      text,    -- null: not known, and it cannot be sold (gate 2)
  legal_class_by   bigint,  -- the pharmacist who confirmed it
  legal_class_at   timestamptz,
  tax_type         text not null check (tax_type in ('vat', 'exempt')),
  sale_note        text,
  merged_into_id   bigint references catalog.product,
  version          int not null default 1,
  unique (organization_id, code),
  foreign key (item_id, item_revision_id) references drugref.item_revision (item_id, id),
  check (num_nonnulls(item_id, item_revision_id) in (0, 2)),
  check (num_nonnulls(legal_class, legal_class_by, legal_class_at) in (0, 3))
);
create index on catalog.product (item_id);
create index on catalog.product (formula);

create table catalog.product_ingredient (
  product_id     bigint not null references catalog.product,
  position       int not null,
  substance_name text not null,
  ingredient_id  bigint references drugref.ingredient, -- null: typed by the shop and not in the register, so "ตรวจไม่ได้"
  strength       numeric check (strength > 0),
  strength_unit  text,
  per_amount     numeric check (per_amount > 0),
  per_unit       text,
  primary key (product_id, position)
);
create index on catalog.product_ingredient (ingredient_id);

create table catalog.product_unit (
  id                  bigint generated always as identity primary key,
  product_id          bigint not null references catalog.product,
  item_unit_id        bigint references drugref.item_unit, -- null: added by the shop
  name                text not null,
  factor              int not null check (factor > 0), -- may not change once the unit is used
  is_base             boolean not null default false,
  is_default_purchase boolean not null default false,
  is_default_sale     boolean not null default false,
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
create unique index product_barcode_one_unit on catalog.product_barcode (organization_id, barcode) where confirmed_at is not null;

-- What the shop is told about its own products after a new release. Nothing has changed the product. The shop
-- takes the new values or keeps its own, and either way item_revision_id moves to the one it looked at.
create view catalog.product_to_review as
  select p.id as product_id, p.item_id, p.item_revision_id, i.current_revision_id, i.status, i.replaced_by_id,
    exists (select from drugref.item_revision r where r.item_id = i.id and r.change = 'drug'
      and r.no > (select no from drugref.item_revision where id = p.item_revision_id)) as drug_changed
  from catalog.product p join drugref.item i on i.id = p.item_id
  where p.merged_into_id is null and (p.item_revision_id <> i.current_revision_id or i.status <> 'active');

-- Barcodes that the shop copied and the project found to be wrong.
create view catalog.barcode_to_review as
  select b.id as product_barcode_id, b.barcode, i.withdrawn_reason from catalog.product_barcode b
  join drugref.item_barcode i on i.id = b.item_barcode_id where i.withdrawn_reason is not null;

create table catalog.shop_product (
  shop_id       bigint not null references org.shop,
  product_id    bigint not null references catalog.product,
  reorder_point int,
  max_qty       int,
  suspended     boolean not null default false,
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
  starts_at       timestamptz not null default now(),
  created_by      bigint not null,
  primary key (shop_id, id),
  unique (shop_id, product_unit_id, price_type, min_qty, starts_at)
);

-- ---------------------------------------------------------------- lots and stock, in base units

create table stock.lot (
  shop_id     bigint not null references org.shop,
  id          bigint generated always as identity,
  product_id  bigint not null references catalog.product,
  lot_no      text,    -- null: not known
  mfg_date    date,
  exp_date    date,    -- null: not known
  unit_cost   numeric, -- satang for one base unit, not rounded. Null: not known, never 0
  supplier_id bigint,
  received_at timestamptz not null default now(),
  primary key (shop_id, id)
);
create index on stock.lot (shop_id, product_id, exp_date);

create table stock.stock_balance (
  shop_id bigint not null,
  lot_id  bigint not null,
  status  text not null check (status in ('sellable', 'quarantine', 'to_destroy')),
  qty     bigint not null check (qty >= 0),
  primary key (shop_id, lot_id, status),
  foreign key (shop_id, lot_id) references stock.lot (shop_id, id)
);

create table stock.stock_movement ( -- rows are only added
  shop_id    bigint not null,
  id         bigint generated always as identity,
  lot_id     bigint not null,
  status     text not null check (status in ('sellable', 'quarantine', 'to_destroy')),
  qty_delta  bigint not null check (qty_delta <> 0),
  type       text not null,
  ref        text not null,
  reason     text,
  created_at timestamptz not null default now(),
  created_by bigint not null,
  primary key (shop_id, id),
  foreign key (shop_id, lot_id) references stock.lot (shop_id, id)
);
