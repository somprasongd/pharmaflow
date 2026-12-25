-- +goose Up
-- The central data that every shop has (docs/design/13, ADR 0036): lists, ingredients, labels with their
-- translations, warnings, interactions and the drafts of the legal class. Only migrations change it, so the program
-- may read it and nothing more. What a shop decides or writes itself comes with the features that need it.
--
-- Nobody has checked this content until the pharmacist of the shop does. It is used all the same, and the program
-- says that it is not checked (ADR 0037).
create table drugref.release ( -- one set of central data
  id         bigint generated always as identity primary key,
  version    int not null unique,
  applied_at timestamptz not null default now()
);

create table drugref.document ( -- where a text comes from
  id    bigint generated always as identity primary key,
  code  text not null unique,
  kind  text not null,
  title text not null,
  url   text not null
);

-- ---------------------------------------------------------------- lists

-- Lists, so that "mg" and "MG" cannot be two units and a label is not missed because of the spelling.
create table drugref.strength_unit (code text primary key);
create table drugref.unit_name (name text primary key, sort int not null default 0); -- a shop may still type its own

-- Where a drug works. A warning about tablets does not belong to a cream, but it does to a patch.
create function drugref.areas_ok(areas text[]) returns boolean language sql immutable strict
  return cardinality(areas) > 0 and areas <@ '{systemic,local,eye,nasal,inhaled,mouth}';
create table drugref.dosage_form (
  code    text primary key check (code = lower(code)),
  name_th text not null,
  route   text not null check (route in ('oral', 'oromucosal', 'topical', 'eye', 'ear', 'nasal', 'inhaled', 'vaginal', 'rectal', 'injection', 'other')), -- the usual one
  area    text not null check (drugref.areas_ok(array[area]))
);

create table drugref.item_category (
  id      bigint generated always as identity primary key,
  kind    text not null check (kind in ('drug', 'herbal', 'medical_supply', 'supplement', 'food', 'cosmetic', 'household', 'other')),
  code    text not null unique,
  name_th text not null,
  unique (kind, id)
);

-- ---------------------------------------------------------------- ingredients (ADR 0025)

create table drugref.ingredient (
  id                bigint generated always as identity primary key,
  code              text not null unique, -- ING-00042, for ever
  name_en           text not null,
  name_th           text,
  is_group          boolean not null default false, -- insulin: two kinds at once are not the same drug twice
  warning_sources   int check (warning_sources >= 0), -- documents that were read for warnings. Null or 0: "ตรวจไม่ได้"
  merged_into_id    bigint references drugref.ingredient, -- always the main one, never a chain
  merged_release_id bigint references drugref.release,
  check (merged_into_id <> id),
  check (num_nonnulls(merged_into_id, merged_release_id) in (0, 2))
);
create unique index ingredient_name on drugref.ingredient (lower(name_en));
create index on drugref.ingredient (merged_into_id);
-- Warnings are looked for one step away, so a chain would lose them.
-- +goose StatementBegin
create function drugref.no_chain() returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (select from drugref.ingredient i where i.id = new.merged_into_id and i.merged_into_id is not null) then
    raise exception 'merge into the main ingredient, not into one that was merged itself';
  end if;
  update drugref.ingredient set merged_into_id = new.merged_into_id, merged_release_id = new.merged_release_id where merged_into_id = new.id;
  return null;
end $$;
-- +goose StatementEnd
create trigger no_chain after insert or update of merged_into_id on drugref.ingredient for each row when (new.merged_into_id is not null) execute function drugref.no_chain();
-- An ingredient that was merged counts as its main one, everywhere.
create view drugref.ingredient_main with (security_invoker = true) as
  select i.id, m.id as main_id, m.code from drugref.ingredient i join drugref.ingredient m on m.id = coalesce(i.merged_into_id, i.id);

-- A formula is every ingredient with its strength, the form and the route, as text:
-- "tablet|oral|ING-00001:10mg+ING-00002:5mg". A label hangs on it, so one label serves every brand, the label of
-- one drug never fits a mixture, and "take by mouth" never fits a vaginal tablet. 0.5 g is 500 mg, and 5 mg in 5 mL is 1mg/mL.
-- Takes [[code, strength, unit, per, per unit]]. Null when anything is not known.
create function drugref.formula(form text, route text, complete boolean, kit boolean, parts jsonb) returns text language sql immutable
  return (select case when form <> '' and route <> 'other' and complete and not kit and count(*) > 0 and count(*) = count(txt) then lower(form) || '|' || route || '|' || string_agg(txt, '+' order by txt collate "C") end from (
    select (p ->> 0) || ':' || trim_scale(round((p ->> 1)::numeric * case p ->> 2 when 'g' then 1000 when 'mcg' then 0.001 else 1 end
        / case when p ->> 3 is null and p ->> 4 is null then 1 else (p ->> 3)::numeric * case p ->> 4 when 'L' then 1000 else 1 end end, 9)) || case when p ->> 2 in ('g', 'mcg') then 'mg' else p ->> 2 end
      || case when p ->> 3 is null and p ->> 4 is null then '' else '/' || case p ->> 4 when 'L' then 'mL' else p ->> 4 end end as txt from jsonb_array_elements(parts) p) x);
-- The same without the strengths: "tablet|oral|ING-00001+ING-00002".
create function drugref.without_strength(formula text) returns text language sql immutable strict
  return (select split_part(formula, '|', 1) || '|' || split_part(formula, '|', 2) || '|' || string_agg(split_part(p, ':', 1), '+' order by split_part(p, ':', 1) collate "C") from unnest(string_to_array(split_part(formula, '|', 3), '+')) p);
-- With the main ingredients. Null when one of them is not in the register: a part that is left out would be another drug.
create function drugref.main_formula(formula text) returns text language sql stable strict
  return (select case when count(*) = count(m.code) then split_part(formula, '|', 1) || '|' || split_part(formula, '|', 2) || '|' || string_agg(m.code || substr(p, length(split_part(p, ':', 1)) + 1), '+' order by (m.code || substr(p, length(split_part(p, ':', 1)) + 1)) collate "C") end
    from unnest(string_to_array(split_part(formula, '|', 3), '+')) p left join drugref.ingredient i on i.code = split_part(p, ':', 1) left join drugref.ingredient_main m on m.id = i.id);

-- ---------------------------------------------------------------- content and its revisions

-- Everything that a pharmacist decides on is one content: one phrase, one label, one warning, one interaction.
create table drugref.content (
  id                  bigint generated always as identity primary key,
  code                text not null unique, -- PHR-00001, LBL-00001, WRN-00001, INT-00001, LGL-00001
  kind                text not null check (kind in ('phrase', 'label', 'warning', 'interaction', 'legal_class')),
  withdrawn_at        timestamptz, -- it never comes back: that would be a new code
  withdrawn_reason    text check (withdrawn_reason ~ '\S'),
  current_revision_id bigint,
  check (num_nonnulls(withdrawn_at, withdrawn_reason) in (0, 2)),
  unique (id, kind)
);

-- A revision never changes. The tables below hold what it says, one table for each kind.
create table drugref.content_revision (
  id         bigint generated always as identity primary key,
  content_id bigint not null,
  kind       text not null,
  release_id bigint references drugref.release,
  source     text not null,
  note_th    text, -- what the writer was not sure about, for the pharmacist to read
  created_at timestamptz not null default now(),
  foreign key (content_id, kind) references drugref.content (id, kind),
  constraint from_release check (release_id is not null),
  unique (content_id, id),
  unique (id, kind)
);
alter table drugref.content add foreign key (id, current_revision_id) references drugref.content_revision (content_id, id) deferrable initially deferred;
create index on drugref.content (current_revision_id);

-- What a release did to a content, and why when it is urgent. A shop that skips releases still sees all of them.
create table drugref.content_change (
  content_id    bigint not null references drugref.content,
  release_id    bigint not null references drugref.release,
  change        text not null check (change in ('new', 'text', 'translation', 'source', 'withdrawn')),
  urgent_reason text check (urgent_reason ~ '\S'), -- null: not urgent
  primary key (content_id, release_id)
);

create table drugref.revision_document (
  revision_id     bigint not null references drugref.content_revision,
  ingredient_a_id bigint references drugref.ingredient, -- of a warning: this one. Null: the document is about all of it
  ingredient_b_id bigint references drugref.ingredient, -- of an interaction: this pair
  position        int not null,
  document_id     bigint not null references drugref.document,
  section         text,
  unique nulls not distinct (revision_id, ingredient_a_id, ingredient_b_id, position)
);

-- ---------------------------------------------------------------- phrases and their translations

-- The marks for numbers in a text, such as {n}, each once and in a fixed order.
create function drugref.marks(txt text) returns text[] language sql immutable strict
  return coalesce((select array_agg(distinct m[1] order by m[1]) from regexp_matches(txt, '\{([a-z_]+)\}', 'g') m), '{}');
-- The marks, and the numbers written in the text itself: in the digits of any language here, fractions too. A comma
-- before three digits is for thousands (1,000), any other one is a decimal point (1,5). A number written as a word is not seen.
create function drugref.numbers(txt text) returns text[] language sql immutable strict
  return coalesce((select array_agg(x order by x collate "C") from regexp_matches(translate(txt, '๐๑๒๓๔๕๖๗๘๙٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹၀၁၂၃၄၅၆၇၈၉០១២៣៤៥៦៧៨៩໐໑໒໓໔໕໖໗໘໙०१२३४५६७८९০১২৩৪৫৬৭৮৯０１２３４５６７８９', repeat('0123456789', 9)), '(\{[a-z_]+\}|[0-9]+(?:[.,/][0-9]+)*|[¼-¾⅐-⅞])', 'g') m
    cross join lateral (select replace(case when m[1] ~ '^[1-9][0-9]{0,2}(,[0-9]{3})+$' then replace(m[1], ',', '') else m[1] end, ',', '.') as x) y), '{}');
-- The numbers of a line: text, never empty. "1", "1.5", "½", "1-2".
create function drugref.values_ok(numbers jsonb) returns boolean language sql immutable strict
  return jsonb_typeof(numbers) = 'object' and not exists (select from jsonb_each(case when jsonb_typeof(numbers) = 'object' then numbers else '{}' end) e
    where jsonb_typeof(e.value) <> 'string' or (e.value #>> '{}') !~ '^[0-9¼-¾⅐-⅞]+([./–-][0-9¼-¾⅐-⅞]+)*$');
-- No braces but those of a mark: {N} would be printed as it is.
create function drugref.marks_ok(txt text) returns boolean language sql immutable strict
  return regexp_replace(txt, '\{[a-z_]+\}', '', 'g') !~ '[{}]';

create table drugref.phrase (
  revision_id bigint primary key,
  kind        text not null default 'phrase' check (kind = 'phrase'),
  part        text not null check (part in ('indication', 'usage', 'time', 'advice', 'warning', 'storage', 'notice', 'heading', 'unit')), -- heading: "ชื่อผู้ป่วย" above a box
  text_th     text not null check (drugref.marks_ok(text_th)), -- "ครั้งละ {n} เม็ด". The number is in label_line, once for every language
  foreign key (revision_id, kind) references drugref.content_revision (id, kind)
);

create table drugref.language (
  code        text primary key, -- BCP 47: en, my, ar
  name_th     text not null,
  name_native text not null, -- for the person who chooses it
  direction   text not null check (direction in ('ltr', 'rtl'))
);

-- A translation belongs to one revision of the Thai text. When the Thai text changes, it is not used any
-- more. It may be printed before anybody checked it, and the label says so (ADR 0020).
create table drugref.phrase_translation (
  id          bigint generated always as identity primary key,
  revision_id bigint not null references drugref.phrase,
  lang        text not null references drugref.language,
  translated  text not null check (drugref.marks_ok(translated) and translated ~ '\S'),
  question_th text, -- what the translator could not decide. Null: nothing
  release_id  bigint references drugref.release,
  constraint one_translation unique (revision_id, lang)
);
-- +goose StatementBegin
create function drugref.same_numbers() returns trigger language plpgsql set search_path = '' as $$
begin
  -- "each time" and "a day" are written with a 1 in Korean and Japanese: 1회 {n}정, 1日{n}回. Only there, and only first.
  if drugref.numbers(case when new.lang in ('ko', 'ja') then regexp_replace(new.translated, '^1(회|일|回|日)(?=[^0-9]*\{)', '') else new.translated end) is distinct from (select drugref.numbers(p.text_th) from drugref.phrase p where p.revision_id = new.revision_id) then
    raise exception 'a translation has the same numbers as the Thai phrase';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger same_numbers before insert or update on drugref.phrase_translation for each row execute function drugref.same_numbers();

-- ---------------------------------------------------------------- labels

create table drugref.legal_class (
  code    text primary key,
  name_th text not null,
  rank    int not null -- the strictest one of a mixture counts. Two may be equally strict
);

create table drugref.label (
  revision_id    bigint primary key,
  kind           text not null default 'label' check (kind = 'label'),
  name_th        text not null, -- how the pharmacist tells the labels apart: the drug, its form and strengths as they were written
  form_th        text not null,
  strength_th    text not null,
  drug_group_th  text,
  -- Whose dose the lines give. The full text may have another dose for another age, so the screen shows this beside
  -- the label, and warns when the patient does not fit or the age is not known.
  audience       text not null check (audience in ('any', 'adult', 'child')), -- whose dose, and whom it is for. any: the text does not say, or it is for all from min_age_months. adult: also when it says "not for children". A child is outside it, even when min_age_months is null
  min_age_months int check (min_age_months > 0), -- from this age: of the dose, or the text says that it must not or should not be used below. Null: it names no number
  max_age_months int check (max_age_months > 0), -- younger than this
  has_unsourced  boolean not null, -- the writer added words that no document says. The note of the revision tells which
  dose_source    text not null check (dose_source in ('document', 'prescriber', 'registered_label')), -- not document: no line for the dose, and whoever dispenses fills it in
  -- for the pharmacist and the patient to read on the screen. What is printed is in label_line
  used_for_th    text,
  how_to_use_th  text,
  warnings_th    text,
  notice_th      text, -- the announcement that asks for a warning on the label
  legal_class    text references drugref.legal_class, -- a draft too
  legal_basis_th text,
  check (min_age_months < max_age_months),
  foreign key (revision_id, kind) references drugref.content_revision (id, kind)
);

-- The drugs that a label is for: the whole of drugref.formula, never one part of it. Or without the strengths, when
-- the text names none: then nothing chooses it by itself, and the pharmacist picks it (docs/design/02 section 7).
create table drugref.label_target (
  revision_id bigint not null references drugref.label,
  formula     text not null,
  primary key (revision_id, formula)
);
create index on drugref.label_target (formula);
-- +goose StatementBegin
create function drugref.formula_known() returns trigger language plpgsql set search_path = '' as $$
begin
  if drugref.main_formula(new.formula) is null or split_part(new.formula, '|', 4) <> '' or not exists (select from drugref.dosage_form f where f.code = split_part(new.formula, '|', 1))
      or split_part(new.formula, '|', 2) not in ('oral', 'oromucosal', 'topical', 'eye', 'ear', 'nasal', 'inhaled', 'vaginal', 'rectal', 'injection')
      or split_part(new.formula, '|', 3) is distinct from (select string_agg(p, '+' order by p collate "C") from unnest(string_to_array(split_part(new.formula, '|', 3), '+')) p) then
    raise exception 'not a formula of known ingredients, form and route: %', new.formula;
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger formula_known before insert or update on drugref.label_target for each row execute function drugref.formula_known();

create table drugref.label_line (
  revision_id        bigint not null references drugref.label,
  position           int not null,
  field              text not null check (field in ('used_for', 'dose', 'frequency', 'meal', 'warning')),
  phrase_revision_id bigint references drugref.phrase, -- it has translations
  numbers            jsonb not null default '{}' check (drugref.values_ok(numbers)), -- {"n": "1"}: text, so a half stays as it was written
  text_th            text check (text_th ~ '\S' and text_th !~ '[{}]'), -- or words of its own, in Thai only
  primary key (revision_id, position),
  check (num_nonnulls(phrase_revision_id, text_th) = 1),
  check (text_th is null or numbers = '{}')
);
create index on drugref.label_line (phrase_revision_id);
-- A label is accepted as a whole, so a line names one revision of the phrase. When the phrase changes, the label
-- prints the same words until there is a new revision of the label.
-- +goose StatementBegin
create function drugref.line_fits() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.phrase_revision_id is not null and (select drugref.marks(p.text_th) from drugref.phrase p where p.revision_id = new.phrase_revision_id)
      is distinct from (select coalesce(array_agg(k order by k), '{}') from jsonb_object_keys(new.numbers) k) then
    raise exception 'the numbers do not fit the phrase';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger line_fits before insert or update on drugref.label_line for each row execute function drugref.line_fits();

-- ---------------------------------------------------------------- warnings and interactions

-- What a warning is about. customer_condition uses the same codes.
create table drugref.warning_topic (
  code    text primary key,
  name_th text not null unique,
  kind    text not null check (kind in ('state', 'age', 'disease', 'allergy', 'gene', 'general')), -- general: for everybody
  unique (code, kind)
);

create table drugref.warning (
  revision_id    bigint primary key,
  kind           text not null default 'warning' check (kind = 'warning'),
  topic          text not null,
  topic_kind     text not null,
  drug_group_th  text not null, -- what the ingredients have in common
  min_age_months int check (min_age_months > 0), -- from this age on
  max_age_months int check (max_age_months > 0), -- and below this one
  trimesters     int[] check (trimesters <@ '{1,2,3}' and cardinality(trimesters) > 0), -- null: all of them
  fertile        boolean not null default false, -- also for those who may become pregnant
  severity       text not null check (severity in ('stop', 'avoid', 'caution', 'inform')),
  message_th     text not null,
  advice_th      text not null,
  foreign key (revision_id, kind) references drugref.content_revision (id, kind),
  foreign key (topic, topic_kind) references drugref.warning_topic (code, kind),
  check (min_age_months < max_age_months),
  check ((topic_kind = 'age') = (num_nonnulls(min_age_months, max_age_months) > 0)),
  check (topic_kind = 'state' or (trimesters is null and not fertile))
);
create table drugref.warning_ingredient (
  revision_id     bigint not null references drugref.warning,
  ingredient_id   bigint not null references drugref.ingredient,
  areas           text[] not null check (drugref.areas_ok(areas)),
  named_in_source boolean not null, -- false: the documents are about another drug of the group
  primary key (revision_id, ingredient_id)
);
create index on drugref.warning_ingredient (ingredient_id);

-- The documents or a label of an ingredient speak about this topic, but no warning was written yet, or none for one of its forms. The screen says so, or
-- "nothing was found" would be read as "there is nothing". What the label of a combination says is here for every drug in it, for the label does not
-- say which one it is about: "not all is checked" too often is better than "nothing found" once. Unless one of them has a warning or is here already:
-- then the combination is covered.
create table drugref.warning_gap (
  ingredient_id bigint not null references drugref.ingredient,
  topic         text not null references drugref.warning_topic,
  primary key (ingredient_id, topic)
);

create table drugref.interaction (
  revision_id   bigint primary key,
  kind          text not null default 'interaction' check (kind = 'interaction'),
  drugs_a_th    text not null,
  drugs_b_th    text not null,
  severity      text not null check (severity in ('stop', 'avoid', 'caution', 'separate', 'inform')), -- separate: hours apart
  effect_th     text not null,
  management_th text not null,
  foreign key (revision_id, kind) references drugref.content_revision (id, kind)
);
-- Every pair by name, not a group: the pharmacist accepts exactly these, and a new pair waits (02 section 7).
create table drugref.interaction_pair (
  revision_id     bigint not null references drugref.interaction,
  ingredient_a_id bigint not null references drugref.ingredient,
  ingredient_b_id bigint not null references drugref.ingredient,
  areas_a         text[] not null check (drugref.areas_ok(areas_a)),
  areas_b         text[] not null check (drugref.areas_ok(areas_b)),
  applies_th      text, -- the same in words: "ชนิดกินหรือฉีด"
  named_in_source boolean not null, -- false: the documents name the group only, or are about another drug of it
  severity        text check (severity in ('stop', 'avoid', 'caution', 'separate', 'inform')), -- null, here and below: as in the interaction
  effect_th       text,
  management_th   text,
  primary key (revision_id, ingredient_a_id, ingredient_b_id),
  check (ingredient_a_id < ingredient_b_id)
);
create index on drugref.interaction_pair (ingredient_a_id, ingredient_b_id);
create index on drugref.interaction_pair (ingredient_b_id);

-- What is said of the ingredient together with something, and is not, or not all, in interaction_pair. The screen shows the sentence and says that not all
-- is checked. It is one of two: a label forbids it with a group whose drugs are not all known here, or with a drug that the register does not have, and
-- then it is for every drug in the label, as with warning_gap. Or an interaction names a group or a drug, and no document gives that pair: then the
-- sentence is "drugs_a กับ drugs_b: effect" of that interaction. "Should not" and "with care" on a label are not here.
create table drugref.interaction_gap (
  ingredient_id bigint not null references drugref.ingredient,
  said_th       text not null,
  primary key (ingredient_id, said_th)
);

-- ---------------------------------------------------------------- drafts of the legal class

-- One number of an announcement: D30 is (30) of the dangerous drugs.
create table drugref.legal_item (
  code        text primary key,
  legal_class text references drugref.legal_class, -- null: something in the mixture that decides nothing
  source_th   text not null,
  meaning_th  text not null,
  document_id bigint references drugref.document
);
-- Ingredient and how it is used. The pharmacist confirms the class on the product, and that one counts.
create table drugref.legal_rule (
  revision_id   bigint primary key,
  kind          text not null default 'legal_class' check (kind = 'legal_class'),
  ingredient_id bigint not null references drugref.ingredient,
  channels      text[] check (cardinality(channels) > 0 and channels <@ '{systemic,injection,local,eye,nasal,inhaled,mouth,vaginal,rectal,unknown}'), -- null: all of them
  legal_item    text not null references drugref.legal_item,
  certain       boolean not null, -- false: look at the registration
  foreign key (revision_id, kind) references drugref.content_revision (id, kind)
);
create index on drugref.legal_rule (ingredient_id);
-- By strength or mixture, in words. A person reads it: nothing works it out.
create table drugref.legal_exception (
  code         text primary key,
  items        text[] not null,
  condition_th text not null,
  result_th    text not null,
  note_th      text
);

grant select on all tables in schema drugref to pharmaflow_app;

-- +goose Down
drop table drugref.legal_exception, drugref.legal_rule, drugref.legal_item, drugref.interaction_gap, drugref.interaction_pair, drugref.interaction, drugref.warning_gap, drugref.warning_ingredient, drugref.warning,
  drugref.warning_topic, drugref.label_line, drugref.label_target, drugref.label, drugref.legal_class, drugref.phrase_translation, drugref.language, drugref.phrase, drugref.revision_document,
  drugref.content_change, drugref.content_revision, drugref.content cascade;
drop function drugref.main_formula(text);
drop view drugref.ingredient_main;
drop table drugref.ingredient, drugref.item_category, drugref.dosage_form, drugref.unit_name, drugref.strength_unit, drugref.document, drugref.release;
drop function drugref.no_chain(), drugref.formula_known(), drugref.line_fits(), drugref.same_numbers(), drugref.marks_ok(text), drugref.values_ok(jsonb), drugref.numbers(text), drugref.marks(text),
  drugref.without_strength(text), drugref.formula(text, text, boolean, boolean, jsonb), drugref.areas_ok(text[]);
