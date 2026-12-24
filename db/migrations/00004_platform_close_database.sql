-- +goose Up
-- PostgreSQL lets every account create temporary types and tables, and looks for a name there first, also
-- in a function that runs as the owner of the tables. The right belongs to the database, so a copy or a
-- restored backup has it again: db.Migrate calls this each time, and db.Check refuses a database with it.
-- +goose StatementBegin
create function platform.close_database() returns void language plpgsql as $$
begin
  execute format('revoke temporary on database %I from public, pharmaflow_app', current_database());
  if has_database_privilege('pharmaflow_app', current_database(), 'temporary') then
    raise exception 'pharmaflow_app may still create temporary tables: the account that migrates must own the database';
  end if;
end $$;
-- +goose StatementEnd

-- +goose Down
drop function platform.close_database();
