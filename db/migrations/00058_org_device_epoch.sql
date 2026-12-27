-- +goose Up
-- Which database added the device (db.Point), so that what was restored from a backup is known (OFF-01/S103). Null: nobody noted it.
alter table org.device add column epoch text;

-- +goose Down
alter table org.device drop column epoch;
