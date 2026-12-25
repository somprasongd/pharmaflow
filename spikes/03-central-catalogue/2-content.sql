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
  unique (id, kind),
  check ((origin = 'shop') = (code like 'SHOP-%')) -- so that a release never meets a code of the shop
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

-- The marks for numbers in a text, such as {n}, each once and in a fixed order.
create function drugref.marks(txt text) returns text[] language sql immutable strict
  return coalesce((select array_agg(distinct m[1] order by m[1]) from regexp_matches(txt, '\{([a-z_]+)\}', 'g') m), '{}');
-- The marks, and the numbers written in the text itself: in the digits of any language here, fractions too, and
-- with a comma or a point. A number written as a word is not seen.
create function drugref.numbers(txt text) returns text[] language sql immutable strict
  return coalesce((select array_agg(replace(m[1], ',', '.') order by replace(m[1], ',', '.') collate "C") from regexp_matches(translate(txt, '๐๑๒๓๔๕๖๗๘๙٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹၀၁၂၃၄၅၆၇၈၉០១២៣៤៥៦៧៨៩໐໑໒໓໔໕໖໗໘໙०१२३४५६७८९০১২৩৪৫৬৭৮৯０１２３４５６７８９', repeat('0123456789', 9)), '(\{[a-z_]+\}|[0-9]+(?:[.,/][0-9]+)*|[½¼¾⅓⅔⅛])', 'g') m), '{}');
-- The numbers of a line: text, never empty. "1", "1.5", "½", "1-2".
create function drugref.values_ok(numbers jsonb) returns boolean language sql immutable strict
  return jsonb_typeof(numbers) = 'object' and not jsonb_path_exists(numbers, '$.* ? (!(@ like_regex "^[0-9½¼¾⅓⅔⅛]+([./-][0-9½¼¾⅓⅔⅛]+)*$"))')
    and not jsonb_path_exists(numbers, '$.* ? (@.type() != "string")');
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
  phrase_revision_id bigint not null references drugref.phrase,
  numbers     jsonb not null default '{}' check (drugref.values_ok(numbers)), -- {"n": "1"}: text, so a half stays as it was written
  primary key (revision_id, position)
);
create index on drugref.label_line (phrase_revision_id);

-- A label is accepted as a whole, so a line names one revision of the phrase. When the phrase changes, the label
-- prints the same words until the pharmacist accepts a new revision of the label.
create function drugref.may_use(phrase_revision bigint, by_revision bigint) returns boolean language sql stable
  return exists (select from drugref.content_revision p join drugref.content_revision r on r.id = by_revision
    where p.id = phrase_revision and (p.legal_entity_id is null or p.legal_entity_id = r.legal_entity_id));
-- +goose StatementBegin
create function drugref.line_fits() returns trigger language plpgsql set search_path = '' as $$
begin
  if not drugref.may_use(new.phrase_revision_id, new.revision_id) then
    raise exception 'the phrase belongs to another legal entity, or is not there';
  end if;
  if (select drugref.marks(p.text_th) from drugref.phrase p where p.revision_id = new.phrase_revision_id)
      is distinct from (select coalesce(array_agg(k order by k), '{}') from jsonb_object_keys(new.numbers) k) then
    raise exception 'the numbers do not fit the phrase';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger line_fits before insert or update on drugref.label_line for each row execute function drugref.line_fits();

-- ---------------------------------------------------------------- warnings, interactions, groups

-- For one ingredient and one condition of the patient. "always" is for everybody: may cause drowsiness.
create table drugref.warning (
  revision_id  bigint primary key,
  kind         text not null default 'warning' check (kind = 'warning'),
  condition    text not null check (condition in ('always', 'pregnancy', 'breastfeeding', 'g6pd', 'age', 'kidney', 'liver', 'disease')),
  disease_code text,
  min_value    numeric, -- years for age, ml/min for kidney. From this one on
  max_value    numeric, -- and below this one: 12 is a child who is not yet 12
  route        text check (route in ('oral', 'oromucosal', 'topical', 'eye', 'ear', 'nasal', 'inhaled', 'vaginal', 'rectal', 'injection', 'other')), -- null: every route
  severity     text not null check (severity in ('stop', 'caution', 'inform')),
  message_th   text not null,
  advice_th    text,
  phrase_revision_id bigint references drugref.phrase, -- also on the label. Accepted together with the warning
  foreign key (revision_id, kind) references drugref.content_revision (id, kind),
  check (min_value < max_value),
  check ((condition = 'disease') = (disease_code is not null)),
  check (condition not in ('age', 'kidney') or num_nonnulls(min_value, max_value) > 0)
);
-- +goose StatementBegin
create function drugref.warning_fits() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.phrase_revision_id is not null and (not drugref.may_use(new.phrase_revision_id, new.revision_id)
      or (select drugref.marks(p.text_th) <> '{}' from drugref.phrase p where p.revision_id = new.phrase_revision_id)) then
    raise exception 'the phrase of a warning is of the project or of the same legal entity, and has no marks';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger warning_fits before insert or update on drugref.warning for each row execute function drugref.warning_fits();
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
  seen_release_id bigint not null references drugref.release, -- the newest release when they decided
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
create index on drugref.content_acceptance (revision_id);
create view drugref.severity as
  select revision_id, array_position('{inform,caution,stop}', severity) as level from drugref.warning
  union all select revision_id, array_position('{inform,caution,stop}', severity) from drugref.interaction;
-- It looks for a revision that may be used, not for one that may not: row security hides those of others.
-- +goose StatementBegin
create function drugref.own_or_project() returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select from drugref.content_revision r where r.id = new.revision_id and (r.release_id is not null or r.legal_entity_id = new.legal_entity_id)) then
    raise exception 'the revision belongs to another legal entity, or is not there';
  end if;
  if new.reason is null and exists (select from drugref.content_revision r join drugref.severity s on s.revision_id = r.id join drugref.severity b on b.revision_id = r.base_revision_id
      where r.id = new.revision_id and s.level < b.level) then
    raise exception 'say why the severity is lower';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger own_or_project before insert on drugref.content_acceptance for each row execute function drugref.own_or_project();

-- The last one of each legal entity. Not with distinct on: that reads every decision to find the label of one product.
create view drugref.content_decision as
  select a.* from drugref.content_acceptance a
  where not exists (select from drugref.content_acceptance b where b.legal_entity_id = a.legal_entity_id and b.content_id = a.content_id and b.id > a.id);

-- The only door to content for printing and warning. What nobody has checked is in use too, in its newest
-- revision (ADR 0037): the program says "not checked yet" and warns, and never stops a sale because of it.
-- What the pharmacist accepted stays at that revision. What they chose not to use is not here.
create view drugref.content_in_use as
  select legal_entity_id, content_id, revision_id, true as checked from drugref.content_decision where decision = 'accepted'
  union all
  select e.id, c.id, c.current_revision_id, false from drugref.content c join org.legal_entity e on c.legal_entity_id is null or c.legal_entity_id = e.id
    where c.withdrawn_at is null and c.current_revision_id is not null
      and not exists (select from drugref.content_decision d where d.legal_entity_id = e.id and d.content_id = c.id and d.decision in ('accepted', 'not_used'));
create index on drugref.content (current_revision_id);

-- Content that the shop accepted and the project withdrew. The shop may go on using it, and is told why (02 section 7).
create view drugref.content_withdrawn as
  select u.legal_entity_id, u.content_id, c.code, c.withdrawn_at, c.withdrawn_reason from drugref.content_in_use u join drugref.content c on c.id = u.content_id where c.withdrawn_at is not null;

-- The translation of a phrase for one legal entity: its own first. Never the one of another.
create function drugref.translation(entity bigint, phrase_revision bigint, language text) returns table (txt text, checked boolean) language sql stable
  begin atomic
    select t.text, t.reviewed_at is not null from drugref.phrase_translation t where t.revision_id = phrase_revision and t.lang = language
      and (t.legal_entity_id is null or t.legal_entity_id = entity) order by t.legal_entity_id nulls last limit 1;
  end;

-- ---------------------------------------------------------------- from an item or a product to its content

-- The same formula with the main ingredients.
create function drugref.main_formula(formula text) returns text language sql stable
  return (select split_part(formula, '|', 1) || '|' || split_part(formula, '|', 2) || '|' || string_agg(m.code || substr(p, strpos(p, ':')), '+' order by (m.code || substr(p, strpos(p, ':'))) collate "C")
    from unnest(string_to_array(split_part(formula, '|', 3), '+')) p join drugref.ingredient i on i.code = split_part(p, ':', 1) join drugref.ingredient_main m on m.id = i.id);
-- Two ways: by the whole formula (a label, a class), or by one ingredient (a warning, an interaction, a group).
create view drugref.revision_formula as
  with own as (select revision_id, kind, formula from drugref.label union all select revision_id, kind, formula from drugref.legal_class_draft)
  select revision_id, kind, formula from own
  union -- written before one of its ingredients was merged into another
  select o.revision_id, o.kind, drugref.main_formula(o.formula) from drugref.ingredient i join own o on strpos(o.formula, i.code || ':') > 0 where i.merged_into_id is not null;
create view drugref.revision_ingredient as
  select x.revision_id, x.kind, m.main_id as ingredient_id from (
    select revision_id, 'warning' as kind, ingredient_id from drugref.warning_ingredient
    union all select revision_id, 'interaction', ingredient_a_id from drugref.interaction_pair
    union all select revision_id, 'interaction', ingredient_b_id from drugref.interaction_pair
    union all select revision_id, 'group', ingredient_id from drugref.ingredient_group_member
    union all select revision_id, 'property', ingredient_id from drugref.ingredient_property) x join drugref.ingredient_main m on m.id = x.ingredient_id;
create view drugref.interaction_main as -- the pairs, by main ingredient, the lower one first
  select p.revision_id, least(a.main_id, b.main_id) as ingredient_a_id, greatest(a.main_id, b.main_id) as ingredient_b_id from drugref.interaction_pair p
  join drugref.ingredient_main a on a.id = p.ingredient_a_id join drugref.ingredient_main b on b.id = p.ingredient_b_id where a.main_id <> b.main_id;

-- A warning about tablets does not belong to a cream. When the route is not known, or is "other", every one does.
create function drugref.fits_route(revision bigint, product_route text) returns boolean language sql stable
  return product_route is null or product_route = 'other' or (not exists (select from drugref.warning where revision_id = revision and route not in (product_route, 'other'))
    and not exists (select from drugref.interaction where revision_id = revision and route not in (product_route, 'other')));

create view drugref.item_content as -- what the centre has about a central item. Nobody has checked it yet
  select f.item_id, c.id as content_id, x.kind, x.revision_id from drugref.item i join drugref.item_formula f on f.item_revision_id = i.current_revision_id
    join drugref.revision_formula x on x.formula = f.formula join drugref.content c on c.current_revision_id = x.revision_id and c.withdrawn_at is null and c.origin = 'project'
  union
  select i.id, c.id, x.kind, x.revision_id from drugref.item i join drugref.item_revision v on v.id = i.current_revision_id join drugref.item_ingredient g on g.item_revision_id = v.id
    join drugref.ingredient_main m on m.id = g.ingredient_id join drugref.revision_ingredient x on x.ingredient_id = m.main_id
    join drugref.content c on c.current_revision_id = x.revision_id and c.withdrawn_at is null and c.origin = 'project'
    where drugref.fits_route(x.revision_id, case when not v.is_kit then v.route end);

create view catalog.product_content as -- every revision about a product. Join it with content_in_use before using it
  select f.product_id, f.organization_id, r.content_id, x.kind, x.revision_id from catalog.product_formula f
    join drugref.revision_formula x on x.formula = f.formula join drugref.content_revision r on r.id = x.revision_id
  union
  select p.id, p.organization_id, r.content_id, x.kind, x.revision_id from catalog.product p join catalog.product_ingredient g on g.product_id = p.id
    join drugref.ingredient_main m on m.id = g.ingredient_id join drugref.revision_ingredient x on x.ingredient_id = m.main_id join drugref.content_revision r on r.id = x.revision_id
    where drugref.fits_route(x.revision_id, case when not p.is_kit then p.route end);

-- What waits for the pharmacist: something about a product that the shop has, or that they decided on before.
-- Phrases are not asked about by themselves: a change in one shows on every label and warning that uses it.
create view catalog.content_to_review as
  with has as (select distinct organization_id, content_id from catalog.product_content),
  uses as (select revision_id, phrase_revision_id from drugref.label_line union select revision_id, phrase_revision_id from drugref.warning where phrase_revision_id is not null),
  change as (
    select content_id, release_id, change, urgent_reason from drugref.content_change
    union select r.content_id, h.release_id, h.change, h.urgent_reason from uses u join drugref.content_revision r on r.id = u.revision_id
      join drugref.content_revision p on p.id = u.phrase_revision_id join drugref.content_change h on h.content_id = p.content_id and h.release_id > coalesce(p.release_id, 0))
  select e.id as legal_entity_id, c.id as content_id, c.kind, d.decision, d.revision_id as decided_revision_id, c.current_revision_id, c.withdrawn_reason,
    coalesce(array_agg(h.urgent_reason order by h.release_id) filter (where h.urgent_reason is not null), '{}') as urgent_reasons
  from org.legal_entity e cross join drugref.content c join change h on h.content_id = c.id
  left join drugref.content_decision d on d.legal_entity_id = e.id and d.content_id = c.id
  where c.kind <> 'phrase' and h.release_id > coalesce(d.seen_release_id, 0)
    and (h.change in ('new', 'text') or h.urgent_reason is not null or (h.change = 'withdrawn' and d.decision = 'accepted'))
    and (c.withdrawn_at is null or d.decision = 'accepted')
    and (d.id is not null or (c.origin = 'project' and exists (select from has where has.organization_id = e.organization_id and has.content_id = c.id)))
  group by e.id, c.id, d.decision, d.revision_id;

-- ---------------------------------------------------------------- the label of a product

-- What the pharmacist chose for one product: which label comes first, or a label for a drug without a formula.
create table label.product_label (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null references org.legal_entity,
  product_id      bigint not null references catalog.product,
  label_id        bigint not null,
  label_kind      text not null default 'label' check (label_kind = 'label'),
  audience        text not null check (audience in ('adult', 'child')), -- of the label when it was chosen
  is_default      boolean not null default false,
  drug_key        text not null, -- of catalog.product_formula when it was chosen
  chosen_by       bigint not null,
  chosen_at       timestamptz not null default now(),
  unique (legal_entity_id, product_id, label_id),
  foreign key (label_id, label_kind) references drugref.content (id, kind)
);
create unique index one_default on label.product_label (legal_entity_id, product_id, audience) where is_default;

-- The labels that can be printed for a product now: those of its formula, or for a drug without one, those chosen.
create view label.label_for_product as
  select u.legal_entity_id, x.product_id, u.content_id as label_id, u.revision_id, x.audience, x.is_default, u.checked from (
    select e.id as legal_entity_id, f.product_id, l.revision_id, l.audience, exists (select from label.product_label c join drugref.content_revision r on r.content_id = c.label_id
      where c.legal_entity_id = e.id and c.product_id = f.product_id and c.drug_key = f.drug_key and c.audience = l.audience and c.is_default and r.id = l.revision_id) as is_default
    from catalog.product_formula f join org.legal_entity e on e.organization_id = f.organization_id join drugref.revision_formula v on v.formula = f.formula join drugref.label l on l.revision_id = v.revision_id
    union all
    select c.legal_entity_id, c.product_id, r.id, l.audience, c.is_default and c.audience = l.audience from label.product_label c
    join catalog.product_formula f on f.product_id = c.product_id and f.drug_key = c.drug_key and f.formula is null
    join drugref.content_revision r on r.content_id = c.label_id join drugref.label l on l.revision_id = r.id) x
  join drugref.content_in_use u on u.legal_entity_id = x.legal_entity_id and u.revision_id = x.revision_id
  where exists (select from drugref.label_line n where n.revision_id = u.revision_id);

-- What was really printed, so that it can be read when every table above has changed.
create table label.label_print (
  shop_id           bigint not null references org.shop,
  id                bigint generated always as identity,
  product_id        bigint not null references catalog.product,
  sale_line_id      bigint, -- null: not from a sale
  label_revision_id bigint references drugref.label, -- null: written by hand
  lang              text not null,
  printed_text      text not null,
  unchecked_label       boolean not null, -- no pharmacist of the shop had checked it, and the screen said so
  unchecked_translation boolean not null,
  printed_at        timestamptz not null default now(),
  printed_by        bigint not null,
  primary key (shop_id, id)
);
