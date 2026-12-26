-- +goose Up
-- To find an item, and to see whether something has the name or registration number of a drug. Names are cleaned here in
-- the same way as what a person types (org.plain_text), because the sources write some Thai vowels in another way.

create function drugref.name_key(name text) returns text language sql immutable parallel safe
  return lower(org.plain_text(name));
-- What is left of a cleaned name without the strengths at its end, such as "500 mg" or "5 mg/5 ml", or the name itself. The
-- units are those of drugref.strength_unit with the other ways to write them. How many pieces, doses, hours or units there
-- are in a pack is no strength, only "per" one of them is. Anything else stays: a name is not cut on a guess.
create function drugref.short_name(key text) returns text language sql immutable parallel safe
  return regexp_replace(key, '(?:\s+[0-9๐-๙][0-9๐-๙,]*(?:\.[0-9๐-๙]+)?\s*(?:mg|mcg|[µμ]g|gm?|ml|l|iu|meq|mmol|%|มก|มิลลิกรัม|มคก|ไมโครกรัม|ก|กรัม|มล|มิลลิลิตร)\.?'
    '(?:\s*/\s*(?:[0-9๐-๙][0-9๐-๙,]*(?:\.[0-9๐-๙]+)?\s*)?(?:mg|mcg|[µμ]g|gm?|ml|l|iu|meq|mmol|%|มก|มิลลิกรัม|มคก|ไมโครกรัม|ก|กรัม|มล|มิลลิลิตร|piece|dose|hour|unit)\.?)?)+$', '');
create function drugref.name_keys(a text, b text, c text) returns text[] language sql immutable parallel safe
  return array[drugref.name_key(a), drugref.short_name(drugref.name_key(a)), drugref.name_key(b), drugref.short_name(drugref.name_key(b)), drugref.name_key(c), drugref.short_name(drugref.name_key(c))];
-- Without spaces, dashes and the dot at the end, and Thai digits are like the others.
create function drugref.registration_key(registration_no text) returns text language sql immutable parallel safe
  return rtrim(translate(drugref.name_key(registration_no), '๐๑๒๓๔๕๖๗๘๙ -–', '0123456789'), '.');
grant execute on function drugref.name_key(text), drugref.short_name(text), drugref.name_keys(text, text, text), drugref.registration_key(text) to pharmaflow_app;

-- The names of the item, one on each line. A search reads all of them: a few megabytes, and an index does not help a short word.
alter table drugref.item_revision add column search_text text not null generated always as (
  drugref.name_key(coalesce(trade_name, '')) || e'\n' || drugref.name_key(coalesce(name_th, '')) || e'\n' || drugref.name_key(coalesce(generic_name, ''))) stored;

-- One worker is enough for these. More of them need shared memory, which a container has little of: then the whole update of the program would stop here.
set local max_parallel_maintenance_workers = 0;
create index registration_names on drugref.drug_registration using gin (drugref.name_keys(trade_name, name_th, null));
create index item_names on drugref.item_revision using gin (drugref.name_keys(trade_name, name_th, generic_name));
create index ingredient_names on drugref.ingredient using gin (drugref.name_keys(name_en, name_th, null));
create index alias_names on drugref.ingredient_alias using gin (drugref.name_keys(alias, null, null));
create index registration_numbers on drugref.drug_registration (drugref.registration_key(registration_no));
create index item_registration_numbers on drugref.item_revision (drugref.registration_key(registration_no));

-- +goose Down
drop index drugref.item_registration_numbers, drugref.registration_numbers, drugref.alias_names, drugref.ingredient_names, drugref.item_names, drugref.registration_names;
alter table drugref.item_revision drop column search_text;
drop function drugref.registration_key(text), drugref.name_keys(text, text, text), drugref.short_name(text), drugref.name_key(text);
