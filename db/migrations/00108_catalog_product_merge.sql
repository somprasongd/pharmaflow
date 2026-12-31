-- +goose Up
-- That a product from a till is the same thing as another product of the group (POS-03). It counts as that one, the main one, until somebody says that it is
-- not, and then it is itself again: no row of a product, a barcode, a price or a bill changes, and a row here stays for ever.
create table catalog.product_merge (
  id              bigint generated always as identity primary key,
  organization_id bigint not null default org.organization() references org.organization,
  product_id      bigint not null references catalog.product,
  into_id         bigint not null references catalog.product, -- the main one. Never one that was merged itself, so one step is always enough
  into_unit_id    bigint not null references catalog.product_unit, -- the unit of the main one that is as much as one base unit of product_id
  factor          integer not null, -- of that unit, which keeps it for ever
  created_at      timestamptz not null default now(),
  created_by      bigint not null references org.staff,
  undone_at       timestamptz, -- when somebody said that they are two after all. Null: it holds
  undone_by       bigint references org.staff,
  constraint product_merge_undone_by_one check (num_nonnulls(undone_at, undone_by) in (0, 2))
);
create unique index product_merge_once on catalog.product_merge (product_id) where undone_at is null;
create index product_merge_into on catalog.product_merge (into_id) where undone_at is null;

-- Who merges or splits a product waits for who changes it and for the bills with it, and they wait for them: catalog.KeepUnits holds it for share. Of the main
-- one bills may go on. So one bill never sees half of it.
-- +goose StatementBegin
create function catalog.merge_is_right() returns trigger language plpgsql set search_path = '' as $$
begin
  perform from catalog.product p where p.id = new.product_id for no key update;
  perform from catalog.product p where p.id = new.into_id for share;
  if tg_op = 'UPDATE' then
    if old.undone_at is not null then
      raise exception 'it was undone already' using errcode = 'check_violation', constraint = 'product_merge_undone_once', schema = 'catalog', table = 'product_merge';
    end if;
  elsif new.product_id = new.into_id
    or (select count(*) from catalog.product p where p.id in (new.product_id, new.into_id) and p.organization_id = new.organization_id) < 2
    or not exists (select from catalog.product_unit u where u.id = new.into_unit_id and u.product_id = new.into_id and u.factor = new.factor and u.retired_at is null)
    or exists (select from catalog.product_merge m where m.undone_at is null and (m.product_id = new.into_id or m.into_id = new.product_id)) then
    raise exception 'merge into a unit of the main product of the group, not into one that was merged itself' using errcode = 'check_violation', constraint = 'product_merge_one_step', schema = 'catalog', table = 'product_merge';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger merge_is_right before insert or update on catalog.product_merge for each row execute function catalog.merge_is_right();
create trigger trace after insert or update or delete on catalog.product_merge for each row
  execute function platform.trace('product_id', 'into_id', 'into_unit_id', 'factor', 'undone_at', 'undone_by');

alter table catalog.product_merge enable row level security;
create policy share on catalog.product_merge using (organization_id = (select org.organization()));
grant select, insert (product_id, into_id, into_unit_id, factor, created_by), update (undone_at, undone_by) on catalog.product_merge to pharmaflow_app;

-- What each barcode in use is on now: of a product that was merged the unit of the main one that is as much. One on another unit than the base unit is on
-- none then, as nobody said how much that is. Not coalesce: under row security PostgreSQL finds no row by its index with that, and reads every product.
create view catalog.barcode_now with (security_invoker = true) as
  select b.id, b.barcode, b.gtin, b.confirmed_at, case when m.id is null then u.product_id else m.into_id end as product_id, case when m.id is null then u.id else m.into_unit_id end as unit_id
  from catalog.product_barcode b join catalog.product_unit u on u.id = b.product_unit_id left join catalog.product_merge m on m.product_id = u.product_id and m.undone_at is null
  where b.removed_at is null and (m.id is null or u.is_base);
grant select on catalog.barcode_now to pharmaflow_app;

-- +goose Down
drop view catalog.barcode_now;
drop table catalog.product_merge;
drop function catalog.merge_is_right();
