-- name: FindIngredients :many
-- By the number of a row, or by the number of the register that is the same in every shop.
select i.id, m.main_id, i.code, i.name_en, v.applied_at as merged_at from drugref.ingredient i join drugref.ingredient_main m on m.id = i.id left join drugref.release v on v.id = i.merged_release_id
where i.id = any (sqlc.arg(ids)::bigint[]) or i.code = any (sqlc.arg(codes)::text[]);

-- name: ListCodes :many
-- In the order to show them. No name in Thai: an empty text.
select 'form'::text as list, f.code, f.name_th::text as name_th, 0 as sort from drugref.dosage_form f
union all select 'unit', u.code, '', 0 from drugref.strength_unit u
union all select 'class', c.code, c.name_th, c.rank from drugref.legal_class c order by 1, sort, name_th, code;

-- name: SearchIngredients :many
-- By a part of any name. One that was merged is found as its main one. found_as is empty when it was one of the two names.
with names as (
    select i.id, i.name_en as name from drugref.ingredient i
    union all select i.id, i.name_th from drugref.ingredient i where i.name_th is not null
    union all select a.ingredient_id, a.alias from drugref.ingredient_alias a),
  found as (
    select distinct on (g.id) g.id, g.code, g.name_en, g.name_th, n.name, n.id = g.id and n.name in (g.name_en, coalesce(g.name_th, '')) as is_own,
      starts_with(lower(n.name), lower(sqlc.arg(typed)::text)) as is_first
    from names n join drugref.ingredient_main m on m.id = n.id join drugref.ingredient g on g.id = m.main_id
    where strpos(lower(n.name), lower(sqlc.arg(typed)::text)) > 0
    order by g.id, is_own desc, is_first desc, n.name)
select f.code, f.name_en, f.name_th, case when f.is_own then '' else f.name end::text as found_as from found f
order by f.is_first desc, lower(f.name_en), f.id limit sqlc.arg(most)::integer;

-- name: ReadCondition :one
select g.condition_text from drugref.item i left join drugref.drug_registration g on g.id = i.registration_id where i.id = sqlc.arg(id);

-- name: IsDrug :one
-- Whether one of these is the whole name of a drug or an ingredient, or this is the number of a drug registration,
-- whatever the capitals and spaces, also when one or both have a strength at the end (drugref.name_keys). It counts, because PostgreSQL would look for a first one without the indexes.
with typed as (select array_agg(k) as names, drugref.registration_key(sqlc.narg(registration_no)::text) as number from unnest(sqlc.arg(names)::text[]) n cross join lateral unnest(drugref.name_keys(n, null, null)) k)
select (select count(*) from drugref.drug_registration r where drugref.name_keys(r.trade_name, r.name_th, null) && (select t.names from typed t) or drugref.registration_key(r.registration_no) = (select t.number from typed t))
  + (select count(*) from drugref.item_revision v join drugref.item i on i.id = v.item_id where i.kind = 'drug'
    and (drugref.name_keys(v.trade_name, v.name_th, v.generic_name) && (select t.names from typed t) or drugref.registration_key(v.registration_no) = (select t.number from typed t)))
  + (select count(*) from drugref.ingredient g where drugref.name_keys(g.name_en, g.name_th, null) && (select t.names from typed t))
  + (select count(*) from drugref.ingredient_alias a where drugref.name_keys(a.alias, null, null) && (select t.names from typed t)) > 0;

-- name: FindNames :many
-- What has its whole name in this key, without spaces and dashes, also when that is without the strength at its end. It reads every name once, and looks through the whole key only for one that begins like some part of it. That keeps a long key quick: starts are all parts of it of three to five letters. "Is true" keeps the planner from joining them one by one. The names are those of drugref.name_key, as the search has them. What is in it and how strong it is are '' when they are not the same for all that go by the name. If their names are not, it gives what they go by, without a strength.
select k.key::text as key, coalesce(min(n.name) filter (where not n.is_trade), case when count(distinct n.name) = 1 then min(n.name) else min(left(n.called, length(n.called) - length(n.clean) + length(c.short))) end)::text as name, bool_and(n.is_trade)::boolean as is_trade_name,
  (case when count(distinct coalesce(n.ingredient, '')) = 1 then coalesce(min(n.ingredient), '') else '' end)::text as ingredient,
  (case when count(distinct coalesce(n.strength, '')) = 1 then coalesce(min(n.strength), '') else '' end)::text as strength_text
from (
  select v.trade_name as called, split_part(v.search_text, e'\n', 1) as clean, v.trade_name || coalesce(' (' || v.name_th || ')', '') as name, v.generic_name as ingredient, v.strength_text as strength, true as is_trade from drugref.item_revision v join drugref.item i on i.current_revision_id = v.id where i.kind = 'drug'
  union all select v.name_th, split_part(v.search_text, e'\n', 2), v.trade_name || coalesce(' (' || v.name_th || ')', ''), v.generic_name, v.strength_text, true from drugref.item_revision v join drugref.item i on i.current_revision_id = v.id where i.kind = 'drug'
  union all select distinct v.generic_name, split_part(v.search_text, e'\n', 3), v.generic_name, null, null, false from drugref.item_revision v join drugref.item i on i.current_revision_id = v.id where i.kind = 'drug'
  union all select g.name_en, drugref.name_key(g.name_en), g.name_en || coalesce(' (' || g.name_th || ')', ''), null, null, false from drugref.ingredient g
  union all select g.name_th, drugref.name_key(g.name_th), g.name_en || coalesce(' (' || g.name_th || ')', ''), null, null, false from drugref.ingredient g
  union all select a.alias, drugref.name_key(a.alias), a.alias, g.name_en, null, false from drugref.ingredient_alias a join drugref.ingredient g on g.id = a.ingredient_id) n
  cross join lateral (select unnest(array[n.clean, drugref.short_name(n.clean)]) as short) c
  cross join lateral (select translate(c.short, '๐๑๒๓๔๕๖๗๘๙ -‐–', '0123456789') as key) k
where length(k.key) > 2 and (left(k.key, 5) in (select unnest(sqlc.arg(starts)::text[]))) is true and strpos(sqlc.arg(within)::text, k.key) > 0 group by k.key;

-- name: CleanNames :many
select drugref.name_key(n.name)::text as clean, drugref.short_name(drugref.name_key(n.name))::text as short from unnest(sqlc.arg(names)::text[]) with ordinality n (name, place) order by n.place;

-- name: FindItems :many
-- The items to copy that have every one of these words somewhere in their names or ingredients, or whose registration
-- number is all that was typed. Those with a name that begins with it come first.
with word as materialized (select '%' || regexp_replace(drugref.name_key(w), '([\\%_])', '\\\1', 'g') || '%' as pattern from unnest(sqlc.arg(words)::text[]) w),
  called as materialized (
    select g.id, drugref.name_key(unnest(array[g.name_en, g.name_th])) as name from drugref.ingredient g
    union all select a.ingredient_id, drugref.name_key(a.alias) from drugref.ingredient_alias a),
  found as (
    select f.id from word cross join lateral (
      select v.id from drugref.item_revision v where v.search_text like word.pattern
      union select x.item_revision_id from called c join drugref.ingredient_main named on named.id = c.id join drugref.ingredient_main m on m.main_id = named.main_id
        join drugref.item_ingredient x on x.ingredient_id = m.id where c.name like word.pattern) f
    group by f.id having count(*) = cardinality(sqlc.arg(words)::text[])
    union select v.id from drugref.item_revision v where drugref.registration_key(v.registration_no) = drugref.registration_key(sqlc.arg(typed)::text))
select i.id from found join drugref.item i on i.current_revision_id = found.id join drugref.item_revision r on r.id = found.id
where i.level = 'product' and i.status = 'active'
order by not (starts_with(r.search_text, drugref.name_key(sqlc.arg(typed)::text)) or strpos(r.search_text, e'\n' || drugref.name_key(sqlc.arg(typed)::text)) > 0), r.search_text, i.id
limit sqlc.arg(most)::integer offset sqlc.arg(skip)::bigint;

-- name: ReadItems :many
-- As they are now. label_class: the strictest that the drafts of the labels for this formula and strength say, empty when none does. release: the newest, so nothing that changed before counts as new for a copy.
-- renamed: the labels that still name an ingredient that was merged into another. The formula of an item has the main ones.
with renamed as materialized (select t.revision_id, drugref.main_formula(t.formula) as formula from drugref.label_target t
  where regexp_split_to_array(t.formula, '[|:+]') && (select array_agg(g.code) from drugref.ingredient g where g.merged_into_id is not null))
select i.id, i.kind, i.status, r.id as revision_id, (select max(n.id) from drugref.release n)::bigint as release_id, coalesce(r.trade_name, '')::text as trade_name, r.name_th, r.generic_name, r.strength_text,
  r.dosage_form, r.route, r.is_kit, r.has_ingredient, r.ingredients_complete, r.manufacturer, r.registration_no, g.condition_text,
  c.code as registered_class, coalesce(l.code, '')::text as label_class, coalesce(l.rank > c.rank, false)::boolean as label_is_stricter
from drugref.item i join drugref.item_revision r on r.id = i.current_revision_id left join drugref.drug_registration g on g.id = i.registration_id
  left join drugref.legal_class c on c.code = g.legal_class and c.code <> 'unknown' -- "look at the registration" is no class
  left join lateral (select k.code, k.rank from drugref.item_formula f
    join lateral (select t.revision_id from drugref.label_target t where t.formula = f.formula union all select renamed.revision_id from renamed where renamed.formula = f.formula) t on true
    join drugref.content o on o.current_revision_id = t.revision_id and o.withdrawn_at is null
    join drugref.label b on b.revision_id = t.revision_id join drugref.legal_class k on k.code = b.legal_class and k.code <> 'unknown'
    where f.item_revision_id = r.id and i.kind = 'drug' order by k.rank desc, k.code limit 1) l on true
where i.id = any (sqlc.arg(ids)::bigint[]) and i.level = 'product';

-- name: ListItemIngredients :many
select x.item_revision_id, g.code, coalesce(trim_scale(x.strength)::text, '')::text as strength, x.strength_unit, coalesce(trim_scale(x.per_amount)::text, '')::text as per_amount, x.per_unit
from drugref.item_ingredient x join drugref.ingredient g on g.id = x.ingredient_id where x.item_revision_id = any (sqlc.arg(revisions)::bigint[]) order by x.item_revision_id, x.position;

-- name: ListItemUnits :many
select u.item_id, u.name, u.factor, u.is_base from drugref.item_unit u where u.item_id = any (sqlc.arg(ids)::bigint[]) and u.withdrawn_reason is null order by u.item_id, u.factor, u.id;

-- name: ListIngredientsForDevice :many
-- The whole register, the main ones first. has_sources: documents were read to find warnings about it.
select i.id, coalesce(i.merged_into_id, i.id)::bigint as main_id, i.name_en, i.name_th, i.is_group, (coalesce(i.warning_sources, 0) > 0)::boolean as has_sources,
  array(select a.alias from drugref.ingredient_alias a where a.ingredient_id = i.id order by a.alias collate "C")::text[] as aliases
from drugref.ingredient i order by i.merged_into_id is not null, i.id;

-- name: ListTopicsForDevice :many
-- What depends on who takes the drug, and not what is said to everybody.
select t.code, t.name_th, t.kind, array(select distinct m.main_id from drugref.warning_gap g join drugref.ingredient_main m on m.id = g.ingredient_id
  where g.topic = t.code order by 1)::bigint[] as gaps
from drugref.warning_topic t where t.kind <> 'general' order by t.kind, t.code collate "C";

-- name: ListWarningsForDevice :many
-- One row for each ingredient, by its main one.
select w.topic, c.code, w.drug_group_th, w.severity, w.message_th, w.advice_th, w.min_age_months, w.max_age_months, w.trimesters, w.fertile, m.main_id, array_agg(distinct a.area order by a.area)::text[] as areas, bool_or(i.named_in_source)::boolean as named_in_source
from drugref.warning w join drugref.content c on c.current_revision_id = w.revision_id and c.withdrawn_at is null
  join drugref.warning_ingredient i on i.revision_id = w.revision_id join drugref.ingredient_main m on m.id = i.ingredient_id cross join unnest(i.areas) a (area)
where w.topic_kind <> 'general' group by w.revision_id, c.code, m.main_id order by c.code collate "C", m.main_id;

-- name: ListInteractions :many
-- One row for the pairs of a rule that say all the same, by their main ones: main_a and main_b belong together, one by one. Two that were merged into one are no pair.
select c.code, i.severity, i.effect_th, i.management_th, p.areas_a, p.areas_b, p.applies_th, p.named_in_source, p.severity as own_severity, p.effect_th as own_effect,
  p.management_th as own_management, array_agg(a.main_id order by p.ingredient_a_id, p.ingredient_b_id)::bigint[] as main_a, array_agg(b.main_id order by p.ingredient_a_id, p.ingredient_b_id)::bigint[] as main_b
from drugref.interaction i join drugref.content c on c.current_revision_id = i.revision_id and c.withdrawn_at is null join drugref.interaction_pair p on p.revision_id = i.revision_id
  join drugref.ingredient_main a on a.id = p.ingredient_a_id join drugref.ingredient_main b on b.id = p.ingredient_b_id
where a.main_id <> b.main_id group by i.revision_id, c.code, p.areas_a, p.areas_b, p.applies_th, p.named_in_source, p.severity, p.effect_th, p.management_th
order by c.code collate "C", min(array[p.ingredient_a_id, p.ingredient_b_id]);

-- name: ListInteractionGaps :many
-- Nothing links a sentence to the interaction that it was made from but its words (00010). So one goes when those are of withdrawn ones only, and any other stays.
select g.said_th, array_agg(distinct m.main_id order by m.main_id)::bigint[] as main_ids from drugref.interaction_gap g join drugref.ingredient_main m on m.id = g.ingredient_id
where g.said_th not in (select i.drugs_a_th || ' กับ ' || i.drugs_b_th || ': ' || i.effect_th from drugref.interaction i join drugref.content_revision r on r.id = i.revision_id
  join drugref.content c on c.id = r.content_id group by 1 having bool_and(c.withdrawn_at is not null))
group by g.said_th order by g.said_th collate "C";

-- name: ListAreas :many
select f.code, f.route, f.area from drugref.dosage_form f;

-- name: ReadNewestRelease :one
select coalesce(max(v.version), 0)::integer from drugref.release v;

-- name: MatchLabels :many
-- The labels in use for the form, the route and all the ingredients of each drug: [[form, route, parts]], with the parts as drugref.formula takes them. n: which drug, from 1 on.
-- fit is about the strengths: 1 the same, 2 the label says none or the drug not every one, 3 they cannot be compared, such as 125mg with 25mg/mL, and 4 another one. Only 1 and 2
-- may be shown. Nothing is converted here: a unit that drugref.formula does not make the same is another unit.
with asked as materialized (select a.said, array_agg(a.n) as ns from jsonb_array_elements(sqlc.arg(drugs)::jsonb) with ordinality a (said, n) group by a.said),
  drug as materialized (
    select d.ns, lower(d.said ->> 0) || '|' || (d.said ->> 1) || '|' as place, array_agg(m.code order by m.code) as codes,
      drugref.main_formula(drugref.formula(d.said ->> 0, d.said ->> 1, true, false, d.said -> 2)) as formula,
      string_to_array(split_part(drugref.main_formula(drugref.formula(d.said ->> 0, d.said ->> 1, true, false, jsonb_agg(p.said) filter (where p.said ->> 1 is not null))), '|', 3), '+') as known
    from asked d cross join lateral jsonb_array_elements(d.said -> 2) p (said)
      left join drugref.ingredient i on i.code = p.said ->> 0 left join drugref.ingredient_main m on m.id = i.id group by d.ns, d.said),
  its as materialized (
    select c.code, f.formula, f.parts, split_part(f.formula, '|', 1) || '|' || split_part(f.formula, '|', 2) || '|' as place, array(select split_part(x, ':', 1) from unnest(f.parts) x order by 1) as codes
    from drugref.label_target t join drugref.content c on c.current_revision_id = t.revision_id and c.withdrawn_at is null
      cross join lateral (select m.formula, string_to_array(split_part(m.formula, '|', 3), '+') as parts from (select drugref.main_formula(t.formula) as formula offset 0) m) f
    where split_part(t.formula, '|', 1) || '|' || split_part(t.formula, '|', 2) || '|' in (select drug.place from drug) and regexp_split_to_array(t.formula, '[|:+]')
      && array(select i.code from drugref.ingredient_main m join drugref.ingredient i on i.id = m.id where m.code in (select unnest(drug.codes) from drug)))
select unnest(drug.ns)::bigint as n, its.code, min(case when its.formula = drug.formula then 1
    when strpos(its.formula, ':') = 0 or drug.formula is null and coalesce(drug.known <@ its.parts, true) then 2
    when exists (select from unnest(drug.known) k join unnest(its.parts) x on split_part(x, ':', 1) = split_part(k, ':', 1) and ltrim(split_part(x, ':', 2), '.0123456789') = ltrim(split_part(k, ':', 2), '.0123456789')
      where x <> k) then 4 else 3 end)::int as fit
from drug join its on its.place = drug.place and its.codes = drug.codes group by drug.ns, its.code order by n, fit, its.code collate "C";

-- name: ListLabels :many
-- All of those in use, or only those with one of these codes.
select l.revision_id, c.code, v.version, l.name_th, l.audience, l.min_age_months, l.max_age_months, l.dose_source, l.has_unsourced, r.note_th, l.used_for_th, l.how_to_use_th, l.warnings_th, l.notice_th
from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id and c.withdrawn_at is null
  join drugref.content_revision r on r.id = l.revision_id join drugref.release v on v.id = r.release_id
where sqlc.arg(is_all)::boolean or c.code = any (sqlc.arg(codes)::text[]) order by c.code collate "C";

-- name: ListLabelAims :many
-- The release and for whom each of these labels in use is, and a text which is another one when a release makes it a label for another drug, strength or age, and the same when only its words are new.
select c.code, v.version, l.name_th, l.audience, md5(jsonb_build_array(l.audience, l.min_age_months, l.max_age_months, l.strength_th, array(select t.formula from drugref.label_target t where t.revision_id = l.revision_id order by t.formula collate "C"))::text) as aim
from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id and c.withdrawn_at is null
  join drugref.content_revision r on r.id = l.revision_id join drugref.release v on v.id = r.release_id where c.code = any (sqlc.arg(codes)::text[]);

-- name: ListLabelLines :many
-- What is printed. The numbers of a phrase are apart from its text.
select n.revision_id, n.field, coalesce(n.text_th, p.text_th)::text as text_th, n.numbers, coalesce(c.code, '')::text as phrase
from drugref.label_line n left join drugref.phrase p on p.revision_id = n.phrase_revision_id left join drugref.content_revision r on r.id = p.revision_id left join drugref.content c on c.id = r.content_id
where n.revision_id = any (sqlc.arg(revisions)::bigint[]) order by n.revision_id, n.position;

-- name: ListPhrases :many
-- Those in use with one of these codes, and these revisions, in use or not.
select c.code, p.revision_id, p.text_th, (c.withdrawn_at is null)::boolean as is_in_use from drugref.phrase p join drugref.content_revision r on r.id = p.revision_id join drugref.content c on c.id = r.content_id
where p.revision_id = any (sqlc.arg(revisions)::bigint[]) or c.code = any (sqlc.arg(codes)::text[]) and c.current_revision_id = p.revision_id and c.withdrawn_at is null;

-- name: ListPhrasesToChoose :many
-- What a person may put on a label. A heading, a unit and a notice are not words of one drug.
select c.code, p.part, p.text_th from drugref.phrase p join drugref.content c on c.current_revision_id = p.revision_id
where c.withdrawn_at is null and p.part in ('indication', 'usage', 'time', 'warning', 'storage') order by c.code;

-- name: ListLabelSources :many
select s.revision_id, d.kind, d.title, d.url, s.section from drugref.revision_document s join drugref.document d on d.id = s.document_id
where s.revision_id = any (sqlc.arg(revisions)::bigint[]) order by s.revision_id, s.position;
