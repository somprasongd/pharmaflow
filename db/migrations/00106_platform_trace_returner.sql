-- +goose Up
-- What a person gave back while there was no server is saved by a job, which names them only in returned_by of what it adds. Whoever asks what somebody did finds that too (BIL-03/S90).
create index audit_log_of_returner on platform.audit_log (shop_id, (after ->> 'returned_by'), created_at, write_id) where write_id is not null and after ->> 'returned_by' is not null;

-- As in 00022, where the rules are, and both parts have all of them. Not one part with "or": each takes its saves in order from an index of its own and stops when the page
-- is full (SYS-06/S33). A save that is in both comes once, because of the union.
create or replace function platform.shop_trace(shown jsonb, actions text[], since timestamptz, until timestamptz, staff bigint, tables text[],
  before_or_at timestamptz, skip integer, saves integer)
returns table (nr bigint, place bigint, of_rows bigint, saved_at timestamptz, staff_id bigint, device_id bigint, action text, reason text, change text,
  entity text, entity_id bigint, before jsonb, after jsonb, other_columns text[])
language sql stable security definer set search_path = '' set plan_cache_mode = force_custom_plan as $$
  select s.nr, r.place, r.of_rows, s.created_at, r.staff_id, r.device_id, r.action, r.reason, r.change, r.entity, r.entity_id, r.before, r.after, r.other_columns
  from (select w.*, row_number() over (order by w.created_at desc, w.write_id desc) as nr from (
        (select l.created_at, l.write_id from platform.audit_log l
        where l.shop_id = org.shop() and l.write_id is not null
          and l.created_at >= coalesce(since, '-infinity') and l.created_at < coalesce(until, 'infinity') and l.created_at <= coalesce(before_or_at, 'infinity')
          and (staff is null or l.staff_id = staff) and (tables is null or l.entity = any (tables))
          and (l.change <> 'update' or exists (select from jsonb_array_elements_text(shown -> l.entity) c where l.after ? c or c = any (l.other_columns)))
        group by l.created_at, l.write_id
        having (select bool_and((o.action = any (actions) and (o.entity is null or shown ? o.entity)) is true and (o.entity ~ '^(customer|care|payroll)[.]') is not true)
          from platform.audit_log o where o.write_id = l.write_id)
        order by l.created_at desc, l.write_id desc limit skip + saves)
        union
        (select l.created_at, l.write_id from platform.audit_log l
        where l.shop_id = org.shop() and l.write_id is not null
          and l.created_at >= coalesce(since, '-infinity') and l.created_at < coalesce(until, 'infinity') and l.created_at <= coalesce(before_or_at, 'infinity')
          and l.after ->> 'returned_by' = staff::pg_catalog.text and (tables is null or l.entity = any (tables))
          and (l.change <> 'update' or exists (select from jsonb_array_elements_text(shown -> l.entity) c where l.after ? c or c = any (l.other_columns)))
        group by l.created_at, l.write_id
        having (select bool_and((o.action = any (actions) and (o.entity is null or shown ? o.entity)) is true and (o.entity ~ '^(customer|care|payroll)[.]') is not true)
          from platform.audit_log o where o.write_id = l.write_id)
        order by l.created_at desc, l.write_id desc limit skip + saves)
        order by created_at desc, write_id desc offset skip limit saves) w) s
    cross join lateral (select l.*, row_number() over (order by l.id) as place, count(*) over () as of_rows from platform.audit_log l
      where l.write_id = s.write_id and l.shop_id = org.shop()
        and (l.change <> 'update' or exists (select from jsonb_array_elements_text(shown -> l.entity) c where l.after ? c or c = any (l.other_columns)))) r
  where r.place <= 100 order by s.nr, r.place
$$;

-- +goose Down
create or replace function platform.shop_trace(shown jsonb, actions text[], since timestamptz, until timestamptz, staff bigint, tables text[],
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
drop index platform.audit_log_of_returner;
