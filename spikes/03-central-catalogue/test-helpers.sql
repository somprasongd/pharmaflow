-- Every name, barcode and medical text here is made up. Barcodes start with 2, which GS1 leaves to shops.
create schema t;
create table t.result (n int generated always as identity, name text, ok boolean);
create function t.ok(name text, ok boolean) returns void language sql as 'insert into t.result (name, ok) values ($1, coalesce($2, false))';
create function t.refused(name text, statement text, says text) returns void language plpgsql as $$
begin
  begin
    execute statement;
    set constraints all immediate;
  exception when others then
    perform t.ok(name, sqlerrm ~ says);
    if sqlerrm !~ says then raise warning '%: %', name, sqlerrm; end if;
    return;
  end;
  perform t.ok(name, false);
end $$;
create function t.item(n int) returns bigint language sql return (select id from drugref.item where code = 'ITM-00000' || n);
create function t.cid(c text) returns bigint language sql return (select id from drugref.content where code = c);
create function t.ing(c text) returns bigint language sql return (select id from drugref.ingredient where code = c);
create function t.now() returns bigint language sql return (select max(id) from drugref.release);

-- One item, or a new revision of it. Parts are [[ingredient, strength, unit, per, per unit]]
create function t.put(n int, change text, name text, form text, parts jsonb default '[]', complete boolean default true, kit boolean default false, kind text default 'drug', route text default 'oral') returns bigint language plpgsql as $$
declare i bigint; r bigint;
begin
  insert into drugref.item (code, kind) values ('ITM-00000' || n, $8) on conflict (code) do nothing;
  i := t.item(n);
  insert into drugref.item_revision (item_id, kind, no, release_id, source, route, trade_name, dosage_form, is_kit, has_ingredient, ingredients_complete)
    select i, $8, count(*) + 1, t.now(), 'สมมติ', case when form is not null then $9 end, name, form, kit, case when jsonb_array_length(parts) > 0 then true when complete then false end, complete from drugref.item_revision where item_id = i returning id into r;
  insert into drugref.item_ingredient select r, k, (p ->> 0)::bigint, (p ->> 1)::numeric, p ->> 2, (p ->> 3)::numeric, p ->> 4 from jsonb_array_elements(parts) with ordinality x(p, k);
  update drugref.item set current_revision_id = r where id = i;
  insert into drugref.item_change values (t.now(), i, $2);
  return i;
end $$;
-- A new revision of a content. The caller fills the table of its kind.
create function t.content(c text, k text, what text default 'new', urgent text default null) returns bigint language plpgsql as $$
declare r bigint;
begin
  insert into drugref.content (code, kind) values (c, k) on conflict (code) do nothing;
  insert into drugref.content_revision (content_id, kind, release_id, source) values (t.cid(c), k, t.now(), 'สมมติ') returning id into r;
  update drugref.content set current_revision_id = r where code = c;
  insert into drugref.content_change values (t.cid(c), t.now(), what, urgent);
  return r;
end $$;
create function t.decide(c text, entity bigint default 1, d text default 'accepted', rev bigint default null) returns void language sql as
  $$insert into drugref.content_acceptance (legal_entity_id, content_id, revision_id, seen_release_id, decision, reason, pharmacist_id, license_no, accepted_at_shop_id)
    select entity, id, coalesce(rev, current_revision_id), t.now(), d, 'สมมติ', 7, 'ภ.0', entity from drugref.content where code = c$$;
-- Somebody says that the list of ingredients of a product is complete.
create function t.confirm(p bigint, who bigint default 7) returns void language sql as
  'update catalog.product set ingredients_complete = true, ingredients_by = who, ingredients_at = now(), ingredients_key = (select ingredients_key from catalog.product_formula where product_id = p) where id = p';
-- What the screen does when the shop picks an item: it copies everything.
create function t.copy(item bigint, new_code text) returns bigint language plpgsql as $$
declare p bigint;
begin
  insert into catalog.product_group (organization_id, item_group_id, name) select 1, g.id, g.name from drugref.item i join drugref.item_revision r on r.id = i.current_revision_id join drugref.item_group g on g.id = r.group_id where i.id = item on conflict do nothing;
  insert into catalog.product (organization_id, code, item_id, item_revision_id, seen_release_id, kind, category_id, route, pack_use_text, pack_caution_text, trade_name, name_th, generic_name, strength_text, dosage_form, size_text, color_text, brand, model, has_expiry, has_serial, warranty_months, content_amount, content_unit, tablets_per_base, bottles_per_base, manufacturer, importer, country,
      registration_kind, registration_no, storage, infant_formula, tramadol_type, is_kit, has_ingredient, group_id, tax_type)
    select 1, new_code, i.id, r.id, t.now(), r.kind, r.category_id, r.route, r.pack_use_text, r.pack_caution_text, r.trade_name, r.name_th, r.generic_name, r.strength_text, r.dosage_form, r.size_text, r.color_text, r.brand, r.model, r.has_expiry, r.has_serial, r.warranty_months, r.content_amount, r.content_unit, r.tablets_per_base, r.bottles_per_base, r.manufacturer, r.importer, r.country,
      r.registration_kind, r.registration_no, r.storage, r.infant_formula, r.tramadol_type, r.is_kit, r.has_ingredient, (select id from catalog.product_group where organization_id = 1 and item_group_id = r.group_id), 'vat'
    from drugref.item i join drugref.item_revision r on r.id = i.current_revision_id where i.id = item returning id into p;
  insert into catalog.product_ingredient select p, g.position, n.name_en, g.ingredient_id, g.strength, g.strength_unit, g.per_amount, g.per_unit
    from drugref.item i join drugref.item_ingredient g on g.item_revision_id = i.current_revision_id join drugref.ingredient n on n.id = g.ingredient_id where i.id = item;
  insert into catalog.product_unit (product_id, item_unit_id, name, factor, is_base) select p, id, name, factor, is_base from drugref.item_unit where item_id = item and withdrawn_reason is null order by id;
  if (select r.ingredients_complete and r.has_ingredient from drugref.item i join drugref.item_revision r on r.id = i.current_revision_id where i.id = item) then perform t.confirm(p, null); end if;
  insert into catalog.product_barcode (organization_id, product_unit_id, item_barcode_id, barcode)
    select 1, u.id, b.id, b.barcode from drugref.item_barcode b join catalog.product_unit u using (item_unit_id) where u.product_id = p and b.withdrawn_reason is null;
  return p;
end $$;
-- What a revision says, in short.
create function t.label(rev bigint, formula text) returns void language plpgsql as $$ begin
  insert into drugref.label (revision_id, name_th, form_th, strength_th, audience, min_age_months, has_unsourced, dose_source) values (rev, 'สมมติ', 'สมมติ', 'สมมติ', 'adult', 144, true, 'document');
  insert into drugref.label_target values (rev, formula); end $$;
create function t.warning(rev bigint, sev text, below int default null) returns void language sql as
  $$insert into drugref.warning (revision_id, topic, topic_kind, drug_group_th, max_age_months, severity, message_th, advice_th) values (rev, case when below is null then 'driving' else 'child' end, case when below is null then 'general' else 'age' end, 'สมมติ', below, sev, 'สมมติ', 'สมมติ')$$;
create function t.about(rev bigint, ingredient bigint, areas text[] default '{systemic}') returns void language sql as 'insert into drugref.warning_ingredient values (rev, ingredient, areas, true)';
create function t.interaction(rev bigint) returns void language sql as $$insert into drugref.interaction (revision_id, drugs_a_th, drugs_b_th, severity, effect_th, management_th) values (rev, 'สมมติ', 'สมมติ', 'stop', 'สมมติ', 'สมมติ')$$;
create function t.pair(rev bigint, a bigint, b bigint) returns void language sql as $$insert into drugref.interaction_pair (revision_id, ingredient_a_id, ingredient_b_id, areas_a, areas_b, named_in_source) values (rev, a, b, '{systemic}', '{systemic}', true)$$;
