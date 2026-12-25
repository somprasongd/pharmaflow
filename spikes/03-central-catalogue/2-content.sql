-- Spike 03, part 2: what a shop writes itself, what its pharmacist accepted, and the way from a product to its content.
-- The content of the project is in db/migrations.

-- ---------------------------------------------------------------- content of a shop

alter table drugref.content drop constraint content_kind_check,
  add check (kind in ('phrase', 'label', 'warning', 'interaction', 'group', 'property', 'legal_class')),
  add legal_entity_id bigint references org.legal_entity, -- who wrote it. Null: the project
  add check ((legal_entity_id is not null) = (code like 'SHOP-%')); -- so that a release never meets a code of the shop

-- A change that a shop makes to the content of the project is a revision too, which only that legal entity sees.
alter table drugref.content_revision drop constraint from_release,
  add legal_entity_id bigint references org.legal_entity, -- or from a shop
  add base_revision_id bigint, -- the revision that the shop changed
  add created_by bigint,
  add foreign key (content_id, base_revision_id) references drugref.content_revision (content_id, id),
  add check (num_nonnulls(release_id, legal_entity_id) = 1),
  add check (legal_entity_id is null or created_by is not null);
-- Without the base nobody could see that the shop made a warning weaker.
-- +goose StatementBegin
create function drugref.names_base() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.legal_entity_id is not null and new.base_revision_id is null and exists (select from drugref.content c where c.id = new.content_id and c.legal_entity_id is null) then
    raise exception 'say which revision of the project the shop changed';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger names_base before insert or update on drugref.content_revision for each row execute function drugref.names_base();

alter table drugref.phrase_translation drop constraint one_translation,
  add legal_entity_id bigint references org.legal_entity, -- null: the project. The shop's own one is used first
  add reviewed_by text, -- name and what qualifies them. Null: nobody has checked it
  add reviewed_at timestamptz,
  add check (num_nonnulls(release_id, legal_entity_id) = 1),
  add check (num_nonnulls(reviewed_by, reviewed_at) in (0, 2)),
  add unique nulls not distinct (revision_id, lang, legal_entity_id);

create function drugref.may_use(phrase_revision bigint, by_revision bigint) returns boolean language sql stable
  return exists (select from drugref.content_revision p join drugref.content_revision r on r.id = by_revision
    where p.id = phrase_revision and (p.legal_entity_id is null or p.legal_entity_id = r.legal_entity_id));
-- +goose StatementBegin
create function drugref.phrase_is_ours() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.phrase_revision_id is not null and not drugref.may_use(new.phrase_revision_id, new.revision_id) then
    raise exception 'the phrase belongs to another legal entity, or is not there';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger a_phrase_is_ours before insert or update on drugref.label_line for each row execute function drugref.phrase_is_ours();

-- A phrase that a warning also puts on the label. Accepted together with the warning.
alter table drugref.warning add phrase_revision_id bigint references drugref.phrase;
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
  check (decision = 'accepted' or reason is not null),
  check (reason ~ '\S')
);
create index on drugref.content_acceptance (legal_entity_id, content_id, id desc);
create index on drugref.content_acceptance (revision_id);
-- How strong a revision is, for each ingredient or pair. One that it leaves out is weaker too.
create view drugref.severity as
  select w.revision_id, i.ingredient_id as a, 0::bigint as b, array_position('{inform,separate,caution,avoid,stop}', w.severity) as level from drugref.warning w join drugref.warning_ingredient i using (revision_id)
  union all select p.revision_id, p.ingredient_a_id, p.ingredient_b_id, array_position('{inform,separate,caution,avoid,stop}', coalesce(p.severity, i.severity)) from drugref.interaction i join drugref.interaction_pair p using (revision_id);
-- It looks for a revision that may be used, not for one that may not: row security hides those of others.
-- +goose StatementBegin
create function drugref.own_or_project() returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select from drugref.content_revision r where r.id = new.revision_id and (r.release_id is not null or r.legal_entity_id = new.legal_entity_id)) then
    raise exception 'the revision belongs to another legal entity, or is not there';
  end if;
  if new.reason is null and exists (select from drugref.content_revision r join drugref.severity b on b.revision_id = r.base_revision_id
      where r.id = new.revision_id and not exists (select from drugref.severity s where s.revision_id = r.id and (s.a, s.b) = (b.a, b.b) and s.level >= b.level)) then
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

-- Two numbers of the register turned out to be one ingredient. Content that names either of them now reaches products
-- that the pharmacist did not think of, so it counts as not checked until they look again.
create view drugref.revision_names as
  select revision_id, ingredient_id from drugref.warning_ingredient union all select revision_id, ingredient_a_id from drugref.interaction_pair union all select revision_id, ingredient_b_id from drugref.interaction_pair
  union all select revision_id, ingredient_id from drugref.ingredient_group_member union all select revision_id, ingredient_id from drugref.ingredient_property union all select revision_id, ingredient_id from drugref.legal_rule
  union all select t.revision_id, i.id from drugref.label_target t cross join unnest(string_to_array(split_part(t.formula, '|', 3), '+')) p join drugref.ingredient i on i.code = split_part(p, ':', 1);
create view drugref.revision_merged as
  select n.revision_id, max(i.merged_release_id) as release_id from drugref.ingredient i join drugref.revision_names n on n.ingredient_id in (i.id, i.merged_into_id) where i.merged_release_id is not null group by n.revision_id;

-- The only door to content for printing and warning. What nobody has checked is in use too, in its newest
-- revision (ADR 0037): the program says "not checked yet" and warns, and never stops a sale because of it.
-- What the pharmacist accepted stays at that revision. What they chose not to use is not here.
create view drugref.content_in_use as
  select d.legal_entity_id, d.content_id, d.revision_id, not exists (select from drugref.revision_merged m where m.revision_id = d.revision_id and m.release_id > d.seen_release_id) as checked from drugref.content_decision d where d.decision = 'accepted'
  union all
  select e.id, c.id, c.current_revision_id, false from drugref.content c join org.legal_entity e on c.legal_entity_id is null or c.legal_entity_id = e.id
    where c.withdrawn_at is null and c.current_revision_id is not null
      and not exists (select from drugref.content_decision d where d.legal_entity_id = e.id and d.content_id = c.id and d.decision in ('accepted', 'not_used'));

-- Content that the shop accepted and the project withdrew. The shop may go on using it, and is told why (02 section 7).
create view drugref.content_withdrawn as
  select u.legal_entity_id, u.content_id, c.code, c.withdrawn_at, c.withdrawn_reason from drugref.content_in_use u join drugref.content c on c.id = u.content_id where c.withdrawn_at is not null;

-- The translation of a phrase for one legal entity: its own first. Never the one of another.
create function drugref.translation(entity bigint, phrase_revision bigint, language text) returns table (txt text, checked boolean) language sql stable
  begin atomic
    select t.translated, t.reviewed_at is not null from drugref.phrase_translation t where t.revision_id = phrase_revision and t.lang = language
      and (t.legal_entity_id is null or t.legal_entity_id = entity) order by t.legal_entity_id nulls last limit 1;
  end;

-- ---------------------------------------------------------------- from an item or a product to its content

-- Two ways: by the whole formula (a label), or by one ingredient (a warning, an interaction, a group, a class).
create view drugref.revision_formula as
  select revision_id, formula from drugref.label_target
  union -- written before one of its ingredients was merged into another
  select t.revision_id, drugref.main_formula(t.formula) from drugref.ingredient i join drugref.label_target t on strpos(t.formula, i.code) > 0 where i.merged_into_id is not null and drugref.main_formula(t.formula) is not null;
create view drugref.revision_ingredient as -- areas: null is all of them
  select x.revision_id, x.kind, m.main_id as ingredient_id, x.areas from (
    select revision_id, 'warning' as kind, ingredient_id, areas from drugref.warning_ingredient
    union all select revision_id, 'interaction', ingredient_a_id, areas_a from drugref.interaction_pair
    union all select revision_id, 'interaction', ingredient_b_id, areas_b from drugref.interaction_pair
    union all select revision_id, 'group', ingredient_id, null from drugref.ingredient_group_member
    union all select revision_id, 'property', ingredient_id, null from drugref.ingredient_property
    union all select revision_id, 'legal_class', ingredient_id, null from drugref.legal_rule) x join drugref.ingredient_main m on m.id = x.ingredient_id;
create view drugref.interaction_main as -- the pairs, by main ingredient, the lower one first
  select p.revision_id, least(a.main_id, b.main_id) as ingredient_a_id, greatest(a.main_id, b.main_id) as ingredient_b_id, coalesce(p.severity, i.severity) as severity,
    case when a.main_id < b.main_id then p.areas_a else p.areas_b end as areas_a, case when a.main_id < b.main_id then p.areas_b else p.areas_a end as areas_b
  from drugref.interaction_pair p join drugref.interaction i using (revision_id)
  join drugref.ingredient_main a on a.id = p.ingredient_a_id join drugref.ingredient_main b on b.id = p.ingredient_b_id where a.main_id <> b.main_id;

-- A warning about tablets does not belong to a cream. When the form is not known, or it is a pack of several, every one does.
create function drugref.fits_area(areas text[], form text, kit boolean) returns boolean language sql stable
  return areas is null or form is null or kit or (select f.area = any (areas) from drugref.dosage_form f where f.code = form);

-- A join on "in (formula, without_strength(formula))" works both out for every pair of a product and a label, so they become rows first.
create view drugref.item_content as -- what the centre has about a central item. Nobody has checked it yet
  select f.item_id, c.id as content_id, c.kind, x.revision_id from drugref.item i join drugref.item_formula f on f.item_revision_id = i.current_revision_id
    cross join unnest(array[f.formula, drugref.without_strength(f.formula)]) w (formula) join drugref.revision_formula x on x.formula = w.formula join drugref.content c on c.current_revision_id = x.revision_id and c.withdrawn_at is null and c.legal_entity_id is null
  union
  select i.id, c.id, x.kind, x.revision_id from drugref.item i join drugref.item_revision v on v.id = i.current_revision_id join drugref.item_ingredient g on g.item_revision_id = v.id
    join drugref.ingredient_main m on m.id = g.ingredient_id join drugref.revision_ingredient x on x.ingredient_id = m.main_id
    join drugref.content c on c.current_revision_id = x.revision_id and c.withdrawn_at is null and c.legal_entity_id is null
    where drugref.fits_area(x.areas, v.dosage_form, v.is_kit);

create view catalog.product_content as -- every revision about a product. Join it with content_in_use before using it
  select f.product_id, f.organization_id, r.content_id, r.kind, x.revision_id from catalog.product_formula f
    cross join unnest(array[f.formula, drugref.without_strength(f.formula)]) w (formula) join drugref.revision_formula x on x.formula = w.formula join drugref.content_revision r on r.id = x.revision_id
  union
  select p.id, p.organization_id, r.content_id, x.kind, x.revision_id from catalog.product p join catalog.product_ingredient g on g.product_id = p.id
    join drugref.ingredient_main m on m.id = g.ingredient_id join drugref.revision_ingredient x on x.ingredient_id = m.main_id join drugref.content_revision r on r.id = x.revision_id
    where drugref.fits_area(x.areas, p.dosage_form, p.is_kit);

-- What waits for the pharmacist: something about a product that the shop has, or that they decided on before.
-- Phrases are not asked about by themselves: a change in one shows on every label and warning that uses it.
create view catalog.content_to_review as
  with has as materialized (select distinct organization_id, content_id, revision_id from catalog.product_content),
  uses as (select revision_id, phrase_revision_id from drugref.label_line union select revision_id, phrase_revision_id from drugref.warning where phrase_revision_id is not null),
  change as (
    select content_id, null::bigint as revision_id, release_id, change, urgent_reason from drugref.content_change
    union select r.content_id, r.id, m.release_id, 'text', null from drugref.revision_merged m join drugref.content_revision r on r.id = m.revision_id
    union select r.content_id, r.id, h.release_id, h.change, coalesce(h.urgent_reason, case when h.change = 'withdrawn' then (select w.withdrawn_reason from drugref.content w where w.id = h.content_id) end) from uses u join drugref.content_revision r on r.id = u.revision_id
      join drugref.content_revision p on p.id = u.phrase_revision_id join drugref.content_change h on h.content_id = p.content_id and h.release_id > coalesce(p.release_id, 0))
  select e.id as legal_entity_id, c.id as content_id, c.kind, d.decision, d.revision_id as decided_revision_id, c.current_revision_id, c.withdrawn_reason,
    coalesce(array_agg(h.urgent_reason order by h.release_id) filter (where h.urgent_reason is not null), '{}') as urgent_reasons
  from org.legal_entity e cross join drugref.content c join change h on h.content_id = c.id
  left join drugref.content_decision d on d.legal_entity_id = e.id and d.content_id = c.id
  where c.kind <> 'phrase' and (h.revision_id is null or h.revision_id in (c.current_revision_id, d.revision_id)) and h.release_id > coalesce(d.seen_release_id, 0)
    and (h.change in ('new', 'text') or h.urgent_reason is not null or (h.change = 'withdrawn' and d.decision = 'accepted'))
    and (c.withdrawn_at is null or d.decision = 'accepted')
    and (d.id is not null or (c.legal_entity_id is null and exists (select from has where has.organization_id = e.organization_id and has.revision_id = c.current_revision_id)))
  group by e.id, c.id, d.decision, d.revision_id;

-- ---------------------------------------------------------------- the label of a product

-- What the pharmacist chose for one product: which label comes first, or a label for a drug without a formula.
create table label.product_label (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null references org.legal_entity,
  product_id      bigint not null references catalog.product,
  label_id        bigint not null,
  label_kind      text not null default 'label' check (label_kind = 'label'),
  audience        text not null check (audience in ('any', 'adult', 'child')), -- of the label when it was chosen
  is_default      boolean not null default false,
  drug_key        text not null, -- of catalog.product_formula when it was chosen
  chosen_by       bigint not null,
  chosen_at       timestamptz not null default now(),
  unique (legal_entity_id, product_id, label_id),
  foreign key (label_id, label_kind) references drugref.content (id, kind)
);
create unique index one_default on label.product_label (legal_entity_id, product_id, audience) where is_default;

-- The labels that can be printed for a product now: those of its formula, or for a drug without one, those chosen.
-- min_age_months, max_age_months, has_unsourced, has_dose: the screen says them, and warns. It never blocks (ADR 0037).
-- strength_known: false when the label does not say for which strengths it is. The pharmacist picks it, it is never the first one by itself.
create view label.label_for_product as
  select u.legal_entity_id, x.product_id, u.content_id as label_id, u.revision_id, x.audience, w.min_age_months, w.max_age_months, w.has_unsourced, w.dose_source = 'document' as has_dose, x.is_default, x.strength_known, u.checked from (
    select e.id as legal_entity_id, f.product_id, l.revision_id, l.audience, exists (select from label.product_label c join drugref.content_revision r on r.content_id = c.label_id
      where c.legal_entity_id = e.id and c.product_id = f.product_id and c.drug_key = f.drug_key and c.audience = l.audience and c.is_default and r.id = l.revision_id) as is_default, bool_or(v.formula = f.formula) as strength_known
    from catalog.product_formula f join org.legal_entity e on e.organization_id = f.organization_id cross join unnest(array[f.formula, drugref.without_strength(f.formula)]) w (formula) join drugref.revision_formula v on v.formula = w.formula join drugref.label l on l.revision_id = v.revision_id
      group by e.id, f.product_id, f.drug_key, l.revision_id, l.audience
    union all
    select c.legal_entity_id, c.product_id, r.id, l.audience, c.is_default and c.audience = l.audience, false from label.product_label c
    join catalog.product_formula f on f.product_id = c.product_id and f.drug_key = c.drug_key and f.formula is null
    join drugref.content_revision r on r.content_id = c.label_id join drugref.label l on l.revision_id = r.id) x
  join drugref.content_in_use u on u.legal_entity_id = x.legal_entity_id and u.revision_id = x.revision_id join drugref.label w on w.revision_id = x.revision_id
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
