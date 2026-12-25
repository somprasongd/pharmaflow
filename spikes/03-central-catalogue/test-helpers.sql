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
    if sqlerrm !~ says then raise notice '%: %', name, sqlerrm; end if;
    return;
  end;
  perform t.ok(name, false);
end $$;
create function t.item(c text) returns bigint language sql return (select id from drugref.item where code = 'ITM-' || c);
create function t.code(prefix text, n int) returns text language sql immutable return prefix || lpad(n::text, 5, '0');
-- An item as the data tool writes it. extra replaces any key.
create function t.body(name text, form text, strength text, parts jsonb, extra jsonb default '{}') returns jsonb language sql return
  jsonb_build_object('kind', 'drug', 'status', 'active', 'replaced_by', null, 'trade_name', name, 'name_th', null, 'form', form, 'strength', strength, 'amount', null, 'amount_unit', null, 'manufacturer', 'โรงงานสมมติ',
    'registration_no', null, 'base_unit', case form when 'syrup' then 'ขวด' else 'เม็ด' end, 'is_kit', false, 'has_ingredient', case when jsonb_array_length(parts) > 0 then true end, 'ingredients', parts, 'units', '[]'::jsonb, 'barcodes', '[]'::jsonb,
    'formula', drugref.formula(form, parts)) || extra;
create function t.put(kind text, code text, body jsonb) returns void language sql as 'insert into drugref.incoming values ($1, $2, $3)';
create function t.content(extra jsonb) returns jsonb language sql return '{"urgent": false, "source": "สมมติ", "withdrawn_reason": null}'::jsonb || extra;
-- What the screen does when the shop picks an item: it copies everything.
create function t.copy(item bigint, new_code text) returns bigint language plpgsql as $$
declare p bigint;
begin
  insert into catalog.product (organization_id, code, item_id, item_revision_id, kind, trade_name, name_th, generic_name, strength_text, dosage_form, content_amount, content_unit, formula, manufacturer, registration_no, is_kit, has_ingredient, tax_type)
    select 1, new_code, i.id, r.id, i.kind, r.trade_name, r.name_th, r.generic_name, r.strength_text, r.dosage_form, r.content_amount, r.content_unit, r.formula, r.manufacturer, r.registration_no, r.is_kit, r.has_ingredient, 'vat'
    from drugref.item i join drugref.item_revision r on r.id = i.current_revision_id where i.id = item returning id into p;
  insert into catalog.product_ingredient select p, g.position, n.name_en, g.ingredient_id, g.strength, g.strength_unit, g.per_amount, g.per_unit
    from drugref.item i join drugref.item_ingredient g on g.item_revision_id = i.current_revision_id join drugref.ingredient n on n.id = g.ingredient_id where i.id = item;
  insert into catalog.product_unit (product_id, item_unit_id, name, factor, is_base) select p, id, name, factor, is_base from drugref.item_unit where item_id = item order by id;
  insert into catalog.product_barcode (organization_id, product_unit_id, item_barcode_id, barcode)
    select 1, u.id, b.id, b.barcode from drugref.item_barcode b join catalog.product_unit u using (item_unit_id) where u.product_id = p and b.withdrawn_reason is null;
  return p;
end $$;
