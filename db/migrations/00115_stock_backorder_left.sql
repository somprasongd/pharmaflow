-- +goose Up
-- Goods of a backorder that a customer brought back do not wait for a lot any more (BUY-04, from S8 on). Rows are only added, and no lot moves: the goods never were in one.
create table stock.backorder_drop (
  shop_id      bigint not null default org.shop() references org.shop,
  id           bigint generated always as identity,
  backorder_id bigint not null,
  qty          integer not null check (qty > 0), -- in the base unit
  ref          text not null check (ref ~ '^[a-z_]+\.[a-z_]+:[1-9][0-9]*$'), -- the document that says so, such as sale.sale_return:17
  created_at   timestamptz not null default now(),
  created_by   bigint references org.staff, -- null: a device sent it later
  primary key (shop_id, id),
  foreign key (shop_id, backorder_id) references stock.backorder,
  constraint backorder_drop_once unique (shop_id, backorder_id, ref)
);

-- What still waits of each backorder. Only stock.count_left writes it, so it is always the backorder less what filled it and what was dropped, and never below 0 whoever comes at the same moment.
create table stock.backorder_left (
  shop_id      bigint not null references org.shop,
  backorder_id bigint not null,
  qty          integer not null constraint backorder_left_not_negative check (qty >= 0),
  primary key (shop_id, backorder_id),
  foreign key (shop_id, backorder_id) references stock.backorder
);
insert into stock.backorder_left (shop_id, backorder_id, qty)
select b.shop_id, b.id, b.qty + coalesce((select sum(m.qty_delta) from stock.stock_movement m where m.shop_id = b.shop_id and m.backorder_id = b.id), 0) from stock.backorder b;

-- It runs as the owner, as stock.apply_movement does. The row has passed the row security of its own table, so it is of the shop of this transaction.
-- +goose StatementBegin
create function stock.count_left() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'backorder' then
    insert into stock.backorder_left (shop_id, backorder_id, qty) values (new.shop_id, new.id, new.qty);
  elsif tg_table_name = 'backorder_drop' then
    update stock.backorder_left l set qty = l.qty - new.qty where l.shop_id = new.shop_id and l.backorder_id = new.backorder_id;
  else
    update stock.backorder_left l set qty = l.qty + new.qty_delta where l.shop_id = new.shop_id and l.backorder_id = new.backorder_id;
  end if;
  return null;
end $$;
-- +goose StatementEnd
create trigger count_left after insert on stock.backorder for each row execute function stock.count_left();
create trigger count_left after insert on stock.backorder_drop for each row execute function stock.count_left();
create trigger count_left after insert on stock.stock_movement for each row when (new.backorder_id is not null) execute function stock.count_left();

alter table stock.backorder_drop enable row level security;
alter table stock.backorder_left enable row level security;
create policy see on stock.backorder_drop for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on stock.backorder_drop for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on stock.backorder_left for select using (shop_id = any ((select org.shops())::bigint[]));
grant select, insert on stock.backorder_drop to pharmaflow_app;
grant select on stock.backorder_left to pharmaflow_app;

-- +goose Down
drop trigger count_left on stock.stock_movement;
drop trigger count_left on stock.backorder;
drop table stock.backorder_drop, stock.backorder_left;
drop function stock.count_left();
