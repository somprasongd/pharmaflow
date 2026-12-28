-- +goose Up
-- The version of a product that gave it the name and the strength of now. Who sends a picture and saw an earlier one may have
-- another box in their hand (PRD-01/S89). A later version changed only what the picture does not show, such as a barcode.
-- Nobody knows it for what is there already: 1 says that nothing changed.
alter table catalog.product add column named_version integer not null default 1;

-- +goose Down
alter table catalog.product drop column named_version;
