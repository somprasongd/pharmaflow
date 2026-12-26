-- +goose Up
-- Finds a part of a word with an index, also in Thai, where nothing stands between words. It comes with PostgreSQL.
create extension if not exists pg_trgm;

-- +goose Down
drop extension pg_trgm;
