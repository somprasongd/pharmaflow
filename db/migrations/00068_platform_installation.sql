-- +goose Up
-- Which installation of the program this is (OFF-01/S158), for a device to tell a server that was restored from another one at the same
-- address: this number is in every backup, and db.Point.Epoch in none. It is no secret. One row, made here, and never another one.
create table platform.installation (
  only_one boolean primary key default true check (only_one),
  id       uuid not null default gen_random_uuid()
);
insert into platform.installation default values;
grant select on platform.installation to pharmaflow_app;

-- +goose Down
drop table platform.installation;
