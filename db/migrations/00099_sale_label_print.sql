-- +goose Up
-- The labels that were really printed, with their bill, which says the legal entity (LBL-04, docs/design/06 section 3). What stood on them never changes. For whom they were is kept
-- apart, so that it can be removed one day while the labels stay.
create table sale.label_print (
  shop_id         bigint not null default org.shop() references org.shop,
  id              bigint generated always as identity,
  print_id        uuid not null, -- the device made it, so that the same print twice is one
  content_hash    bytea not null, -- of what came without the person, to tell another print with the same print_id. Never of the person: a name could be guessed from it after it is removed
  bill_event_id   uuid not null, -- of sale.sale, or for now only of sale.sale_sent, when nobody could read the bill. So no foreign key
  device_id       bigint not null default nullif(current_setting('pf.device_id', true), '')::bigint, -- that sent it
  printed_at      timestamptz, -- by the clock of the device, which may be wrong: see checks. Null: it was no time
  is_before_sale  boolean not null, -- from the cart, so printed_at is before sold_at of the bill
  staff_id        bigint, -- who printed, as the device said. No foreign key: there may be nobody with that number
  checks          text[] not null, -- why the time, who printed or the lines may be wrong. The constants of shift_event.go, sale.go and label_print.go say what each means
  shop_name text, shop_address text, shop_phone text, printed_day text, pharmacist text, -- as printed on each label. Null, here and in label_printed: it was left to write by hand
  has_person      boolean not null, -- somebody entered a name or an age. With no row in label_print_person: it was removed since
  created_at      timestamptz not null default now(),
  primary key (shop_id, id),
  foreign key (shop_id, device_id) references org.device,
  constraint label_print_once unique (shop_id, print_id)
);
create index on sale.label_print (shop_id, bill_event_id);
create table sale.label_printed ( -- one for each label
  shop_id    bigint not null default org.shop() references org.shop,
  id         bigint generated always as identity,
  print      bigint not null,
  line       integer check (line > 0), -- of the bill. Null: it was taken out of the cart after it was printed
  copies     integer not null check (copies > 0), is_reprint boolean not null, -- the device had printed one for this line before
  drug       text not null, generic text, strength text, quantity text, used_for text, dose text, frequency text, meal text, warning text,
  edited     text[] not null check (edited <@ '{used_for,dose,frequency,meal,warning}'), -- what somebody wrote over the text of the label
  label_code text, label_release integer, is_checked boolean, -- what the text came from, as the device knew it then: drugref.content or label.own_label, as OWN- and its id. All null: somebody wrote all of it
  primary key (shop_id, id),
  foreign key (shop_id, print) references sale.label_print,
  constraint label_printed_source check (num_nulls(label_code, label_release, is_checked) in (0, 3))
);
create index on sale.label_printed (shop_id, print);
create table sale.label_print_person (
  shop_id bigint not null default org.shop() references org.shop,
  id      bigint not null, -- of sale.label_print
  name    text, years integer check (years between 0 and 150), months integer check (months between 0 and 11), -- null: not known
  primary key (shop_id, id),
  foreign key (shop_id, id) references sale.label_print
);

-- +goose StatementBegin
create function sale.keep_label() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' and exists (select from sale.label_print p where p.shop_id = new.shop_id and p.id = coalesce(to_jsonb(new) ->> 'print', to_jsonb(new) ->> 'id')::bigint and p.created_at = now()) then
    return new; -- a part of a print of this transaction
  end if;
  if tg_op = 'DELETE' and tg_table_name = 'label_print_person' then
    return old;
  end if;
  raise exception 'a printed label stays as it is' using errcode = 'restrict_violation', constraint = 'label_print_stays';
end $$;
-- +goose StatementEnd
create trigger keep before update or delete on sale.label_print for each row execute function sale.keep_label();
create trigger keep before insert or update or delete on sale.label_printed for each row execute function sale.keep_label();
create trigger keep before insert or update or delete on sale.label_print_person for each row execute function sale.keep_label();
create trigger trace after delete on sale.label_print_person for each row execute function platform.trace(); -- without any value
alter table sale.label_print enable row level security;
alter table sale.label_printed enable row level security;
alter table sale.label_print_person enable row level security;
create policy see on sale.label_print for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.label_print for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on sale.label_printed for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.label_printed for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy see on sale.label_print_person for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on sale.label_print_person for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
-- The server may not remove a person yet: the job that does gets that right.
grant select, insert (print_id, content_hash, bill_event_id, printed_at, is_before_sale, staff_id, checks, shop_name, shop_address, shop_phone, printed_day, pharmacist, has_person) on sale.label_print to pharmaflow_app;
grant select, insert (print, line, copies, is_reprint, drug, generic, strength, quantity, used_for, dose, frequency, meal, warning, edited, label_code, label_release, is_checked) on sale.label_printed to pharmaflow_app;
grant select, insert (id, name, years, months) on sale.label_print_person to pharmaflow_app;

-- +goose Down
drop table sale.label_print_person, sale.label_printed, sale.label_print;
drop function sale.keep_label();
