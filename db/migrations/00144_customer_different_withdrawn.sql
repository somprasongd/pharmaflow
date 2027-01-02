-- +goose Up
-- An answer that two files are of two people can be withdrawn, and given again (CUS-03/S71). Each is a row of its own, so nobody changes or removes one: of two files as they are, the last row
-- holds. The first and every other one after it is an answer, and the one after an answer withdraws it. An answer from before this is the first one.
alter table customer.customer_different
  add column nth integer not null default 1 constraint customer_different_nth check (nth > 0), -- of the rows about the same two versions. Who withdraws an answer takes the number after it, so only one can
  add column is_withdrawn boolean not null generated always as (nth % 2 = 0) stored,
  drop constraint customer_different_once,
  add constraint customer_different_once unique (customer_id, other_id, version, other_version, nth);
create index on customer.customer_different (other_id);
grant insert (nth) on customer.customer_different to pharmaflow_app;

-- +goose Down
-- Refused once somebody withdrew an answer: without these columns it would hold again.
alter table customer.customer_different drop constraint customer_different_once, drop column is_withdrawn, drop column nth,
  add constraint customer_different_once unique (customer_id, other_id, version, other_version);
drop index customer.customer_different_other_id_idx;
