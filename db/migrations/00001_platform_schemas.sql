-- +goose Up
create schema app;      -- the shop's own data
create schema drug_ref; -- drug reference content, read-only for the modules that sell

-- +goose Down
drop schema drug_ref;
drop schema app;
