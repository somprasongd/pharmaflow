-- +goose Up
-- To find an item, and to see whether something has the name or registration number of a drug. Names are cleaned here in
-- the same way as what a person types (org.plain_text), because the sources write some Thai vowels in another way.

create function drugref.name_key(name text) returns text language sql immutable parallel safe
  return lower(org.plain_text(name));
create function drugref.name_keys(a text, b text, c text) returns text[] language sql immutable parallel safe
  return array[drugref.name_key(a), drugref.name_key(b), drugref.name_key(c)];
create function drugref.registration_key(registration_no text) returns text language sql immutable parallel safe
  return replace(drugref.name_key(registration_no), ' ', '');
grant execute on function drugref.name_key(text), drugref.name_keys(text, text, text), drugref.registration_key(text) to pharmaflow_app;

-- The names of the item, one on each line. A search reads all of them: a few megabytes, and an index does not help a short word.
alter table drugref.item_revision add column search_text text not null generated always as (
  drugref.name_key(coalesce(trade_name, '')) || e'\n' || drugref.name_key(coalesce(name_th, '')) || e'\n' || drugref.name_key(coalesce(generic_name, ''))) stored;

create index registration_names on drugref.drug_registration using gin (drugref.name_keys(trade_name, name_th, null));
create index item_names on drugref.item_revision using gin (drugref.name_keys(trade_name, name_th, generic_name));
create index ingredient_names on drugref.ingredient using gin (drugref.name_keys(name_en, name_th, null));
create index alias_names on drugref.ingredient_alias using gin (drugref.name_keys(alias, null, null));
create index registration_numbers on drugref.drug_registration (drugref.registration_key(registration_no));
create index item_registration_numbers on drugref.item_revision (drugref.registration_key(registration_no));

-- +goose Down
drop index drugref.item_registration_numbers, drugref.registration_numbers, drugref.alias_names, drugref.ingredient_names, drugref.item_names, drugref.registration_names;
alter table drugref.item_revision drop column search_text;
drop function drugref.registration_key(text), drugref.name_keys(text, text, text), drugref.name_key(text);
