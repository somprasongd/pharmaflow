-- +goose Up
-- What the module that refers to a file needs to put another one in its place (SYS-01/S23 to S30).

-- So that a row of a shop can refer only to a file of the same shop: a foreign key does not ask row security.
alter table platform.file_object add constraint file_object_of_shop unique (shop_id, id);

-- Lets a logo of the shop of the transaction go, after the row that referred to it has another one or none. Nobody can
-- open it from then on. The file itself stays until the weekly job has seen it without a row for 30 days (00023). Only a
-- logo: the other kinds belong to documents that nobody removes, or are health data with a key to take away.
create function platform.drop_file(id bigint) returns void language sql security definer set search_path = '' as $$
  update platform.file_object f set deleted_at = pg_catalog.now()
  where f.id = $1 and f.kind = 'logo' and f.shop_id = org.shop() and f.deleted_at is null $$;

-- How many files of one kind the one who works, and everybody in this shop, added in the last 24 hours, also those that
-- were let go since. Seconds: until the first of them is a day old. Only numbers, and of nothing but this shop.
create function platform.files_added(kind text) returns table (mine bigint, shop bigint, my_seconds integer, shop_seconds integer)
  language sql stable security definer set search_path = '' as $$
  select count(*) filter (where a.me), count(*),
    coalesce(ceil(extract(epoch from min(a.created_at) filter (where a.me) + interval '24 hours' - clock_timestamp())), 0)::pg_catalog.int4,
    coalesce(ceil(extract(epoch from min(a.created_at) + interval '24 hours' - clock_timestamp())), 0)::pg_catalog.int4
  from (select l.created_at, l.staff_id is not distinct from nullif(current_setting('pf.staff_id', true), '')::pg_catalog.int8 as me
    from platform.audit_log l join platform.file_object f on f.id = l.entity_id
    where l.shop_id = org.shop() and l.write_id is not null and l.entity = 'platform.file_object' and l.change = 'insert' and f.kind = $1
      and l.created_at > clock_timestamp() - interval '24 hours' and l.created_at <= clock_timestamp()) a $$;

-- A shop that tries several logos leaves files without a row that this database knows. They still wait for 30 days, but
-- do not count as a sign of the wrong database or storage (00023): only files that no row ever had do.
alter table platform.file_check add column let_go bigint; -- of loose, files that had a row
alter table platform.file_check alter column kept_because set expression as (case
    when outcome is null or finished_at is null and outcome <> 'unreachable' or files is null and outcome <> 'unreachable' then 'not_finished'
    when outcome in ('many_missing', 'unreachable') then outcome
    when alone is not true then 'other_database'
    when rows_checked = 0 then 'no_rows'
    when missing + damaged + unreadable > 5 or (missing + damaged + unreadable) * 10 > rows_checked then 'problems'
    when loose - coalesce(let_go, 0) > 5 and (loose - coalesce(let_go, 0)) * 10 > files then 'too_many'
  end);

-- How many of the files that the last list found without a row had one before. Only a number, and none for a shop.
create function platform.files_let_go() returns bigint language sql stable security definer set search_path = '' as $$
  select count(*) from platform.file_loose l where org.shop() is null
    and exists (select from platform.file_object f where f.storage_key = l.storage_key and f.deleted_at is not null)
    and not exists (select from platform.file_object f where f.storage_key = l.storage_key and f.deleted_at is null) $$;
grant execute on function platform.drop_file(bigint), platform.files_added(text), platform.files_let_go() to pharmaflow_app;

-- +goose Down
alter table platform.file_check alter column kept_because set expression as (case
    when outcome is null or finished_at is null and outcome <> 'unreachable' or files is null and outcome <> 'unreachable' then 'not_finished'
    when outcome in ('many_missing', 'unreachable') then outcome
    when alone is not true then 'other_database'
    when rows_checked = 0 then 'no_rows'
    when missing + damaged + unreadable > 5 or (missing + damaged + unreadable) * 10 > rows_checked then 'problems'
    when loose > 5 and loose * 10 > files then 'too_many'
  end);
alter table platform.file_check drop column let_go;
drop function platform.files_let_go(), platform.files_added(text), platform.drop_file(bigint);
alter table platform.file_object drop constraint file_object_of_shop;
