-- +goose Up
-- What a shop received from a supplier (docs/design/05). It begins as a draft that people change. Once it is confirmed the
-- goods are in stock, and nothing in it changes any more. Money is in satang, and null means not known.
create table purchase.goods_receipt (
  shop_id        bigint not null default org.shop() references org.shop,
  id             bigint generated always as identity,
  status         text not null default 'draft' check (status in ('draft', 'discarded', 'confirmed')),
  request_key    uuid not null, -- of the request that began it, so that the same one twice begins one
  supplier_id    bigint references purchase.supplier, -- a foreign key does not see row security: the server looks whether it is of the group
  bill_no        text check (org.is_detail(bill_no, 100)),
  received_date  date check (received_date >= '2000-01-01' and received_date < '2400-01-01'),
  due_date       date check (due_date >= '2000-01-01' and due_date < '2400-01-01'),
  tax_mode       text check (tax_mode in ('none', 'included', 'added')),
  vat_rate       integer check (vat_rate between 1 and 10000), -- hundredths of a percent. Once confirmed: the one that the costs come from
  vat_registered boolean, -- whether the shop was when it confirmed
  bill_discount  bigint check (bill_discount between 0 and 1000000000),
  device_code    text,
  period         text check (period ~ '^[0-9]{4}-[0-9]{2}$'), -- the Buddhist year and the month in which it was confirmed
  running_no     integer check (running_no > 0),
  receipt_no     text generated always as ('RC-' || period || '-' || device_code || '-' || lpad(running_no::text, greatest(6, length(running_no::text)), '0')) stored,
  confirmed_at   timestamptz,
  confirmed_by   bigint references org.staff,
  version        integer not null default 0,
  created_at     timestamptz not null default now(),
  created_by     bigint not null references org.staff,
  updated_at     timestamptz not null default now(),
  updated_by     bigint not null references org.staff,
  primary key (shop_id, id),
  constraint goods_receipt_begun_once unique (shop_id, request_key),
  constraint goods_receipt_no_once unique (shop_id, device_code, period, running_no),
  constraint goods_receipt_rate_of_tax check (tax_mode is distinct from 'none' or vat_rate is null),
  constraint goods_receipt_confirmed_whole check (num_nonnulls(device_code, period, running_no, confirmed_at, confirmed_by) = case status when 'confirmed' then 5 else 0 end
    and (status <> 'confirmed' or num_nonnulls(supplier_id, received_date) = 2))
);
create index on purchase.goods_receipt (shop_id, supplier_id);

-- One lot of one product. unit_name, unit_factor and base_unit are the unit as the person saw it who typed the quantity, also
-- when somebody changed it meanwhile. Then the receipt cannot be confirmed until they have seen the new one.
create table purchase.goods_receipt_line (
  shop_id       bigint not null default org.shop() references org.shop,
  id            bigint generated always as identity,
  receipt_id    bigint not null,
  position      integer not null check (position > 0),
  product_id    bigint not null references catalog.product,
  unit_id       bigint references catalog.product_unit,
  unit_name     text check (org.is_detail(unit_name, 50)),
  unit_factor   integer check (unit_factor > 0),
  base_unit     text check (org.is_detail(base_unit, 50)),
  qty           integer check (qty between 0 and 1000000), -- bought, in the unit
  free_qty      integer check (free_qty between 0 and 1000000), -- what came free is told apart: the register of what was bought needs it
  line_total    bigint check (line_total between 0 and 1000000000), -- as the bill says, before line_discount
  line_discount bigint check (line_discount between 0 and 1000000000),
  cost_net      bigint check (cost_net >= 0), -- of all of it, with what came free. Null in a draft, and when nobody can tell
  lot_no        text check (org.is_detail(lot_no, 50)),
  mfg_date      date check (mfg_date >= '2000-01-01' and mfg_date < '2400-01-01'),
  exp_date      date check (exp_date >= '2000-01-01' and exp_date < '2400-01-01'),
  created_at    timestamptz not null default now(),
  created_by    bigint not null references org.staff,
  updated_at    timestamptz not null default now(),
  updated_by    bigint not null references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, receipt_id) references purchase.goods_receipt,
  unique (shop_id, receipt_id, position),
  constraint goods_receipt_line_whole_unit check (num_nonnulls(unit_id, unit_name, unit_factor, base_unit) in (0, 4))
);

-- +goose StatementBegin
create function purchase.keep_receipt() returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status <> 'draft' then
    raise exception 'a receipt that is not a draft any more stays as it is' using errcode = 'restrict_violation', constraint = 'goods_receipt_stays';
  end if;
  return case tg_op when 'DELETE' then old else new end;
end $$;
-- +goose StatementEnd
create trigger keep_receipt before update or delete on purchase.goods_receipt for each row execute function purchase.keep_receipt();

-- It locks the receipt first, so nothing comes into one that is being confirmed.
-- +goose StatementBegin
create function purchase.keep_receipt_lines() returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (with r as materialized (select g.status from purchase.goods_receipt g
      where (g.shop_id, g.id) in ((old.shop_id, old.receipt_id), (new.shop_id, new.receipt_id)) for share)
    select from r where r.status <> 'draft') then
    raise exception 'a receipt that is not a draft any more stays as it is' using errcode = 'restrict_violation', constraint = 'goods_receipt_stays';
  end if;
  return case tg_op when 'DELETE' then old else new end;
end $$;
-- +goose StatementEnd
create trigger keep_receipt_lines before insert or update or delete on purchase.goods_receipt_line for each row execute function purchase.keep_receipt_lines();

-- Not the money: who may read the audit log need not see costs, and a row that is confirmed keeps it.
create trigger trace after update or delete on purchase.goods_receipt for each row execute function platform.trace('status', 'supplier_id', 'bill_no',
  'received_date', 'due_date', 'tax_mode', 'vat_rate', 'vat_registered', 'receipt_no', 'confirmed_at', 'confirmed_by');
create trigger trace after update or delete on purchase.goods_receipt_line for each row execute function platform.trace('receipt_id', 'position', 'product_id',
  'unit_id', 'unit_name', 'unit_factor', 'base_unit', 'qty', 'free_qty', 'lot_no', 'mfg_date', 'exp_date');

alter table purchase.goods_receipt enable row level security;
alter table purchase.goods_receipt_line enable row level security;
create policy see on purchase.goods_receipt for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on purchase.goods_receipt for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on purchase.goods_receipt for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on purchase.goods_receipt_line for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on purchase.goods_receipt_line for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on purchase.goods_receipt_line for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy remove on purchase.goods_receipt_line for delete using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (request_key, created_by, updated_by), update (status, supplier_id, bill_no, received_date, due_date, tax_mode, vat_rate, vat_registered, bill_discount,
  device_code, period, running_no, confirmed_at, confirmed_by, version, updated_at, updated_by) on purchase.goods_receipt to pharmaflow_app;
grant select, delete, insert (receipt_id, position, product_id, unit_id, unit_name, unit_factor, base_unit, qty, free_qty, line_total, line_discount, lot_no, mfg_date, exp_date, created_by, updated_by),
  update (product_id, unit_id, unit_name, unit_factor, base_unit, qty, free_qty, line_total, line_discount, cost_net, lot_no, mfg_date, exp_date, updated_at, updated_by)
  on purchase.goods_receipt_line to pharmaflow_app;

-- Whether goods are said to have come on a day that is still to come, by the Thai day. No when the day is not known.
create function purchase.is_future(received date) returns boolean language sql stable
  return coalesce($1 > org.today(), false);

-- The part of the number of a receipt that says when: the Buddhist year and the month of the Thai day of today.
create function purchase.period_now() returns text language sql stable
  return (extract(year from org.today())::integer + 543)::text || to_char(org.today(), '-MM');
grant execute on function purchase.is_future(date), purchase.period_now() to pharmaflow_app;

-- +goose Down
drop table purchase.goods_receipt_line, purchase.goods_receipt;
drop function purchase.keep_receipt(), purchase.keep_receipt_lines(), purchase.is_future(date), purchase.period_now();
