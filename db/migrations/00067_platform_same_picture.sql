-- +goose Up
-- Whether a picture of a product of the group of the transaction has this content, also one that was let go since. Its name in
-- the storage comes from the content (PRD-01/S92).
create function platform.same_picture(id bigint, storage_key text) returns boolean
  language sql stable security definer set search_path = '' as $$
  select exists (select from platform.file_object f
    where f.id = $1 and f.storage_key = $2 and f.kind = 'product_picture' and f.organization_id = org.organization()) $$;
revoke execute on function platform.same_picture(bigint, text) from public;
grant execute on function platform.same_picture(bigint, text) to pharmaflow_app;

-- +goose Down
drop function platform.same_picture(bigint, text);
