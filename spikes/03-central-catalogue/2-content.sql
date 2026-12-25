-- Spike 03, part 2: labels, translations, warnings and interactions, and what the pharmacist accepted.

-- Everything that a pharmacist decides on is one content: one phrase, one label, one warning, one interaction.
create table drugref.content (
  id                  bigint generated always as identity primary key,
  code                text not null unique, -- PHR-00001, LBL-00001, WRN-00001, INT-00001
  kind                text not null check (kind in ('phrase', 'label', 'warning', 'interaction', 'group', 'property', 'legal_class')),
  origin              text not null check (origin in ('project', 'shop')),
  legal_entity_id     bigint references org.legal_entity, -- who wrote it. Null: the project
  withdrawn_at        timestamptz, -- it never comes back: that would be a new code
  withdrawn_reason    text,
  current_revision_id bigint, -- the newest of whoever wrote the content, not what a shop uses
  check ((origin = 'shop') = (legal_entity_id is not null)),
  check (num_nonnulls(withdrawn_at, withdrawn_reason) in (0, 2)),
  unique (id, kind)
);

-- A revision never changes. The tables below hold what it says, one table for each kind. A change that a
-- shop makes to the content of the project is a revision too, which only that legal entity sees.
create table drugref.content_revision (
  id               bigint generated always as identity primary key,
  content_id       bigint not null,
  kind             text not null,
  release_id       bigint references drugref.release,     -- from the project
  legal_entity_id  bigint references org.legal_entity,    -- or from a shop
  base_revision_id bigint,                                -- the revision that the shop changed
  source           text not null,
  created_at       timestamptz not null default now(),
  created_by       bigint,
  foreign key (content_id, kind) references drugref.content (id, kind),
  foreign key (content_id, base_revision_id) references drugref.content_revision (content_id, id),
  check (num_nonnulls(release_id, legal_entity_id) = 1),
  check (legal_entity_id is null or created_by is not null),
  unique (content_id, id),
  unique (id, kind)
);
alter table drugref.content add foreign key (id, current_revision_id) references drugref.content_revision (content_id, id) deferrable initially deferred;

-- What a release did to a content, and why when it is urgent. A shop that skips releases still sees all of them.
create table drugref.content_change (
  content_id    bigint not null references drugref.content,
  release_id    bigint not null references drugref.release,
  change        text not null check (change in ('new', 'text', 'translation', 'source', 'withdrawn')),
  urgent_reason text, -- null: not urgent
  primary key (content_id, release_id)
);

-- ---------------------------------------------------------------- phrases and their translations

-- The marks for numbers in a text, such as {n}, in a fixed order.
create function drugref.marks(txt text) returns text[] language sql immutable strict
  return coalesce((select array_agg(m[1] order by m[1]) from regexp_matches(txt, '\{([a-z_]+)\}', 'g') m), '{}');
-- The marks, and the numbers written in the text itself, whatever digits the language uses.
create function drugref.numbers(txt text) returns text[] language sql immutable strict
  return coalesce((select array_agg(m[1] order by m[1] collate "C") from regexp_matches(translate(txt, '๐๑๒๓๔๕๖๗๘๙٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹၀၁၂၃၄၅၆၇၈၉０１２３４５６７８９', repeat('0123456789', 5)), '(\{[a-z_]+\}|[0-9]+(?:[.,][0-9]+)*)', 'g') m), '{}');
-- No braces but those of a mark: {N} would be printed as it is.
create function drugref.marks_ok(txt text) returns boolean language sql immutable strict
  return regexp_replace(txt, '\{[a-z_]+\}', '', 'g') !~ '[{}]';

create table drugref.phrase (
  revision_id bigint primary key,
  kind        text not null default 'phrase' check (kind = 'phrase'),
  part        text not null check (part in ('indication', 'usage', 'advice', 'warning', 'storage', 'notice')),
  text_th     text not null check (drugref.marks_ok(text_th)), -- "ครั้งละ {n} เม็ด". The number is in label_line, once for every language
  foreign key (revision_id, kind) references drugref.content_revision (id, kind)
);

create table drugref.language (
  code      text primary key, -- BCP 47: en, my, ar
  name_th   text not null,
  direction text not null check (direction in ('ltr', 'rtl'))
);

-- A translation belongs to one revision of the Thai text. When the Thai text changes, it is not used any
-- more. It may be printed before anybody checked it, and the label says so (ADR 0020).
create table drugref.phrase_translation (
  id              bigint generated always as identity primary key,
  revision_id     bigint not null references drugref.phrase,
  lang            text not null references drugref.language,
  text            text not null check (drugref.marks_ok(text)),
  legal_entity_id bigint references org.legal_entity, -- null: the project. The shop's own one is used first
  release_id      bigint references drugref.release,
  reviewed_by     text, -- name and what qualifies them. Null: nobody has checked it
  reviewed_at     timestamptz,
  check (num_nonnulls(release_id, legal_entity_id) = 1),
  check (num_nonnulls(reviewed_by, reviewed_at) in (0, 2)),
  unique nulls not distinct (revision_id, lang, legal_entity_id)
);
-- +goose StatementBegin
create function drugref.same_numbers() returns trigger language plpgsql set search_path = '' as $$
begin
  if drugref.numbers(new.text) is distinct from (select drugref.numbers(p.text_th) from drugref.phrase p where p.revision_id = new.revision_id) then
    raise exception 'a translation has the same numbers as the Thai text';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger same_numbers before insert or update on drugref.phrase_translation for each row execute function drugref.same_numbers();

-- ---------------------------------------------------------------- labels

create table drugref.label (
  revision_id     bigint primary key,
  kind            text not null default 'label' check (kind = 'label'),
  formula         text not null, -- the whole of drugref.formula, never one part of it
  audience        text not null check (audience in ('adult', 'child')),
  purpose_th      text not null, -- how the pharmacist tells two labels of one drug apart
  foreign key (revision_id, kind) references drugref.content_revision (id, kind)
);
create index on drugref.label (formula);
create table drugref.label_line (
  revision_id bigint not null references drugref.label,
  position    int not null,
  phrase_id   bigint not null,
  phrase_kind text not null default 'phrase' check (phrase_kind = 'phrase'),
  numbers     jsonb not null default '{}', -- {"n": "1"}: text, so a half stays as it was written
  primary key (revision_id, position),
  foreign key (phrase_id, phrase_kind) references drugref.content (id, kind)
);

-- ---------------------------------------------------------------- warnings, interactions, groups

-- For one ingredient and one condition of the patient. "always" is for everybody: may cause drowsiness.
create table drugref.warning (
  revision_id  bigint primary key,
  kind         text not null default 'warning' check (kind = 'warning'),
  condition    text not null check (condition in ('always', 'pregnancy', 'breastfeeding', 'g6pd', 'age', 'kidney', 'liver', 'disease')),
  disease_code text,
  min_value    numeric, -- years for age, ml/min for kidney
  max_value    numeric,
  route        text check (route in ('oral', 'oromucosal', 'topical', 'eye', 'ear', 'nasal', 'inhaled', 'vaginal', 'rectal', 'injection', 'other')), -- null: every route
  severity     text not null check (severity in ('stop', 'caution', 'inform')),
  message_th   text not null,
  advice_th    text,
  phrase_id    bigint,  -- also on the label
  phrase_kind  text not null default 'phrase' check (phrase_kind = 'phrase'),
  foreign key (revision_id, kind) references drugref.content_revision (id, kind),
  foreign key (phrase_id, phrase_kind) references drugref.content (id, kind),
  check ((condition = 'disease') = (disease_code is not null)),
  check (condition not in ('age', 'kidney') or num_nonnulls(min_value, max_value) > 0)
);
create table drugref.warning_ingredient (
  revision_id   bigint not null references drugref.warning,
  ingredient_id bigint not null references drugref.ingredient,
  primary key (revision_id, ingredient_id)
);
create index on drugref.warning_ingredient (ingredient_id);

create table drugref.interaction (
  revision_id   bigint primary key,
  kind          text not null default 'interaction' check (kind = 'interaction'),
  severity      text not null check (severity in ('stop', 'caution', 'inform')),
  route         text check (route in ('oral', 'oromucosal', 'topical', 'eye', 'ear', 'nasal', 'inhaled', 'vaginal', 'rectal', 'injection', 'other')),
  effect_th     text not null,
  management_th text not null,
  foreign key (revision_id, kind) references drugref.content_revision (id, kind)
);
-- Every pair by name, not a group: the pharmacist accepts exactly these, and a new pair waits (02 section 7).
create table drugref.interaction_pair (
  revision_id     bigint not null references drugref.interaction,
  ingredient_a_id bigint not null references drugref.ingredient,
  ingredient_b_id bigint not null references drugref.ingredient,
  primary key (revision_id, ingredient_a_id, ingredient_b_id),
  check (ingredient_a_id < ingredient_b_id)
);
create index on drugref.interaction_pair (ingredient_a_id, ingredient_b_id);

-- For allergies that cross over inside a group, and for two drugs of the same kind.
create table drugref.ingredient_group (
  revision_id bigint primary key,
  kind        text not null default 'group' check (kind = 'group'),
  purpose     text not null check (purpose in ('allergy', 'duplicate')),
  name_th     text not null,
  foreign key (revision_id, kind) references drugref.content_revision (id, kind)
);
create table drugref.ingredient_group_member (
  revision_id   bigint not null references drugref.ingredient_group,
  ingredient_id bigint not null references drugref.ingredient,
  primary key (revision_id, ingredient_id)
);

create table drugref.ingredient_property (
  revision_id        bigint primary key,
  kind               text not null default 'property' check (kind = 'property'),
  ingredient_id      bigint not null references drugref.ingredient,
  narrow_therapeutic boolean, -- null: not known
  renally_excreted   boolean,
  nephrotoxic        boolean,
  is_doac            boolean,
  foreign key (revision_id, kind) references drugref.content_revision (id, kind)
);

-- A draft. The pharmacist confirms the class on the product, and that one counts.
create table drugref.legal_class_draft (
  revision_id     bigint primary key,
  kind            text not null default 'legal_class' check (kind = 'legal_class'),
  formula         text not null,
  legal_class     text not null,
  foreign key (revision_id, kind) references drugref.content_revision (id, kind)
);

-- ---------------------------------------------------------------- what the shop's pharmacist decided

create table drugref.content_acceptance ( -- rows are only added, the last one counts
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null references org.legal_entity,
  content_id      bigint not null,
  revision_id     bigint not null, -- what they use from now on. It may be an older one, or their own change
  seen_release_id bigint,          -- the newest change that they saw. Null: content of the shop itself
  decision        text not null check (decision in ('accepted', 'not_used', 'taken_back')),
  reason          text,
  pharmacist_id   bigint not null,
  license_no      text not null,
  accepted_at_shop_id bigint not null,
  decided_at      timestamptz not null default now(),
  foreign key (content_id, revision_id) references drugref.content_revision (content_id, id),
  foreign key (content_id, seen_release_id) references drugref.content_change (content_id, release_id),
  foreign key (legal_entity_id, accepted_at_shop_id) references org.shop (legal_entity_id, id),
  check (decision = 'accepted' or reason is not null)
);
create index on drugref.content_acceptance (legal_entity_id, content_id, id desc);
create index on drugref.content_acceptance (revision_id);
-- +goose StatementBegin
create function drugref.own_or_project() returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (select from drugref.content_revision r where r.id = new.revision_id and r.legal_entity_id <> new.legal_entity_id) then
    raise exception 'the revision belongs to another legal entity';
  end if;
  if new.seen_release_id is null and exists (select from drugref.content c where c.id = new.content_id and c.origin = 'project') then
    raise exception 'a decision on content of the project says up to which release it was seen';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger own_or_project before insert on drugref.content_acceptance for each row execute function drugref.own_or_project();

-- The last one of each legal entity. Not with distinct on: that reads every decision to find the label of one product.
create view drugref.content_decision as
  select a.* from drugref.content_acceptance a
  where not exists (select from drugref.content_acceptance b where b.legal_entity_id = a.legal_entity_id and b.content_id = a.content_id and b.id > a.id);

-- The only door to content for printing and warning.
create view drugref.content_in_use as
  select legal_entity_id, content_id, revision_id from drugref.content_decision where decision = 'accepted';

-- Content in use that the project withdrew. The shop may go on using it, and is told why (02 section 7).
create view drugref.content_withdrawn as
  select u.legal_entity_id, u.content_id, c.code, c.withdrawn_at, c.withdrawn_reason from drugref.content_in_use u join drugref.content c on c.id = u.content_id where c.withdrawn_at is not null;

-- Why a label in use cannot be printed. One missing line is enough: a label never leaves out a warning in silence.
create view drugref.label_problem as
  select u.legal_entity_id, u.content_id, u.revision_id, l.position, l.phrase_id, case when p.revision_id is null then 'phrase_not_accepted' else 'numbers_do_not_fit' end as problem
  from drugref.content_in_use u join drugref.label_line l on l.revision_id = u.revision_id
  left join drugref.content_in_use pu on pu.legal_entity_id = u.legal_entity_id and pu.content_id = l.phrase_id left join drugref.phrase p on p.revision_id = pu.revision_id
  where p.revision_id is null or drugref.marks(p.text_th) is distinct from (select coalesce(array_agg(k order by k), '{}') from jsonb_object_keys(l.numbers) k)
  union all
  select u.legal_entity_id, u.content_id, u.revision_id, null, null, 'no_lines' from drugref.content_in_use u join drugref.label l using (revision_id)
  where not exists (select from drugref.label_line x where x.revision_id = u.revision_id);

-- ---------------------------------------------------------------- from an item or a product to its content

-- Two ways: by the whole formula (a label, a class), or by one ingredient (a warning, an interaction, a group).
create view drugref.revision_formula as
  select revision_id, kind, formula from drugref.label union all select revision_id, kind, formula from drugref.legal_class_draft;
create view drugref.revision_ingredient as
  select revision_id, 'warning' as kind, ingredient_id from drugref.warning_ingredient
  union all select revision_id, 'interaction', ingredient_a_id from drugref.interaction_pair
  union all select revision_id, 'interaction', ingredient_b_id from drugref.interaction_pair
  union all select revision_id, 'group', ingredient_id from drugref.ingredient_group_member
  union all select revision_id, 'property', ingredient_id from drugref.ingredient_property;

-- A warning about tablets does not belong to a cream. When the route of the product is not known, every one does.
create function drugref.fits_route(revision bigint, product_route text) returns boolean language sql stable
  return product_route is null or not exists (select from drugref.warning where revision_id = revision and route <> product_route)
    and not exists (select from drugref.interaction where revision_id = revision and route <> product_route);

create view drugref.item_content as -- what the centre has about a central item. Drafts, until a pharmacist accepts them
  select f.item_id, c.id as content_id, x.kind, x.revision_id from drugref.item i join drugref.item_formula f on f.item_revision_id = i.current_revision_id
    join drugref.revision_formula x on x.formula = f.formula join drugref.content c on c.current_revision_id = x.revision_id and c.withdrawn_at is null and c.origin = 'project'
  union
  select i.id, c.id, x.kind, x.revision_id from drugref.item i join drugref.item_ingredient g on g.item_revision_id = i.current_revision_id
    join drugref.revision_ingredient x on x.ingredient_id = g.ingredient_id join drugref.content c on c.current_revision_id = x.revision_id and c.withdrawn_at is null and c.origin = 'project'
    join drugref.item_revision v on v.id = i.current_revision_id where drugref.fits_route(x.revision_id, v.route);

create view catalog.product_content as -- every revision about a product. Join it with content_in_use before using it
  select f.product_id, f.organization_id, r.content_id, x.kind, x.revision_id from catalog.product_formula f
    join drugref.revision_formula x on x.formula = f.formula join drugref.content_revision r on r.id = x.revision_id
  union
  select p.id, p.organization_id, r.content_id, x.kind, x.revision_id from catalog.product p join catalog.product_ingredient g on g.product_id = p.id
    join drugref.revision_ingredient x on x.ingredient_id = g.ingredient_id join drugref.content_revision r on r.id = x.revision_id
    where drugref.fits_route(x.revision_id, p.route);

-- What waits for the pharmacist: something about a product that the shop has, or that they decided on before.
create view catalog.content_to_review as
  with has as (
    select organization_id, content_id, revision_id from catalog.product_content
    union select h.organization_id, l.phrase_id, null from catalog.product_content h join drugref.label_line l on l.revision_id = h.revision_id
    union select h.organization_id, w.phrase_id, null from catalog.product_content h join drugref.warning w on w.revision_id = h.revision_id where w.phrase_id is not null)
  select e.id as legal_entity_id, c.id as content_id, c.kind, d.decision, d.revision_id as decided_revision_id, c.current_revision_id, c.withdrawn_reason,
    coalesce(array_agg(h.urgent_reason order by h.release_id) filter (where h.urgent_reason is not null), '{}') as urgent_reasons
  from org.legal_entity e cross join drugref.content c join drugref.content_change h on h.content_id = c.id
  left join drugref.content_decision d on d.legal_entity_id = e.id and d.content_id = c.id
  where c.origin = 'project' and h.release_id > coalesce(d.seen_release_id, 0)
    and (h.change in ('new', 'text') or h.urgent_reason is not null or (h.change = 'withdrawn' and d.decision = 'accepted'))
    and (c.withdrawn_at is null or d.decision = 'accepted')
    and (d.id is not null or exists (select from has where has.organization_id = e.organization_id and has.content_id = c.id))
  group by e.id, c.id, d.decision, d.revision_id;

-- ---------------------------------------------------------------- the label of a product

-- What the pharmacist chose for one product: which label comes first, or a label for a drug without a formula.
create table label.product_label (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null references org.legal_entity,
  product_id      bigint not null references catalog.product,
  label_id        bigint not null,
  label_kind      text not null default 'label' check (label_kind = 'label'),
  is_default      boolean not null default false,
  drug_key        text not null, -- of catalog.product_formula when it was chosen
  chosen_by       bigint not null,
  chosen_at       timestamptz not null default now(),
  unique (legal_entity_id, product_id, label_id),
  foreign key (label_id, label_kind) references drugref.content (id, kind)
);

-- The labels that can be printed for a product now: those of its formula, or for a drug without one, those chosen.
create view label.label_for_product as
  select u.legal_entity_id, x.product_id, u.content_id as label_id, u.revision_id, x.is_default from (
    select e.id as legal_entity_id, f.product_id, l.revision_id, exists (select from label.product_label c join drugref.content_revision r on r.content_id = c.label_id
      where c.legal_entity_id = e.id and c.product_id = f.product_id and c.drug_key = f.drug_key and c.is_default and r.id = l.revision_id) as is_default
    from catalog.product_formula f join org.legal_entity e on e.organization_id = f.organization_id join drugref.label l on l.formula = f.formula
    union all
    select c.legal_entity_id, c.product_id, r.id, c.is_default from label.product_label c
    join catalog.product_formula f on f.product_id = c.product_id and f.drug_key = c.drug_key and f.formula is null join drugref.content_revision r on r.content_id = c.label_id) x
  join drugref.content_in_use u on u.legal_entity_id = x.legal_entity_id and u.revision_id = x.revision_id
  where not exists (select from drugref.label_problem p where p.legal_entity_id = u.legal_entity_id and p.revision_id = u.revision_id);

-- What was really printed, so that it can be read when every table above has changed.
create table label.label_print (
  shop_id           bigint not null references org.shop,
  id                bigint generated always as identity,
  product_id        bigint not null references catalog.product,
  label_revision_id bigint references drugref.label, -- null: written by hand
  lang              text not null,
  printed_text      text not null,
  unchecked_translation boolean not null,
  printed_at        timestamptz not null default now(),
  printed_by        bigint not null,
  primary key (shop_id, id)
);
