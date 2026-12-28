-- +goose Up
-- Who used a device when it sold a bill (BIL-01/S183): asked once for each bill. No series: under row security nothing searches an index by coalesce.
create index staff_unlock_of_device on org.staff_unlock (shop_id, device_id, unlocked_at);
create index device_event_screen on org.device_event (shop_id, device_id, device_seq) where kind in ('unlock', 'lock');
create index device_event_screen_at on org.device_event (shop_id, device_id, happened_at) where kind in ('unlock', 'lock');

-- +goose Down
drop index org.device_event_screen_at, org.device_event_screen, org.staff_unlock_of_device;
