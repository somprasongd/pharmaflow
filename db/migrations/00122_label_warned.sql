-- +goose Up
-- What the person who wrote a revision was warned of, so that whoever accepts it sees the same: codes and values, and no words of the page. Null: nobody knows, as of every one before this.
alter table label.own_revision add column warned jsonb check (jsonb_typeof(warned) = 'object'); -- as OwnWarned in api/openapi.yaml
grant insert (warned) on label.own_revision to pharmaflow_app;

-- +goose Down
alter table label.own_revision drop column warned;
