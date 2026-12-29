-- +goose Up
-- What the owner may look at later, and nobody has to close (docs/adr/0040-block-warn-or-review-later.md). The server finds it when the bill
-- comes, one row for each thing. It is no reason of sale.sale_check, so the bill does not wait for people. Nothing here ever changes.
create table sale.sale_review (
  shop_id  bigint not null default org.shop() references org.shop,
  id       bigint generated always as identity,
  sale_id  bigint not null,
  line_id  bigint, -- null: the whole bill
  topic    text not null, -- discount: over the ceiling of who gave it, and nobody approved it. Any word is taken, as in sale.sale_check
  staff_id bigint, -- who did it, as the bill says. Null: it does not say, or the number is of somebody else since the server was restored
  amount   bigint check (amount > 0), -- satang, of a discount: how much less. Null: not known
  primary key (shop_id, id),
  foreign key (shop_id, sale_id) references sale.sale,
  foreign key (shop_id, line_id) references sale.sale_line,
  constraint sale_review_once unique nulls not distinct (shop_id, sale_id, line_id, topic)
);
create trigger keep before insert or update or delete on sale.sale_review for each row execute function sale.keep();
alter table sale.sale_review enable row level security;
create policy see on sale.sale_review for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.sale_review for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert (sale_id, line_id, topic, staff_id, amount) on sale.sale_review to pharmaflow_app;

-- +goose Down
drop table sale.sale_review;
