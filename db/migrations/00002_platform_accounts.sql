-- +goose Up
-- Two accounts (docs/design/12-api-design.md section 9). The account that runs this file owns every
-- table and is used for nothing else, because PostgreSQL does not apply row security to an owner.
-- The server uses pharmaflow_app. It gets nothing by itself: the migration that creates a table
-- also says what pharmaflow_app may do with it.
grant usage on schema platform, org, drugref, cash, ops, sync, catalog, customer, stock, care, label,
  finance, purchase, sale, law, payroll to pharmaflow_app;
grant select on public.goose_db_version to pharmaflow_app; -- the server checks the version when it starts

-- PostgreSQL lets every account call every new function. Here a function is closed until it is granted.
alter default privileges revoke execute on functions from public;

-- +goose Down
alter default privileges grant execute on functions to public;
revoke all on public.goose_db_version from pharmaflow_app;
revoke usage on schema platform, org, drugref, cash, ops, sync, catalog, customer, stock, care, label,
  finance, purchase, sale, law, payroll from pharmaflow_app;
