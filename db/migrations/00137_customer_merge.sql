-- +goose Up
-- That two files are of one customer (CUS-03). One counts as the other, the main one, until somebody says that they are two after all. Then each is itself
-- again: no row of a customer or a bill changes, and a row here stays for ever. Whatever gets a customer_id later is read over all files of one main file.
create table customer.customer_merge (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null default org.legal_entity() references org.legal_entity,
  customer_id     bigint not null,
  into_id         bigint not null, -- the main one. Never one that was merged itself, so one step is always enough
  into_version    integer not null, -- of the main one then. It has another one now: somebody changed it since
  created_at      timestamptz not null default now(),
  created_by      bigint not null references org.staff,
  undone_at       timestamptz, -- when somebody said that they are two after all. Null: it holds
  undone_by       bigint references org.staff,
  foreign key (legal_entity_id, customer_id) references customer.customer (legal_entity_id, id),
  foreign key (legal_entity_id, into_id) references customer.customer (legal_entity_id, id),
  constraint customer_merge_undone_by_one check (num_nonnulls(undone_at, undone_by) in (0, 2))
);
create unique index customer_merge_once on customer.customer_merge (customer_id) where undone_at is null;
create index customer_merge_into on customer.customer_merge (into_id) where undone_at is null;

-- Who merges or splits waits for who changes one of the two, and they wait for them. Always the lower number first, so two merges never wait for each other.
-- +goose StatementBegin
create function customer.merge_is_right() returns trigger language plpgsql set search_path = '' as $$
begin
  perform from customer.customer c where c.id in (new.customer_id, new.into_id) order by c.id for no key update;
  if tg_op = 'UPDATE' then
    if old.undone_at is not null then
      raise exception 'it was undone already' using errcode = 'check_violation', constraint = 'customer_merge_undone_once', schema = 'customer', table = 'customer_merge';
    end if;
  elsif new.customer_id = new.into_id
    or exists (select from customer.customer_merge m where m.undone_at is null and (m.customer_id = new.into_id or m.into_id = new.customer_id)) then
    raise exception 'merge into a main file, not into one that was merged itself' using errcode = 'check_violation', constraint = 'customer_merge_one_step', schema = 'customer', table = 'customer_merge';
  end if;
  return new;
end $$;
-- +goose StatementEnd
create trigger merge_is_right before insert or update on customer.customer_merge for each row execute function customer.merge_is_right();
create trigger trace after insert or update or delete on customer.customer_merge for each row execute function platform.trace();

alter table customer.customer_merge enable row level security;
create policy share on customer.customer_merge using (legal_entity_id = (select org.legal_entity()));
grant select, insert (customer_id, into_id, into_version, created_by), update (undone_at, undone_by) on customer.customer_merge to pharmaflow_app;

-- +goose Down
drop table customer.customer_merge;
drop function customer.merge_is_right();
