-- +goose Up
-- What customers brought back of a bill, and the money that they got for it (BIL-03, docs/design/02 section 3). The bill stays as it was,
-- and nothing here ever changes.
create table sale.sale_return (
  shop_id         bigint not null default org.shop() references org.shop,
  id              bigint generated always as identity,
  legal_entity_id bigint not null default org.legal_entity(),
  sale_id         bigint not null,
  n               integer not null check (n > 0), -- counts those of the bill
  return_no       text not null, -- RF, the number of the bill and n. As the number of a bill it may be there twice
  event_id        uuid not null, -- the same request twice is one
  content_hash    bytea not null, -- of what was asked, to tell another request with the same event_id
  reason          text not null check (org.is_detail(reason, 200)), -- it may say something about health, so only who may refund gets it, and no log, entry of the trace or movement of the stock has it
  amount          bigint not null check (amount >= 0), -- satang. More or less than the lines together: what the bill was rounded by when it was paid
  is_void         boolean not null default false, -- the whole bill was cancelled. Goods and money are as in any other
  series          text check (char_length(series) <= 20), -- with device_seq, its place among what the device did, as in sale.sale_sent. Null: it has none
  device_seq      bigint check (device_seq > 0),
  device_id       bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint,
  created_at      timestamptz not null default now(),
  created_by      bigint not null default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff,
  primary key (shop_id, id),
  foreign key (legal_entity_id, shop_id) references org.shop (legal_entity_id, id),
  foreign key (shop_id, sale_id) references sale.sale,
  foreign key (shop_id, device_id) references org.device,
  constraint sale_return_once unique (shop_id, event_id),
  constraint sale_return_in_order unique (shop_id, sale_id, n)
);
create table sale.sale_return_line ( -- one for each lot and condition
  shop_id   bigint not null default org.shop() references org.shop,
  id        bigint generated always as identity,
  return_id bigint not null,
  line_id   bigint not null, -- of the bill
  lot_id    bigint not null,
  qty_base  integer not null check (qty_base > 0),
  condition text not null check (condition in ('sellable', 'unchecked', 'unsellable')), -- the first went back to the lot, the others are kept apart
  amount    bigint not null check (amount >= 0), -- satang: its part of what the line came to after all discounts
  primary key (shop_id, id),
  foreign key (shop_id, return_id) references sale.sale_return,
  foreign key (shop_id, line_id) references sale.sale_line,
  foreign key (shop_id, lot_id) references stock.lot,
  constraint sale_return_line_once unique (shop_id, return_id, line_id, lot_id, condition)
);
create index on sale.sale_return_line (shop_id, line_id);
create table sale.sale_return_payment (
  shop_id   bigint not null default org.shop() references org.shop,
  id        bigint generated always as identity,
  return_id bigint not null,
  method    text not null check (method in ('cash', 'promptpay', 'transfer', 'card', 'other')),
  channel   text check (char_length(channel) <= 100), -- what the shop calls it. Null: nobody said
  amount    bigint not null check (amount > 0), -- satang
  primary key (shop_id, id),
  foreign key (shop_id, return_id) references sale.sale_return
);
create index on sale.sale_return_payment (shop_id, return_id);

-- +goose StatementBegin
create function sale.keep_return() returns trigger language plpgsql set search_path = '' as $$
declare
  of sale.sale_return;
begin
  if tg_op = 'INSERT' then -- only of a part: a return has no return_id
    select r.* into of from sale.sale_return r where r.shop_id = new.shop_id and r.id = new.return_id;
    if of.created_at = now() then -- a return of this transaction
      if tg_table_name = 'sale_return_line' then
        if not exists (select from sale.sale_line l where l.shop_id = new.shop_id and l.id = new.line_id and l.sale_id = of.sale_id) then
          raise exception 'this belongs to another bill' using errcode = 'restrict_violation', constraint = 'sale_return_line_of_bill';
        end if;
      end if;
      return new;
    end if;
  end if;
  raise exception 'a return stays as it is' using errcode = 'restrict_violation', constraint = 'sale_return_stays';
end $$;
-- +goose StatementEnd
create trigger keep before update or delete on sale.sale_return for each row execute function sale.keep_return();
create trigger keep before insert or update or delete on sale.sale_return_line for each row execute function sale.keep_return();
create trigger keep before insert or update or delete on sale.sale_return_payment for each row execute function sale.keep_return();
-- Not the reason: it may say something about health, and the row keeps it.
create trigger trace after insert or update or delete on sale.sale_return for each row execute function platform.trace('sale_id', 'n', 'amount', 'is_void');
alter table sale.sale_return enable row level security;
alter table sale.sale_return_line enable row level security;
alter table sale.sale_return_payment enable row level security;
create policy see on sale.sale_return for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_return for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on sale.sale_return_line for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_return_line for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on sale.sale_return_payment for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_return_payment for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (sale_id, n, return_no, event_id, content_hash, reason, amount, is_void, series, device_seq) on sale.sale_return to pharmaflow_app;
grant select, insert (return_id, line_id, lot_id, qty_base, condition, amount) on sale.sale_return_line to pharmaflow_app;
grant select, insert (return_id, method, channel, amount) on sale.sale_return_payment to pharmaflow_app;

-- +goose Down
drop table sale.sale_return_payment, sale.sale_return_line, sale.sale_return;
drop function sale.keep_return();
