-- +goose Up
-- One schema per module, with the module's name. Only that module reads and writes it (ADR 0027).
create schema platform; -- audit log, files and jobs, which every module uses
create schema org;
create schema drugref;
create schema cash;
create schema ops;
create schema sync;
create schema catalog;
create schema customer;
create schema stock;
create schema care;
create schema label;
create schema finance;
create schema purchase;
create schema sale;
create schema law;
create schema payroll;

-- +goose Down
drop schema payroll;
drop schema law;
drop schema sale;
drop schema purchase;
drop schema finance;
drop schema label;
drop schema care;
drop schema stock;
drop schema customer;
drop schema catalog;
drop schema sync;
drop schema ops;
drop schema cash;
drop schema drugref;
drop schema org;
drop schema platform;
