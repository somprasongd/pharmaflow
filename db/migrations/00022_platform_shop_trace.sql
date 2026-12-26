-- +goose Up
-- Reading the audit log of one shop (SYS-06/S24, docs/design/12-api-design.md section 9).
create index audit_log_of_shop on platform.audit_log (shop_id, created_at, write_id) where write_id is not null;
create index audit_log_of_person on platform.audit_log (shop_id, staff_id, created_at, write_id) where write_id is not null;
create index audit_log_of_write on platform.audit_log (write_id);

-- One page of what was saved in the shop of the transaction, the last first: nr counts the saves of this page, and all
-- entries of one save have the same. It never gives write_id or the id of an entry, because their gaps tell how much
-- other shops do. The server still has no right on the table.
--
-- shown is what this reader may show: {"org.shop": ["name"]}, each table with its columns. A save is left out whole when
-- one of its entries, also one that this shop may not see, has a table that is not in shown or an action that is not in
-- actions, and always when it is about a customer, care or wages. An entry from before 00013 has no write_id, and nobody
-- knows what it was saved with, so it is left out. So is an update of only columns that are not in shown.
-- It looks at a save once however many entries that has (having, not where), and stops when the page is full: not exists
-- would let PostgreSQL read the whole table. It plans each call for the values that it gets, or the index of the person
-- would not be used (SYS-06/S33).
-- before_or_at and skip are where the last page ended. A save gives its first 100 entries, and of_rows says how many there are.
create function platform.shop_trace(shown jsonb, actions text[], since timestamptz, until timestamptz, staff bigint, tables text[],
  before_or_at timestamptz, skip integer, saves integer)
returns table (nr bigint, place bigint, of_rows bigint, saved_at timestamptz, staff_id bigint, device_id bigint, action text, reason text, change text,
  entity text, entity_id bigint, before jsonb, after jsonb, other_columns text[])
language sql stable security definer set search_path = '' set plan_cache_mode = force_custom_plan as $$
  select s.nr, r.place, r.of_rows, s.created_at, r.staff_id, r.device_id, r.action, r.reason, r.change, r.entity, r.entity_id, r.before, r.after, r.other_columns
  from (select w.*, row_number() over (order by w.created_at desc, w.write_id desc) as nr from (
      select l.created_at, l.write_id from platform.audit_log l
      where l.shop_id = org.shop() and l.write_id is not null
        and l.created_at >= coalesce(since, '-infinity') and l.created_at < coalesce(until, 'infinity') and l.created_at <= coalesce(before_or_at, 'infinity')
        and (staff is null or l.staff_id = staff) and (tables is null or l.entity = any (tables))
        and (l.change <> 'update' or exists (select from jsonb_array_elements_text(shown -> l.entity) c where l.after ? c or c = any (l.other_columns)))
      group by l.created_at, l.write_id
      having (select bool_and((o.action = any (actions) and (o.entity is null or shown ? o.entity)) is true and (o.entity ~ '^(customer|care|payroll)[.]') is not true)
        from platform.audit_log o where o.write_id = l.write_id)
      order by l.created_at desc, l.write_id desc offset skip limit saves) w) s
    cross join lateral (select l.*, row_number() over (order by l.id) as place, count(*) over () as of_rows from platform.audit_log l
      where l.write_id = s.write_id and l.shop_id = org.shop()
        and (l.change <> 'update' or exists (select from jsonb_array_elements_text(shown -> l.entity) c where l.after ? c or c = any (l.other_columns)))) r
  where r.place <= 100 order by s.nr, r.place
$$;
grant execute on function platform.shop_trace(jsonb, text[], timestamptz, timestamptz, bigint, text[], timestamptz, integer, integer) to pharmaflow_app;

-- +goose Down
drop function platform.shop_trace(jsonb, text[], timestamptz, timestamptz, bigint, text[], timestamptz, integer, integer);
drop index platform.audit_log_of_write, platform.audit_log_of_person, platform.audit_log_of_shop;
