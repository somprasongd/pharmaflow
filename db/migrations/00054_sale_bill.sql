-- +goose Up
-- Bills that devices made (BIL-01, docs/design/05). The goods are gone already, so no bill is refused: what cannot be right
-- is null in the columns, stays in content as it was sent, and has its reason in sale.sale_check. Nothing here ever changes.
create table sale.sale (
  shop_id          bigint not null default org.shop() references org.shop,
  id               bigint generated always as identity,
  legal_entity_id  bigint not null default org.legal_entity(),
  event_id         uuid not null, -- the device made it, so that the same bill twice is one
  device_id        bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint, -- that sent it
  content          json not null, -- all that the device sent. json and not jsonb, which refuses some texts
  bill_no          text not null check (char_length(bill_no) <= 100), -- not unique: a device that uses one twice sold twice
  sold_at          timestamptz, -- by the clock of the device
  seller_id        bigint, -- as the device said. No foreign key: there may be nobody with that number
  total            bigint, -- satang, as the device said, right or wrong
  -- The shop as the device knew it when it sold. Null: not known. vat_rate is in hundredths of a percent.
  shop_name text, legal_name text, address_short text, tax_address text, phone text, license_no text, tax_id text, tax_branch text, vat_registered boolean, vat_rate integer,
  created_at       timestamptz not null default now(), -- when the server got it
  created_by       bigint default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff,
  primary key (shop_id, id),
  foreign key (legal_entity_id, shop_id) references org.shop (legal_entity_id, id),
  foreign key (shop_id, device_id) references org.device,
  constraint sale_once unique (shop_id, event_id)
);
create index on sale.sale (shop_id, device_id, bill_no);

create table sale.sale_line (
  shop_id      bigint not null default org.shop() references org.shop,
  id           bigint generated always as identity,
  sale_id      bigint not null,
  position     integer not null check (position > 0),
  product_id   bigint references catalog.product, -- null: the group has no such product
  printed_name text not null, unit_name text not null,
  factor       integer not null, qty integer not null, -- how many of the base unit are in one, and how many of the unit, as the device said
  qty_base     integer check (qty_base > 0), -- null: qty and factor cannot be right
  total bigint, discount bigint, -- satang: before the discount of the bill, and the part of the line in that
  primary key (shop_id, id),
  foreign key (shop_id, sale_id) references sale.sale,
  unique (shop_id, sale_id, position)
);

-- What the line took from lots when the bill came. What it lacked has no row here: it is in stock.backorder.
create table sale.sale_line_lot (
  shop_id   bigint not null default org.shop() references org.shop,
  line_id   bigint not null,
  lot_id    bigint not null,
  qty_base  integer not null check (qty_base > 0),
  unit_cost numeric check (unit_cost >= 0), -- satang for one of the base unit. Null: not known
  primary key (shop_id, line_id, lot_id),
  foreign key (shop_id, line_id) references sale.sale_line,
  foreign key (shop_id, lot_id) references stock.lot
);

create table sale.sale_payment ( -- in cash. PAY-01 adds the other ways
  shop_id  bigint not null default org.shop() references org.shop,
  id       bigint generated always as identity,
  sale_id  bigint not null,
  amount bigint, tendered bigint, change bigint, -- satang, as the device said
  primary key (shop_id, id),
  foreign key (shop_id, sale_id) references sale.sale
);
create index on sale.sale_payment (shop_id, sale_id);

-- Why somebody has to look at a bill, one row for each reason. The constants in internal/modules/sale and those of
-- internal/modules/stock say what each word means. Any word is taken: a new one must not refuse a bill.
create table sale.sale_check (
  shop_id bigint not null default org.shop() references org.shop,
  id      bigint generated always as identity,
  sale_id bigint not null,
  line_id bigint, -- null: the whole bill
  why     text not null,
  primary key (shop_id, id),
  foreign key (shop_id, sale_id) references sale.sale,
  foreign key (shop_id, line_id) references sale.sale_line,
  constraint sale_check_once unique nulls not distinct (shop_id, sale_id, line_id, why)
);

-- What came with the event_id of a bill and says something else. It moved nothing. Somebody has to look at each.
create table sale.sale_other (
  shop_id      bigint not null default org.shop() references org.shop,
  id           bigint generated always as identity,
  sale_id      bigint not null, -- the bill that came first
  device_id    bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint,
  content      json not null,
  content_hash bytea not null,
  created_at   timestamptz not null default now(),
  created_by   bigint default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff,
  primary key (shop_id, id),
  foreign key (shop_id, sale_id) references sale.sale,
  foreign key (shop_id, device_id) references org.device,
  constraint sale_other_once unique (shop_id, sale_id, content_hash)
);

-- +goose StatementBegin
create function sale.keep() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' and (select s.created_at from sale.sale s where s.shop_id = new.shop_id and s.id = coalesce((to_jsonb(new) ->> 'sale_id')::bigint,
    (select l.sale_id from sale.sale_line l where l.shop_id = new.shop_id and l.id = (to_jsonb(new) ->> 'line_id')::bigint))) = now() then
    return new; -- a part of a bill of this transaction
  end if;
  raise exception 'a bill stays as it is' using errcode = 'restrict_violation', constraint = 'sale_stays';
end $$;
-- +goose StatementEnd
create trigger keep before update or delete on sale.sale for each row execute function sale.keep();
create trigger keep before insert or update or delete on sale.sale_line for each row execute function sale.keep();
create trigger keep before insert or update or delete on sale.sale_line_lot for each row execute function sale.keep();
create trigger keep before insert or update or delete on sale.sale_payment for each row execute function sale.keep();
create trigger keep before insert or update or delete on sale.sale_check for each row execute function sale.keep();
create trigger keep before update or delete on sale.sale_other for each row execute function sale.keep();
alter table sale.sale enable row level security;
alter table sale.sale_line enable row level security;
alter table sale.sale_line_lot enable row level security;
alter table sale.sale_payment enable row level security;
alter table sale.sale_check enable row level security;
alter table sale.sale_other enable row level security;
create policy see on sale.sale for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on sale.sale_line for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_line for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on sale.sale_line_lot for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_line_lot for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on sale.sale_payment for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_payment for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on sale.sale_check for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_check for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on sale.sale_other for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_other for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
-- Who, when, which device and which legal entity come from the transaction. The server cannot say others.
grant select, insert (event_id, content, bill_no, sold_at, seller_id, total, shop_name, legal_name, address_short, tax_address, phone, license_no, tax_id,
  tax_branch, vat_registered, vat_rate) on sale.sale to pharmaflow_app;
grant select, insert (sale_id, position, product_id, printed_name, unit_name, factor, qty, qty_base, total, discount) on sale.sale_line to pharmaflow_app;
grant select, insert (line_id, lot_id, qty_base, unit_cost) on sale.sale_line_lot to pharmaflow_app;
grant select, insert (sale_id, amount, tendered, change) on sale.sale_payment to pharmaflow_app;
grant select, insert (sale_id, line_id, why) on sale.sale_check to pharmaflow_app;
grant select, insert (sale_id, content, content_hash) on sale.sale_other to pharmaflow_app;

-- +goose Down
drop table sale.sale_other, sale.sale_check, sale.sale_payment, sale.sale_line_lot, sale.sale_line, sale.sale;
drop function sale.keep();
