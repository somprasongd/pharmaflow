-- +goose Up
-- Which entries one transaction wrote (SYS-06/S20). An entry from before this has neither number: nobody can know what
-- it was saved with, so do not fill them in, and what shows entries leaves it out (docs/design/12-api-design.md section 9).
alter table platform.audit_log
  add column write_id bigint, -- the same for every entry of one transaction. Numbers may be missing, and they are not in the order of time
  add column transaction_id xid8; -- of PostgreSQL, only for this_write: it begins again after a restore on a new server
create sequence platform.audit_log_write_id_seq owned by platform.audit_log.write_id;
create index on platform.audit_log (created_at, transaction_id, write_id); -- for this_write

-- The number of the transaction that runs: the one that its earlier entries have, or a new one. It looks at the
-- entries and not at a setting, because the server can change every setting. The time is there because of a restore.
-- With min and the index above it reads one entry, however many this transaction has. The two enable settings are for a
-- large save into a table that was nearly empty when PostgreSQL last counted it: it would read the whole table each time.
-- +goose StatementBegin
create function platform.this_write() returns bigint language sql volatile
  set search_path = '' set enable_seqscan = off set enable_bitmapscan = off as $$
  select coalesce(
    (select min(l.write_id) from platform.audit_log l where l.created_at = now() and l.transaction_id = pg_current_xact_id()),
    nextval('platform.audit_log_write_id_seq'))
$$;
-- +goose StatementEnd

-- Apart from the new columns, so that old entries stay empty. platform.add_entry does not name these two, so nothing
-- that the server calls can choose them.
alter table platform.audit_log
  alter column write_id set default platform.this_write(),
  alter column transaction_id set default pg_current_xact_id();

-- +goose Down
alter table platform.audit_log alter column write_id drop default;
drop function platform.this_write();
alter table platform.audit_log drop column transaction_id, drop column write_id;
