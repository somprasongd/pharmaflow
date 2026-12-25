-- +goose Up
-- What the server may do with the tables of the job queue. Version 7 makes them with the SQL of River, the library
-- behind internal/platform/jobs, so there is no file with that number (docs/adr/0011-no-extra-services.md).
--
-- They have no row security and no trace: they are machinery, and one program works for every shop. What keeps the
-- data of a shop out is that a job holds a kind, the shop and the id of one row, and nothing else.
-- river_migration and river_notification stay closed: only migrate and other databases than PostgreSQL use them.
grant select, insert, update, delete on platform.river_job, platform.river_leader, platform.river_queue to pharmaflow_app;
grant usage on sequence platform.river_job_id_seq to pharmaflow_app;
grant execute on function platform.river_job_state_in_bitmask to pharmaflow_app;

-- +goose Down
revoke all on function platform.river_job_state_in_bitmask from pharmaflow_app;
revoke all on sequence platform.river_job_id_seq from pharmaflow_app;
revoke all on platform.river_job, platform.river_leader, platform.river_queue from pharmaflow_app;
