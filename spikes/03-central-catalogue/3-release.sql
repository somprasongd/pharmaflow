-- Spike 03, part 3: how a migration brings a new release of the central data: items, barcodes, labels, translations,
-- warnings and interactions. The data is kept in a private repository. The tool there compares it with the
-- release before and writes a migration that fills incoming with only what differs, and then calls apply_release.

create table drugref.incoming (
  kind text not null check (kind in ('ingredient', 'item', 'phrase', 'label', 'warning', 'interaction')),
  code text not null,
  body jsonb not null,
  primary key (kind, code)
);
create table drugref.incoming_item (
  code       text primary key,
  item_id    bigint not null,
  body       jsonb not null,
  parts      jsonb not null,
  old_id     bigint,
  same_drug  boolean,
  same_text  boolean
);

-- +goose StatementBegin
create function drugref.apply_release(new_version int, file_sha256 text) returns void language plpgsql set search_path = '' as $$
declare
  last int := (select coalesce(max(version), 0) from drugref.release);
  rel  bigint;
  c    record;
  cid  bigint;
  cur  bigint;
  rev  bigint;
begin
  if new_version <> last + 1 then
    raise exception 'release % does not follow release %', new_version, last;
  end if;
  insert into drugref.release (version, sha256) values (new_version, file_sha256) returning id into rel;

  -- Ingredients. A name never changes, so only new ones and new aliases come.
  insert into drugref.ingredient (code, name_en, name_th) select n.code, body ->> 'name_en', body ->> 'name_th' from drugref.incoming n where kind = 'ingredient' order by n.code
    on conflict (code) do update set name_th = excluded.name_th;
  insert into drugref.ingredient_alias (ingredient_id, name) select i.id, a from drugref.incoming n join drugref.ingredient i on i.code = n.code
    cross join lateral jsonb_array_elements_text(n.body -> 'aliases') a where n.kind = 'ingredient' on conflict (lower(name)) do nothing;

  -- Items, their units and barcodes. Units are only added: a product may have copied any of them.
  insert into drugref.item (code, kind) select n.code, body ->> 'kind' from drugref.incoming n where kind = 'item' order by n.code on conflict (code) do nothing;
  insert into drugref.incoming_item
    select n.code, i.id, n.body, n.body -> 'ingredients', v.id, null,
      (v.trade_name, v.name_th, v.manufacturer, v.registration_no) is not distinct from (n.body ->> 'trade_name', n.body ->> 'name_th', n.body ->> 'manufacturer', n.body ->> 'registration_no')
    from drugref.incoming n join drugref.item i on i.code = n.code left join drugref.item_revision v on v.id = i.current_revision_id where n.kind = 'item';
  -- analyze only what is joined on: sorting thousands of Thai names takes ten seconds. Without it PostgreSQL
  -- plans for a table that was empty a moment ago, and takes over a minute.
  analyze drugref.incoming_item (code, item_id, old_id);
  analyze drugref.item (id);
  insert into drugref.item_unit (item_id, name, factor, is_base) select item_id, body ->> 'base_unit', 1, true from drugref.incoming_item where old_id is null;
  insert into drugref.item_unit (item_id, name, factor) select item_id, u ->> 0, (u ->> 1)::int from drugref.incoming_item cross join lateral jsonb_array_elements(body -> 'units') u
    on conflict (item_id, name, factor) do nothing;
  insert into drugref.item_barcode (item_unit_id, barcode, source, withdrawn_reason)
    select u.id, b ->> 0, b ->> 3, b ->> 4 from drugref.incoming_item n cross join lateral jsonb_array_elements(n.body -> 'barcodes') b
    join drugref.item_unit u on u.item_id = n.item_id and u.name = b ->> 1 and u.factor = (b ->> 2)::int
    on conflict (barcode) do update set withdrawn_reason = excluded.withdrawn_reason;

  -- The same ingredients with the same strengths, in any order, are the same drug.
  update drugref.incoming_item n set same_drug = (v.strength_text, v.dosage_form, v.content_amount, v.content_unit, v.is_kit, v.has_ingredient)
      is not distinct from (n.body ->> 'strength', n.body ->> 'form', (n.body ->> 'amount')::numeric, n.body ->> 'amount_unit', (n.body ->> 'is_kit')::boolean, (n.body ->> 'has_ingredient')::boolean)
      and (select array_agg(p::text order by p::text) from jsonb_array_elements(n.parts) p) is not distinct from
        (select array_agg(p::text order by p::text) from (select jsonb_build_array(i.code, trim_scale(g.strength)::text, g.strength_unit, trim_scale(g.per_amount)::text, g.per_unit) as p
          from drugref.item_ingredient g join drugref.ingredient i on i.id = g.ingredient_id where g.item_revision_id = v.id) x)
    from drugref.item_revision v where v.id = n.old_id;

  -- One new revision for each item, with what kind of change it is. An item that only got a unit or a barcode gets none.
  insert into drugref.item_revision (item_id, no, release_id, change, trade_name, name_th, generic_name, strength_text, dosage_form, content_amount, content_unit, manufacturer, registration_no, is_kit, has_ingredient, formula)
    select n.item_id, coalesce(v.no, 0) + 1, rel, case when old_id is null then 'new' when same_drug then 'text' else 'drug' end, body ->> 'trade_name', body ->> 'name_th', g.names,
      body ->> 'strength', body ->> 'form', (body ->> 'amount')::numeric, body ->> 'amount_unit', body ->> 'manufacturer', body ->> 'registration_no', (body ->> 'is_kit')::boolean, (body ->> 'has_ingredient')::boolean,
      case when not (body ->> 'is_kit')::boolean then drugref.formula(body ->> 'form', parts) end
    from drugref.incoming_item n left join drugref.item_revision v on v.id = n.old_id
    left join (select x.item_id, string_agg(i.name_en, ' + ' order by k) as names from drugref.incoming_item x cross join lateral jsonb_array_elements(x.parts) with ordinality p(p, k)
      join drugref.ingredient i on i.code = p.p ->> 0 group by x.item_id) g on g.item_id = n.item_id
    where old_id is null or not (same_drug and same_text) order by n.item_id;
  analyze drugref.item_revision (id, item_id, release_id);
  if exists (select from drugref.item_revision r join drugref.incoming_item n using (item_id) where r.release_id = rel and r.formula is distinct from n.body ->> 'formula') then
    raise exception 'the tool and the database make different formulas';
  end if;
  insert into drugref.item_ingredient (item_revision_id, position, ingredient_id, strength, strength_unit, per_amount, per_unit)
    select r.id, k, i.id, (p ->> 1)::numeric, p ->> 2, (p ->> 3)::numeric, p ->> 4 from drugref.item_revision r join drugref.incoming_item n using (item_id)
    cross join lateral jsonb_array_elements(n.parts) with ordinality x(p, k) left join drugref.ingredient i on i.code = p ->> 0 where r.release_id = rel;
  insert into drugref.item_change (release_id, item_id, change, from_revision_id, to_revision_id)
    select rel, r.item_id, case r.change when 'new' then 'added' else r.change end, n.old_id, r.id from drugref.item_revision r join drugref.incoming_item n using (item_id) where r.release_id = rel;
  update drugref.item i set current_revision_id = r.id from drugref.item_revision r where r.item_id = i.id and r.release_id = rel;

  -- Ended items stay, and so do the products copied from them.
  insert into drugref.item_change (release_id, item_id, change) select rel, i.id, case body ->> 'status' when 'active' then 'back' else 'ended' end
    from drugref.incoming_item n join drugref.item i on i.id = n.item_id where i.status <> body ->> 'status';
  update drugref.item i set status = body ->> 'status', replaced_by_id = (select o.id from drugref.item o where o.code = body ->> 'replaced_by')
    from drugref.incoming_item n where i.id = n.item_id and (i.status <> body ->> 'status' or body ->> 'replaced_by' is not null or i.replaced_by_id is not null);

  -- What a pharmacist decides on. Phrases first, because labels and warnings point to them.
  for c in select n.kind, n.code, n.body as b from drugref.incoming n where n.kind in ('phrase', 'label', 'warning', 'interaction') order by array_position(array['phrase', 'label', 'warning', 'interaction'], n.kind), n.code loop
    insert into drugref.content (code, kind, origin) values (c.code, c.kind, 'project') on conflict (code) do update set code = excluded.code returning id, current_revision_id into cid, cur;
    update drugref.content set withdrawn_reason = c.b ->> 'withdrawn_reason', withdrawn_at = case when c.b ->> 'withdrawn_reason' is not null then coalesce(withdrawn_at, now()) end where id = cid;
    rev := null;
    if c.kind = 'phrase' then -- a new or corrected translation does not ask the pharmacist about the Thai text again
      select revision_id into rev from drugref.phrase where revision_id = cur and (part, text_th) = (c.b ->> 'part', c.b ->> 'text_th');
    end if;
    if rev is null then
      insert into drugref.content_revision (content_id, kind, release_id, urgent, source) values (cid, c.kind, rel, (c.b ->> 'urgent')::boolean, c.b ->> 'source') returning id into rev;
      if c.kind = 'phrase' then
        insert into drugref.phrase (revision_id, part, text_th) values (rev, c.b ->> 'part', c.b ->> 'text_th');
      elsif c.kind = 'label' then
        insert into drugref.label (revision_id, formula, audience, purpose_th) values (rev, c.b ->> 'formula', c.b ->> 'audience', c.b ->> 'purpose_th');
        insert into drugref.label_line (revision_id, position, phrase_id, numbers) select rev, (l ->> 0)::int, (select id from drugref.content where code = l ->> 1), l -> 2 from jsonb_array_elements(c.b -> 'lines') l;
      elsif c.kind = 'warning' then
        insert into drugref.warning (revision_id, condition, disease_code, min_value, max_value, route, severity, message_th, advice_th, phrase_id)
          values (rev, c.b ->> 'condition', c.b ->> 'disease_code', (c.b ->> 'min_value')::numeric, (c.b ->> 'max_value')::numeric, c.b ->> 'route', c.b ->> 'severity', c.b ->> 'message_th', c.b ->> 'advice_th',
            (select id from drugref.content where code = c.b ->> 'phrase_id'));
        insert into drugref.warning_ingredient select rev, (select id from drugref.ingredient where code = w) from jsonb_array_elements_text(c.b -> 'ingredients') w;
      else
        insert into drugref.interaction (revision_id, severity, route, effect_th, management_th) values (rev, c.b ->> 'severity', c.b ->> 'route', c.b ->> 'effect_th', c.b ->> 'management_th');
        insert into drugref.interaction_pair select rev, least(a.id, b.id), greatest(a.id, b.id) from jsonb_array_elements(c.b -> 'pairs') p
          left join drugref.ingredient a on a.code = p ->> 0 left join drugref.ingredient b on b.code = p ->> 1;
      end if;
      update drugref.content set current_revision_id = rev where id = cid;
    end if;
    if c.kind = 'phrase' then
      delete from drugref.phrase_translation t where t.revision_id = rev and t.legal_entity_id is null and t.lang not in (select x ->> 0 from jsonb_array_elements(c.b -> 'translations') x);
      insert into drugref.phrase_translation (revision_id, lang, text, release_id, reviewed_by, reviewed_at)
        select rev, x ->> 0, x ->> 1, rel, x ->> 2, (x ->> 3)::date from jsonb_array_elements(c.b -> 'translations') x
        on conflict (revision_id, lang, legal_entity_id) do update set text = excluded.text, release_id = excluded.release_id, reviewed_by = excluded.reviewed_by, reviewed_at = excluded.reviewed_at;
    end if;
  end loop;

  delete from drugref.incoming;
  delete from drugref.incoming_item;
end $$;
-- +goose StatementEnd
