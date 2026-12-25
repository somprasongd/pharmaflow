-- Spike 03, part 2: labels, translations, warnings and interactions, and what the pharmacist accepted.

-- Everything that a pharmacist decides on is one content: one phrase, one label, one warning, one interaction.
create table drugref.content (
  id                  bigint generated always as identity primary key,
  code                text not null unique, -- PHR-00001, LBL-00001, WRN-00001, INT-00001
  kind                text not null check (kind in ('phrase', 'label', 'warning', 'interaction', 'group', 'property', 'legal_class')),
  origin              text not null check (origin in ('project', 'shop')),
  legal_entity_id     bigint references org.legal_entity, -- who wrote it. Null: the project
  withdrawn_at        timestamptz,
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
  urgent           boolean not null default false,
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

-- ---------------------------------------------------------------- phrases and their translations

-- The marks for numbers in a text, such as {n}, in a fixed order.
create function drugref.marks(txt text) returns text[] language sql immutable strict
  return coalesce((select array_agg(m[1] order by m[1]) from regexp_matches(txt, '\{([a-z_]+)\}', 'g') m), '{}');

create table drugref.phrase (
  revision_id bigint primary key,
  kind        text not null default 'phrase' check (kind = 'phrase'),
  part        text not null check (part in ('indication', 'usage', 'advice', 'warning', 'storage', 'notice')),
  text_th     text not null, -- "ครั้งละ {n} เม็ด". The number is in label_line, once for every language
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
  text            text not null,
  legal_entity_id bigint references org.legal_entity, -- null: the project. The shop's own one is used first
  release_id      bigint references drugref.release,
  reviewed_by     text, -- name and what qualifies them. Null: nobody has checked it
  reviewed_at     timestamptz,
  check (num_nonnulls(release_id, legal_entity_id) = 1),
  check (num_nonnulls(reviewed_by, reviewed_at) in (0, 2)),
  unique nulls not distinct (revision_id, lang, legal_entity_id)
);
-- +goose StatementBegin
create function drugref.same_marks() returns trigger language plpgsql set search_path = '' as $$
begin
  if drugref.marks(new.text) is distinct from (select drugref.marks(p.text_th) from drugref.phrase p where p.revision_id = new.revision_id) then
    raise exception 'a translation has the same numbers as the Thai text';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger same_marks before insert or update on drugref.phrase_translation for each row execute function drugref.same_marks();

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
  route        text,    -- null: every route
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
  route         text,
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
  revision_id     bigint not null, -- what they saw and decided on: the project's, or their own change of it
  decision        text not null check (decision in ('accepted', 'not_used', 'taken_back')),
  reason          text,
  pharmacist_id   bigint not null,
  license_no      text not null,
  accepted_at_shop_id bigint not null,
  decided_at      timestamptz not null default now(),
  foreign key (content_id, revision_id) references drugref.content_revision (content_id, id),
  foreign key (legal_entity_id, accepted_at_shop_id) references org.shop (legal_entity_id, id),
  check (decision = 'accepted' or reason is not null)
);
create index on drugref.content_acceptance (legal_entity_id, content_id, id desc);

-- The only door to content for printing and warning.
create view drugref.content_in_use as
  select legal_entity_id, content_id, revision_id from (
    select distinct on (legal_entity_id, content_id) * from drugref.content_acceptance order by legal_entity_id, content_id, id desc
  ) last where decision = 'accepted';

-- What waits for the pharmacist: never decided, or the project has something newer than what they decided on.
create view drugref.content_to_review as
  select e.id as legal_entity_id, c.id as content_id, c.kind, d.revision_id as decided_revision_id, c.current_revision_id, r.urgent
  from org.legal_entity e
  cross join drugref.content c
  join drugref.content_revision r on r.id = c.current_revision_id
  left join lateral (select a.revision_id, s.base_revision_id from drugref.content_acceptance a join drugref.content_revision s on s.id = a.revision_id
    where a.legal_entity_id = e.id and a.content_id = c.id order by a.id desc limit 1) d on true
  where c.withdrawn_at is null and c.origin = 'project' and coalesce(d.base_revision_id, d.revision_id) is distinct from c.current_revision_id;

-- Content in use that the project withdrew. The shop may go on using it, and is told why (02 section 7).
create view drugref.content_withdrawn as
  select u.legal_entity_id, u.content_id, c.code, c.withdrawn_at, c.withdrawn_reason from drugref.content_in_use u join drugref.content c on c.id = u.content_id where c.withdrawn_at is not null;

-- ---------------------------------------------------------------- the label of a product

create table label.product_label (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null references org.legal_entity,
  product_id      bigint not null references catalog.product,
  label_id        bigint not null,
  label_kind      text not null default 'label' check (label_kind = 'label'),
  is_default      boolean not null default false,
  unique (legal_entity_id, product_id, label_id),
  foreign key (label_id, label_kind) references drugref.content (id, kind)
);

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
