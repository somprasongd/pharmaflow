-- +goose Up
-- What the server made of a bill and of each line when the bill came (BIL-01/S43), next to what the device said. No row: it
-- could not tell, or the bill came before there was this table. Nothing here ever changes.
create table sale.sale_priced (
  shop_id  bigint not null default org.shop() references org.shop,
  id       bigint generated always as identity,
  sale_id  bigint not null,
  line_id  bigint, -- null: the whole bill
  total    bigint not null, -- satang: of a line before the discount of the bill, and of the bill after it
  discount bigint, -- satang: the part of the line in that discount. Null: not known, or this is the whole bill
  primary key (shop_id, id),
  foreign key (shop_id, sale_id) references sale.sale,
  foreign key (shop_id, line_id) references sale.sale_line,
  constraint sale_priced_once unique nulls not distinct (shop_id, sale_id, line_id)
);
create trigger keep before insert or update or delete on sale.sale_priced for each row execute function sale.keep();
alter table sale.sale_priced enable row level security;
create policy see on sale.sale_priced for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_priced for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (sale_id, line_id, total, discount) on sale.sale_priced to pharmaflow_app;

create index sale_sold on sale.sale (shop_id, device_id, sold_at); -- what a device sold after some moment
drop index sale.sale_sent_shop_id_event_id_idx; -- only of what had more than a bill can hold
create index sale_sent_event on sale.sale_sent (shop_id, event_id);

-- +goose Down
drop index sale.sale_sent_event, sale.sale_sold;
create index on sale.sale_sent (shop_id, event_id) where why = 'unknown_fields';
drop table sale.sale_priced;
