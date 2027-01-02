-- +goose Up
-- What customers said about their health (CUS-01/S30, docs/design/04 section 5). The server may only read it, and nothing writes it before there is a consent
-- to check (issue 55). Nobody was asked: no row. Asked and did not know: no row either.
-- The audit log stays for ever, and the name of a table alone would tell it that somebody has an allergy. So these rows say themselves who did what, when,
-- where and why, they never change but for the columns that customer.only_once lets through, and only a confirmation leaves an entry (docs/design/05 rule 15).

-- Refuses every change but the first one of the columns that the trigger names. The first of those is set whenever one is.
-- +goose StatementBegin
create function customer.only_once() returns trigger language plpgsql set search_path = '' as $$
begin
  if to_jsonb(old) - coalesce(tg_argv, '{}') is distinct from to_jsonb(new) - coalesce(tg_argv, '{}') or to_jsonb(old) ->> tg_argv[0] is not null then
    raise exception 'this row does not change, or not again' using errcode = 'check_violation', constraint = tg_table_name || '_kept', schema = tg_table_schema, table = tg_table_name;
  end if;
  return new;
end $$;
-- +goose StatementEnd

-- One answer about one thing.
create table customer.customer_asked (
  id                  bigint generated always as identity primary key,
  legal_entity_id     bigint not null default org.legal_entity() references org.legal_entity,
  customer_id         bigint not null, -- who takes the drug, not who buys it
  about               text not null check (about not like 'allergy\_%'), -- allergy, medicine, or a topic of the central data. An allergy to a group is a row of customer_allergy
  topic               text generated always as (case when about not in ('allergy', 'medicine') then about end) stored references drugref.warning_topic,
  is_yes              boolean not null, -- false: asked, and there is none
  asked_at            timestamptz not null, -- not when it came to the server. The last one counts, so none may be from a clock that is ahead
  asked_by            bigint not null references org.staff,
  asked_at_shop_id    bigint not null default org.shop(),
  device_id           bigint, -- null: not known
  created_at          timestamptz not null default now(),
  confirmed_at        timestamptz, -- by a pharmacist. Null: that waits
  confirmed_by        bigint references org.staff,
  confirmed_shop_id   bigint,
  confirmed_device_id bigint, -- null: not known
  unique (legal_entity_id, customer_id, id, about, is_yes),
  foreign key (legal_entity_id, customer_id) references customer.customer (legal_entity_id, id),
  foreign key (legal_entity_id, asked_at_shop_id) references org.shop (legal_entity_id, id),
  foreign key (asked_at_shop_id, device_id) references org.device (shop_id, id),
  foreign key (legal_entity_id, confirmed_shop_id) references org.shop (legal_entity_id, id),
  foreign key (confirmed_shop_id, confirmed_device_id) references org.device (shop_id, id),
  constraint customer_asked_not_ahead check (asked_at <= created_at),
  constraint customer_asked_confirmed_by_one check (num_nonnulls(confirmed_at, confirmed_by, confirmed_shop_id) in (0, 3) and (confirmed_device_id is null or confirmed_at is not null))
);

-- What somebody may not take. It counts until a pharmacist ends it: no later answer does that.
create table customer.customer_allergy (
  id               bigint generated always as identity primary key,
  legal_entity_id  bigint not null default org.legal_entity() references org.legal_entity,
  customer_id      bigint not null,
  asked_id         bigint, -- null: it came from another program
  about            text not null default 'allergy' check (about = 'allergy'),
  is_yes           boolean not null default true check (is_yes),
  ingredient_id    bigint references drugref.ingredient,
  drug_group       text references drugref.warning_topic check (drug_group like 'allergy\_%'),
  raw_text         text check (org.is_detail(raw_text, 200)), -- as it was said
  created_at       timestamptz not null default now(),
  created_by       bigint not null references org.staff,
  created_shop_id  bigint not null default org.shop(),
  device_id        bigint, -- null: not known
  ended_at         timestamptz, -- null: it counts
  ended_by         bigint references org.staff,
  ended_shop_id    bigint,
  ended_device_id  bigint, -- null: not known
  ended_reason     text check (org.is_detail(ended_reason, 200)),
  foreign key (legal_entity_id, customer_id) references customer.customer (legal_entity_id, id),
  constraint customer_allergy_of_a_yes foreign key (legal_entity_id, customer_id, asked_id, about, is_yes) references customer.customer_asked (legal_entity_id, customer_id, id, about, is_yes),
  foreign key (legal_entity_id, created_shop_id) references org.shop (legal_entity_id, id),
  foreign key (created_shop_id, device_id) references org.device (shop_id, id),
  foreign key (legal_entity_id, ended_shop_id) references org.shop (legal_entity_id, id),
  foreign key (ended_shop_id, ended_device_id) references org.device (shop_id, id),
  constraint customer_allergy_of_something check (num_nonnulls(ingredient_id, drug_group, raw_text) > 0),
  constraint customer_allergy_ended_by_one check (num_nonnulls(ended_at, ended_by, ended_shop_id, ended_reason) in (0, 4) and (ended_device_id is null or ended_at is not null))
);
create index on customer.customer_allergy (customer_id);

-- What somebody takes, as they said that time. When and where that was is in customer_asked.
create table customer.customer_medicine (
  id              bigint generated always as identity primary key,
  legal_entity_id bigint not null default org.legal_entity() references org.legal_entity,
  customer_id     bigint not null,
  asked_id        bigint not null,
  about           text not null default 'medicine' check (about = 'medicine'),
  is_yes          boolean not null default true check (is_yes),
  ingredient_id   bigint references drugref.ingredient,
  raw_text        text check (org.is_detail(raw_text, 200)), -- as it was said
  created_at      timestamptz not null default now(),
  created_by      bigint not null default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff, -- who works here. Nobody else may be written down
  foreign key (legal_entity_id, customer_id, asked_id, about, is_yes) references customer.customer_asked (legal_entity_id, customer_id, id, about, is_yes),
  constraint customer_medicine_of_something check (num_nonnulls(ingredient_id, raw_text) > 0)
);
create index on customer.customer_medicine (asked_id);

-- Who looked at what of which file. The same row whether there is anything in the file or not. It goes together with the file when a customer asks for that.
create table customer.health_access_log (
  id                bigint generated always as identity primary key,
  legal_entity_id   bigint not null default org.legal_entity() references org.legal_entity,
  customer_id       bigint not null,
  about             text not null check (about in ('allergies', 'health')), -- health: conditions, and what somebody takes
  opened_at         timestamptz not null default now(),
  opened_by         bigint not null default nullif(current_setting('pf.staff_id', true), '')::bigint references org.staff, -- the server cannot say another one
  opened_at_shop_id bigint not null default org.shop(),
  device_id         bigint default nullif(current_setting('pf.device_id', true), '')::bigint, -- null: not known
  foreign key (legal_entity_id, customer_id) references customer.customer (legal_entity_id, id),
  foreign key (legal_entity_id, opened_at_shop_id) references org.shop (legal_entity_id, id),
  foreign key (opened_at_shop_id, device_id) references org.device (shop_id, id)
);

create trigger only_once before update on customer.customer_asked for each row execute function customer.only_once('confirmed_at', 'confirmed_by', 'confirmed_shop_id', 'confirmed_device_id', 'topic'); -- PostgreSQL makes the topic, after this
create trigger only_once before update on customer.customer_allergy for each row execute function customer.only_once('ended_at', 'ended_by', 'ended_shop_id', 'ended_device_id', 'ended_reason');
create trigger only_once before update on customer.customer_medicine for each row execute function customer.only_once();
create trigger only_once before update on customer.health_access_log for each row execute function customer.only_once();
create trigger trace after update on customer.customer_asked for each row execute function platform.trace();

alter table customer.customer_asked enable row level security;
alter table customer.customer_allergy enable row level security;
alter table customer.customer_medicine enable row level security;
alter table customer.health_access_log enable row level security;
create policy share on customer.customer_asked using (legal_entity_id = (select org.legal_entity()));
create policy share on customer.customer_allergy using (legal_entity_id = (select org.legal_entity()));
create policy share on customer.customer_medicine using (legal_entity_id = (select org.legal_entity()));
create policy share on customer.health_access_log using (legal_entity_id = (select org.legal_entity()));
grant select on customer.customer_asked, customer.customer_allergy, customer.customer_medicine to pharmaflow_app;
grant insert (customer_id, about) on customer.health_access_log to pharmaflow_app;

-- +goose Down
drop table customer.health_access_log, customer.customer_medicine, customer.customer_allergy, customer.customer_asked;
drop function customer.only_once();
