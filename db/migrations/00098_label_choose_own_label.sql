-- +goose Up
-- A pharmacist may also choose a label that the shop wrote, of the same product and legal entity. One of the two, or neither when nobody wants the choice any more.
alter table label.own_label add constraint own_label_of_product unique (legal_entity_id, product_id, id);
alter table label.product_label add column own_label_id bigint,
  add constraint product_label_own foreign key (legal_entity_id, product_id, own_label_id) references label.own_label (legal_entity_id, product_id, id),
  add constraint product_label_of_one check (num_nonnulls(code, own_label_id) < 2);
grant insert (own_label_id), update (own_label_id) on label.product_label to pharmaflow_app;
drop trigger trace on label.product_label;
create trigger trace after insert or update or delete on label.product_label for each row execute function platform.trace('product_id', 'audience', 'code', 'own_label_id', 'chosen_at', 'chosen_by');

-- +goose Down
drop trigger trace on label.product_label;
create trigger trace after insert or update or delete on label.product_label for each row execute function platform.trace('product_id', 'audience', 'code', 'chosen_at', 'chosen_by');
alter table label.product_label drop column own_label_id;
alter table label.own_label drop constraint own_label_of_product;
