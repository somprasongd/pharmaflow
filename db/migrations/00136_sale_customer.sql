-- +goose Up
-- Whom a bill is for (CUS-02, docs/design/12-api-design.md section 9): only the key of the file, no name and nothing about health.
create table sale.sale_customer (
  shop_id         bigint not null default org.shop() references org.shop,
  sale_id         bigint not null,
  role            text not null check (role in ('patient', 'buyer')), -- who takes the goods, and who bought them for somebody else
  legal_entity_id bigint not null default org.legal_entity(),
  customer_key    uuid not null, -- as the bill says. No foreign key: a bill may come before its customer, and is never refused
  primary key (shop_id, sale_id, role),
  foreign key (shop_id, sale_id) references sale.sale,
  foreign key (legal_entity_id, shop_id) references org.shop (legal_entity_id, id)
);
create index on sale.sale_customer (shop_id, customer_key);
create trigger keep before insert or update or delete on sale.sale_customer for each row execute function sale.keep();
alter table sale.sale_customer enable row level security;
create policy see on sale.sale_customer for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_customer for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (sale_id, role, customer_key) on sale.sale_customer to pharmaflow_app;

-- +goose Down
drop table sale.sale_customer;
