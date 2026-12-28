-- +goose Up
-- Who sold a bill, gave its discount or set a price in it, by each text that the server has of it. They may not close it in the queue
-- (BIL-01/S57), and the pending work of a person has only what this person may close, so it is kept when it comes: reading every text
-- each time would take long. has_all_parties: the text says each of them. The program that kept it reads this from the text.
alter table sale.sale add column parties bigint[] not null default '{}', add column has_all_parties boolean not null default false;
alter table sale.sale_other add column parties bigint[] not null default '{}', add column has_all_parties boolean not null default false;
alter table sale.sale_sent add column parties bigint[] not null default '{}', add column has_all_parties boolean not null default false;
grant insert (parties, has_all_parties) on sale.sale, sale.sale_other, sale.sale_sent to pharmaflow_app;

-- What came before this: whoever may be one is, and nobody knows whether these are all. A quote in what somebody typed has a \ before it.
create function sale.may_be_parties(content text) returns bigint[] language sql immutable
  return (select coalesce(array_agg(distinct m[1]::bigint), '{}') from regexp_matches(content, '"(?:seller|by|overrideBy)"\s*:\s*([0-9]{1,18})\M', 'g') m);
alter table sale.sale disable trigger keep;
alter table sale.sale_other disable trigger keep;
alter table sale.sale_sent disable trigger keep;
update sale.sale set parties = sale.may_be_parties(content::text);
update sale.sale_other set parties = sale.may_be_parties(content::text);
update sale.sale_sent set parties = sale.may_be_parties(encode(body, 'escape')) where body is not null; -- which need not be a text
alter table sale.sale enable trigger keep;
alter table sale.sale_other enable trigger keep;
alter table sale.sale_sent enable trigger keep;
drop function sale.may_be_parties(text);

-- +goose Down
alter table sale.sale drop column parties, drop column has_all_parties;
alter table sale.sale_other drop column parties, drop column has_all_parties;
alter table sale.sale_sent drop column parties, drop column has_all_parties;
