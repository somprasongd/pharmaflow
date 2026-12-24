-- +goose Up
-- Every change of these leaves an entry in the audit log (SYS-06). The name of a legal entity may be the
-- name of a person, so an entry does not hold it.
create trigger trace after insert or update or delete on org.organization for each row execute function platform.trace('name');
create trigger trace after insert or update or delete on org.legal_entity for each row execute function platform.trace();
create trigger trace after insert or update or delete on org.shop for each row execute function platform.trace('name');

-- +goose Down
drop trigger trace on org.shop;
drop trigger trace on org.legal_entity;
drop trigger trace on org.organization;
