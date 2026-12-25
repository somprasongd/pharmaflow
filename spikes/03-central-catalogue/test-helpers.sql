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
create function t.now() returns bigint language sql return (select max(id) from drugref.release);

-- One item, or a new revision of it. Parts are [[ingredient, strength, unit, per, per unit]]
create function t.put(n int, change text, name text, form text, parts jsonb default '[]', complete boolean default true, kit boolean default false, kind text default 'drug') returns bigint language plpgsql as $$
declare i bigint; r bigint;
begin
  insert into drugref.item (code, kind) values ('ITM-00000' || n, $8) on conflict (code) do nothing;
  i := t.item(n);
  insert into drugref.item_revision (item_id, no, release_id, source, trade_name, dosage_form, is_kit, has_ingredient, ingredients_complete)
    select i, count(*) + 1, t.now(), 'สมมติ', name, form, kit, case when jsonb_array_length(parts) > 0 then true when complete then false end, complete from drugref.item_revision where item_id = i returning id into r;
  insert into drugref.item_ingredient select r, k, (p ->> 0)::bigint, (p ->> 1)::numeric, p ->> 2, (p ->> 3)::numeric, p ->> 4 from jsonb_array_elements(parts) with ordinality x(p, k);
  update drugref.item set current_revision_id = r where id = i;
  insert into drugref.item_change values (t.now(), i, $2);
  return i;
end $$;
-- A new revision of a content. The caller fills the table of its kind.
create function t.content(c text, k text, what text default 'new', urgent text default null) returns bigint language plpgsql as $$
declare r bigint;
begin
  insert into drugref.content (code, kind, origin) values (c, k, 'project') on conflict (code) do nothing;
  insert into drugref.content_revision (content_id, kind, release_id, source) values (t.cid(c), k, t.now(), 'สมมติ') returning id into r;
  update drugref.content set current_revision_id = r where code = c;
  insert into drugref.content_change values (t.cid(c), t.now(), what, urgent);
  return r;
end $$;
create function t.decide(c text, entity bigint default 1, d text default 'accepted', rev bigint default null) returns void language sql as
  $$insert into drugref.content_acceptance (legal_entity_id, content_id, revision_id, seen_release_id, decision, reason, pharmacist_id, license_no, accepted_at_shop_id)
    select entity, id, coalesce(rev, current_revision_id), (select max(release_id) from drugref.content_change where content_id = content.id), d, 'สมมติ', 7, 'ภ.0', entity from drugref.content where code = c$$;
-- What the screen does when the shop picks an item: it copies everything.
create function t.copy(item bigint, new_code text) returns bigint language plpgsql as $$
declare p bigint;
begin
  insert into catalog.product (organization_id, code, item_id, item_revision_id, seen_release_id, kind, category_id, route, pack_use_text, pack_caution_text, trade_name, name_th, generic_name, strength_text, dosage_form, size_text, color_text, brand, model, has_expiry, has_serial, warranty_months, content_amount, content_unit, manufacturer, importer, country,
      registration_kind, registration_no, storage, is_kit, has_ingredient, ingredients_complete, tax_type)
    select 1, new_code, i.id, r.id, t.now(), i.kind, r.category_id, r.route, r.pack_use_text, r.pack_caution_text, r.trade_name, r.name_th, r.generic_name, r.strength_text, r.dosage_form, r.size_text, r.color_text, r.brand, r.model, r.has_expiry, r.has_serial, r.warranty_months, r.content_amount, r.content_unit, r.manufacturer, r.importer, r.country,
      r.registration_kind, r.registration_no, r.storage, r.is_kit, r.has_ingredient, r.ingredients_complete, 'vat'
    from drugref.item i join drugref.item_revision r on r.id = i.current_revision_id where i.id = item returning id into p;
  insert into catalog.product_ingredient select p, g.position, n.name_en, g.ingredient_id, g.strength, g.strength_unit, g.per_amount, g.per_unit
    from drugref.item i join drugref.item_ingredient g on g.item_revision_id = i.current_revision_id join drugref.ingredient n on n.id = g.ingredient_id where i.id = item;
  insert into catalog.product_unit (product_id, item_unit_id, name, factor, is_base) select p, id, name, factor, is_base from drugref.item_unit where item_id = item order by id;
  insert into catalog.product_barcode (organization_id, product_unit_id, item_barcode_id, barcode)
    select 1, u.id, b.id, b.barcode from drugref.item_barcode b join catalog.product_unit u using (item_unit_id) where u.product_id = p and b.withdrawn_reason is null;
  return p;
end $$;
