-- +goose Up
-- To whom the money of a PromptPay channel goes: a mobile phone, a tax number or ID card, or an e-Wallet (PAY-02). Null: the shop did not say, and there is no QR.
-- It may be the number of an ID card, and an entry of the audit log stays for ever. So an entry has the last four, and says apart from those that the number changed.
alter table org.pay_channel
  add column promptpay_id text constraint pay_channel_promptpay_id check (promptpay_id ~ '^(0[689][0-9]{8}|[0-9]{13}|[0-9]{15})$'),
  add column promptpay_last4 text generated always as (right(promptpay_id, 4)) stored,
  add constraint pay_channel_promptpay_only check (promptpay_id is null or method = 'promptpay');
create or replace trigger trace after insert or update or delete on org.pay_channel for each row
  execute function platform.trace('name', 'method', 'needs_reference', 'retired_at', 'promptpay_last4');
grant insert (promptpay_id), update (promptpay_id) on org.pay_channel to pharmaflow_app;

-- +goose Down
create or replace trigger trace after insert or update or delete on org.pay_channel for each row execute function platform.trace('name', 'method', 'needs_reference', 'retired_at');
alter table org.pay_channel drop constraint pay_channel_promptpay_only, drop column promptpay_last4, drop column promptpay_id;
