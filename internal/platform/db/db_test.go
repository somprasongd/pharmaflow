package db_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math/big"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// removeNewest makes the database forget its newest migration, and says which. The one before it can have any lower number.
const removeNewest = "delete from goose_db_version where version_id = (select max(version_id) from goose_db_version) returning version_id::text"

func TestMigrateFromEmpty(t *testing.T) {
	ctx, d := t.Context(), dbtest.Empty(t)
	if err := db.Check(ctx, d.App); !errors.Is(err, db.ErrBehind) {
		t.Fatalf("empty database: got %v, want ErrBehind", err)
	}
	if n, err := db.Migrate(ctx, d.Owner); err != nil || n == 0 {
		t.Fatalf("first run: %d applied, %v", n, err)
	}
	if err := db.Check(ctx, d.App); err != nil {
		t.Fatalf("after migrate: %v", err)
	}
	removed := list(t, d.Owner, removeNewest)[0]
	if err := db.Check(ctx, d.App); !errors.Is(err, db.ErrBehind) {
		t.Fatalf("db/S13 one migration is missing: got %v, want ErrBehind", err)
	}
	exec(t, d.Owner, "insert into goose_db_version (version_id, is_applied) values ("+removed+", true)")
	exec(t, d.Owner, "revoke all on goose_db_version from pharmaflow_app") // as before 00002
	if err := db.Check(ctx, d.App); !errors.Is(err, db.ErrBehind) {
		t.Fatalf("db/S13 only the first migration: got %v, want ErrBehind", err)
	}
	exec(t, d.Owner, "grant select on goose_db_version to pharmaflow_app")
	if n, err := db.Migrate(ctx, d.Owner); err != nil || n != 0 {
		t.Fatalf("second run: %d applied, %v", n, err)
	}
}

// What the author of a migration adds here, under the version of that migration:
//
//   - data, always when it adds a table or a column: SQL that gives each new table a row and each new
//     column a value in at least one row. It runs right after that version. When two columns exclude
//     each other, add a row for each.
//   - changed in exceptions_test.go, only when it changes on purpose what a shop already has.
var (
	data = map[int64]string{
		3: `insert into org.organization (name) values ('group');
			insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b');
			insert into org.shop (legal_entity_id, name) values (1, 'one'), (1, 'two');`,
		5: `insert into platform.audit_log (organization_id, legal_entity_id, shop_id, staff_id, device_id, action, change, entity, entity_id, before, after, other_columns, reason)
				values (1, 1, 1, 7, 4, 'shop.renamed', 'update', 'org.shop', 1, '{"name": "old"}', '{"name": "one"}', '{phone}', 'moved');
			insert into platform.audit_log (organization_id, job, action, change) values (1, 'expiry', 'shop.checked', 'event');`,
		7: `insert into platform.river_job (state, attempt, max_attempts, attempted_at, finalized_at, args, attempted_by, errors, kind, metadata, queue, tags, unique_key, unique_states)
				values ('discarded', 25, 25, now(), now(), '{"shop": 1, "id": 7}', '{x}', array['{"error": "x"}'::jsonb], 'sale.sold', '{}', 'default', '{}', 'x', '00000001');
			insert into platform.river_leader (elected_at, expires_at, leader_id) values (now(), now() + interval '1 day', 'x');
			insert into platform.river_queue (name, updated_at, paused_at) values ('default', now(), now());
			insert into platform.river_notification (payload, topic) values ('x', 'x');`,
		9: `insert into org.staff (organization_id, name, license_no, created_by, updated_by) values (1, 'made up', 'MADE-UP-1', 1, 1);
			insert into org.staff_shop (shop_id, staff_id, role, valid_until, created_by, updated_by) values (1, 1, 'owner', null, 1, 1), (1, 1, 'pharmacist', '2099-12-31', 1, 1);
			insert into org.staff_permission (shop_id, staff_id, permission, allowed, created_by, updated_by) values (1, 1, 'track-and-trace', true, 1, 1);
			insert into org.staff_name_change (organization_id, staff_id, name, license_no, created_by) values (1, 1, 'made up before', 'MADE-UP-0', 1);`,
		10: `insert into drugref.release (version) values (900);
			insert into drugref.document (code, kind, title, url) values ('X', 'x', 'x', 'x');
			insert into drugref.strength_unit values ('x'); insert into drugref.unit_name values ('x', 1); insert into drugref.dosage_form values ('x', 'x', 'oral', 'systemic');
			insert into drugref.item_category (kind, code, name_th) values ('other', 'x', 'x');
			insert into drugref.ingredient (code, name_en, name_th, warning_sources) values ('X-1', 'x', 'x', 1), ('X-2', 'y', 'y', 1), ('X-3', 'z', 'z', 1);
			update drugref.ingredient set merged_into_id = 1, merged_release_id = 1 where id = 3;
			insert into drugref.content (code, kind) values ('X-1', 'phrase'), ('X-2', 'label'), ('X-3', 'warning'), ('X-4', 'interaction'), ('X-5', 'legal_class'), ('X-6', 'warning');
			insert into drugref.content_revision (content_id, kind, release_id, source, note_th) select id, kind, 1, 'x', 'x' from drugref.content order by id;
			update drugref.content set current_revision_id = id;
			update drugref.content set withdrawn_at = now(), withdrawn_reason = 'x' where id = 1;
			insert into drugref.content_change values (1, 1, 'new', 'x');
			insert into drugref.revision_document values (4, 1, 2, 1, 1, 'x');
			insert into drugref.phrase values (1, 'phrase', 'usage', '{n}'); insert into drugref.language values ('x', 'x', 'x', 'ltr');
			insert into drugref.phrase_translation (revision_id, lang, translated, question_th, release_id) values (1, 'x', '{n}', 'x', 1);
			insert into drugref.legal_class values ('x', 'x', 1);
			insert into drugref.label values (2, 'label', 'x', 'x', 'x', 'x', 'adult', 144, 1200, false, 'document', 'x', 'x', 'x', 'x', 'x', 'x');
			insert into drugref.label_target values (2, 'x|oral|X-1:1x'); insert into drugref.label_line values (2, 1, 'dose', 1, '{"n": "1"}', null), (2, 2, 'meal', null, '{}', 'x');
			insert into drugref.warning_topic values ('pregnancy-x', 'x', 'state'), ('age-x', 'y', 'age');
			insert into drugref.warning values (3, 'warning', 'age-x', 'age', 'x', 1, 2, null, false, 'stop', 'x', 'x'), (6, 'warning', 'pregnancy-x', 'state', 'x', null, null, '{1}', true, 'stop', 'x', 'x');
			insert into drugref.warning_ingredient values (3, 1, '{eye}', true); insert into drugref.warning_gap values (1, 'age-x');
			insert into drugref.interaction values (4, 'interaction', 'x', 'x', 'stop', 'x', 'x');
			insert into drugref.interaction_pair values (4, 1, 2, '{eye}', '{eye}', 'x', true, 'avoid', 'x', 'x'); insert into drugref.interaction_gap values (1, 'x');
			insert into drugref.legal_item values ('x', 'x', 'x', 'x', 1); insert into drugref.legal_rule values (5, 'legal_class', 1, '{eye}', 'x', true);
			insert into drugref.legal_exception values ('x', '{x}', 'x', 'x', 'x');`,
		12: `insert into org.device (shop_id, code, name, revoked_at, created_by) values (1, 'A', 'made up', now(), 1);
			insert into org.account (organization_id, staff_id, login, password_hash, created_by) values (1, 1, 'made-up', '$argon2id$made-up', 1);
			insert into org.password_attempt (organization_id, login_hash, device_id, staff_id, was_right) values (1, sha256('x'), 1, 1, true);
			insert into org.device_session (shop_id, device_id, staff_id, token_hash, ended_at, ended_by) values (1, 1, 1, sha256('x'), now(), 1);
			insert into org.staff_unlock (shop_id, device_id, session_id, staff_id, locked_at, locked_why) values (1, 1, 1, 1, now(), 'locked');
			insert into org.pin_code (organization_id, staff_id, hash, valid_until, created_by) values (1, 1, '$argon2id$made-up', now(), 1);
			insert into org.staff_pin (organization_id, staff_id, pin_code_id, hash, hint_salt, hint) values (1, 1, 1, '$argon2id$made-up', '\x000102030405060708090a0b0c0d0e0f', 7);
			insert into org.pin_attempt (organization_id, staff_id, at_shop_id, device_id, source, result, created_by) values (1, 1, 1, 1, 'owner', 'lifted', 1);`,
		13: `insert into platform.audit_log (organization_id, job, action, change) values (1, 'expiry', 'shop.checked', 'event');`,
		15: `insert into platform.file_object (organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size, encryption_key, deleted_at)
			values (1, 1, 1, 'prescription', repeat('a', 64), 'image/jpeg', 1, decode(repeat('01', 32), 'hex'), now());`,
		16: `update org.legal_entity set kind = 'company', tax_id = '0000000000001', vat_registered = true, vat_rate = 700, updated_at = now(), updated_by = 1 where id = 1;
			update org.shop set address_short = 'made up', tax_address = 'made up', province = 'made up', phone = 'made up', license_no = 'made up', license_hours = 'made up', tax_branch = 'made up', updated_at = now(), updated_by = 1;
			insert into org.legal_entity_change (legal_entity_id, name, tax_id, created_by) values (1, 'made up', '0000000000002', 1);`,
		17: `insert into platform.file_claim (storage_key, removing, until) values (repeat('a', 64), true, now());`,
		19: `insert into org.shop_setting (shop_id, key, value, updated_by) values (1, 'other_lock_minutes', '15', 1);
			update org.device set color_mode = 'dark', updated_at = now(), updated_by = 1;`,
		20: `insert into platform.file_claim (storage_key, removing, until, shop_id) values (repeat('b', 64), false, now(), 1);
			insert into platform.file_loose values (repeat('c', 64), now(), now(), 1, now(), gen_random_uuid());
			update platform.file_check set epoch = gen_random_uuid(), written = '7', busy_until = now(), started_at = now(), finished_at = now(), outcome = 'good', files = 1, loose = 1, rows_checked = 1, missing = 0, damaged = 0, unreadable = 0;`,
		21: `insert into org.device (shop_id, code, name, created_by, revoked_at, revoked_by, revoked_reason) select shop_id, 'ZZ', name, 1, now(), 1, 'made up' from org.device where shop_id = 1 limit 1;`,
		23: `update platform.file_check set written = pg_current_xact_id(), removed = 0, removal_ended_at = now(), alone = true, marker = epoch, missing = 1;`,
		24: `insert into drugref.ingredient_alias (alias, ingredient_id, kind) values ('x salt', 1, 'salt');
			insert into drugref.dosage_form_alias (name, dosage_form) values ('x form', 'x');
			insert into drugref.drug_registration (registration_no, trade_name, name_th, form_text, legal_class, legal_text, status, approved_on, expires_on, holder, manufacturer, country, appearance_th, pack_text, essential_list, condition_text, has_detail, release_id)
				select 'X 1', 'x', 'x', 'x', (select min(code) from drugref.legal_class), 'x', 'active', '2020-01-01', '2099-12-31', 'x', 'x', 'x', 'x', 'x', 'x', 'x', true, max(id) from drugref.release;
			insert into drugref.registration_ingredient select id, 1, 1, 'x', '1 mg', '1 mg', '1 tablet', 1 from drugref.drug_registration;
			insert into drugref.registration_atc select id, 'A01AA01' from drugref.drug_registration;
			insert into drugref.item (code, kind, level, generic_key) values ('X-1', 'drug', 'generic', 'x');
			insert into drugref.item (code, kind, level, generic_item_id, registration_id, variant, replaced_by_id) select 'X-2', 'drug', 'product', i.id, r.id, 1, i.id from drugref.item i, drugref.drug_registration r;
			insert into drugref.item_revision (item_id, level, no, release_id, trade_name, name_th, generic_name, strength_text, dosage_form, route, has_ingredient, manufacturer, registration_no)
				select i.id, 'product', 1, r.release_id, 'x', 'x', 'x', '1 mg', 'x', 'oral', true, 'x', 'X 1' from drugref.item i join drugref.drug_registration r on r.id = i.registration_id;
			update drugref.item i set current_revision_id = r.id from drugref.item_revision r where r.item_id = i.id;
			insert into drugref.item_ingredient select id, 1, 1, 1, 'x', 5, 'x' from drugref.item_revision;
			insert into drugref.item_unit (item_id, name, factor, is_base, withdrawn_reason) select item_id, 'x', 1, true, 'x' from drugref.item_revision;
			insert into drugref.item_barcode (barcode, item_id, item_unit_id, is_confirmed, source, withdrawn_reason) select '2000000000039', item_id, id, false, 'x', 'x' from drugref.item_unit;
			insert into drugref.item_change select item_id, release_id, 'added' from drugref.item_revision;`,
		26: `update platform.file_check set written = pg_current_xact_id(), let_go = 1;`,
		27: `with logo as (insert into platform.file_object (organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size)
				select e.organization_id, e.id, s.id, 'logo', repeat('d', 64), 'image/png', 1 from org.shop s join org.legal_entity e on e.id = s.legal_entity_id where s.id = 1 returning id)
			update org.shop set logo_file_id = logo.id from logo where org.shop.id = 1;`,
		28: `insert into catalog.product (organization_id, item_id, item_revision_id, seen_release_id, kind, kind_by, kind_at, legal_class, checked_by, checked_at, trade_name, name_th, generic_name, strength_text,
				dosage_form, route, has_ingredient, ingredients_complete, manufacturer, registration_no, created_by, updated_by)
				select 1, r.item_id, r.id, r.release_id, 'drug', 1, now(), (select min(code) from drugref.legal_class where code <> 'unknown'), 1, now(), 'x', 'x', 'x', '1 mg', 'x', 'oral', true, true, 'x', 'X 1', 1, 1 from drugref.item_revision r limit 1;
			insert into catalog.product (organization_id, kind, kind_by, kind_at, was_drug, trade_name, created_by, updated_by) values (1, 'drug', 1, now(), false, 'x', 1, 1), (1, 'food', 1, now(), true, 'x', 1, 1);
			insert into catalog.product_ingredient (organization_id, product_id, position, ingredient_id, substance_name, strength, strength_unit, per_amount, per_unit, created_by) select 1, id, 1, 1, 'x', 1, 'x', 5, 'x', 1 from catalog.product;
			insert into catalog.product_unit (organization_id, product_id, name, factor, is_base, created_by, updated_by) select 1, id, 'x', 1, true, 1, 1 from catalog.product;`,
		30: `insert into catalog.shop_product (shop_id, product_id, storage_place, reorder_point, suspended, suspended_reason, created_by, updated_by) select 1, id, 'A-2', 5, true, 'made up', 1, 1 from catalog.product;`,
		32: `insert into org.shop_option (shop_id, key, enabled, reason, switched_at, switched_by, answer, updated_by) values (1, 'drug_bulk_price', true, 'made up', now(), 1, 'conditional', 1);
			insert into org.shop_option_answer (shop_id, option_id, answer, condition, letter_no, answered_by, answered_on, message, created_by) select 1, id, 'conditional', 'made up', 'made up', 'made up', '2026-01-01', 'made up', 1 from org.shop_option;`,
		36: `with letter as (insert into platform.file_object (organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size)
				select e.organization_id, e.id, s.id, 'authority_answer', repeat('e', 64), 'application/pdf', 1 from org.shop s join org.legal_entity e on e.id = s.legal_entity_id where s.id = 1 returning id)
			insert into org.shop_option_file (shop_id, answer_id, file_id, reason, created_by) select 1, a.id, letter.id, 'more', 1 from letter, org.shop_option_answer a;`,
		39: `update catalog.product set class_by_registration = 'general', class_by_label = 'dangerous' where checked_at is null and kind = 'drug';`,
		40: `with old as (insert into catalog.product_unit (organization_id, product_id, name, factor, is_base, retired_at, retired_by, created_by, updated_by) select 1, id, 'y', 10, false, now(), 1, 1, 1 from catalog.product returning id, product_id)
			insert into catalog.product_unit (organization_id, product_id, name, factor, is_base, replaces_id, created_by, updated_by) select 1, product_id, 'y', 12, false, id, 1, 1 from old;
			insert into catalog.product_barcode (organization_id, product_unit_id, barcode, item_barcode_id, confirmed_by, confirmed_at, removed_by, removed_at, created_by, updated_by)
				select 1, u.id, '2000000000039', b.id, 1, now(), 1, now(), 1, 1 from catalog.product_unit u, drugref.item_barcode b;`,
		41: `insert into stock.lot (shop_id, product_id, lot_no, mfg_date, exp_date, unit_cost, created_by, updated_by) select 1, min(id), 'made up', '2026-01-01', '2099-12-31', 33.333333, 1, 1 from catalog.product;
			insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason, created_by) select 1, id, 'sellable', 5, 'receive', 'purchase.made_up:1', 'made up', 1 from stock.lot;`,
		42: `insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, is_total, is_cancelled, starts_at, created_by)
			select 1, id, 'retail', 3, 10000, true, false, now(), 1 from catalog.product_unit union all select 1, id, 'member', 1, null, false, true, now(), 1 from catalog.product_unit;`,
		43: `insert into purchase.supplier (organization_id, name, tax_id, phone, contact, address, credit_days, fda_partner_type, fda_partner_code, retired_at, retired_by, created_by, updated_by)
				values (1, 'made up', '0999999999999', 'made up', 'made up', 'made up', 30, 'made up', 'made up', now(), 1, 1, 1);
			insert into purchase.supplier_license (organization_id, supplier_id, license_no, expires_on, retired_at, retired_by, created_by, updated_by) select 1, id, 'made up', '2099-12-31', now(), 1, 1, 1 from purchase.supplier;
			insert into purchase.supplier_change (organization_id, supplier_id, name, tax_id, phone, contact, address, created_by) select 1, id, 'made up before', '0999999999999', 'made up', 'made up', 'made up', 1 from purchase.supplier;`,
		44: `insert into stock.lot (shop_id, product_id, mfg_date, exp_date, created_by, updated_by) select 1, min(id), '0025-01-01', '0026-12-31', 1, 1 from catalog.product;`,
		45: `insert into purchase.goods_receipt (shop_id, request_key, supplier_id, bill_no, received_date, due_date, tax_mode, vat_rate, bill_discount, created_by, updated_by)
				select 1, gen_random_uuid(), min(id), 'made up', '2026-01-01', '2026-01-31', 'included', 700, 100, 1, 1 from purchase.supplier;
			insert into purchase.goods_receipt_line (shop_id, receipt_id, position, product_id, unit_id, unit_name, unit_factor, base_unit, qty, free_qty, line_total, line_discount, cost_net, lot_no, mfg_date, exp_date, created_by, updated_by)
				select 1, r.id, 1, u.product_id, u.id, u.name, u.factor, 'made up', 1, 1, 10800, 0, 10000, 'made up', '2026-01-01', '2099-12-31', 1, 1 from purchase.goods_receipt r, (select * from catalog.product_unit order by id limit 1) u;
			update purchase.goods_receipt set status = 'confirmed', vat_registered = true, device_code = 'A', period = '2569-01', running_no = 1, confirmed_at = now(), confirmed_by = 1;`,
		47: `insert into purchase.goods_receipt (shop_id, request_key, bill_total, created_by, updated_by) values (1, gen_random_uuid(), 10800, 1, 1);
			insert into purchase.goods_receipt_line (shop_id, receipt_id, position, product_id, unit_price, is_cost_unusual, created_by, updated_by) select 1, r.id, 1, (select min(id) from catalog.product), 10800, true, 1, 1 from purchase.goods_receipt r where r.status = 'draft';
			insert into purchase.goods_receipt_accepted (shop_id, receipt_id, line_id, kind, seen, created_by) select 1, receipt_id, id, 'cost', 'made up', 1 from purchase.goods_receipt_line where unit_price is not null;
			insert into purchase.goods_receipt_told (shop_id, receipt_id, product_id, unit_costs, created_by) select 1, receipt_id, product_id, '108/1', 1 from purchase.goods_receipt_line where unit_price is not null;`,
		48: `insert into purchase.goods_receipt_price (shop_id, receipt_id, product_id, unit_id, unit_name, unit_factor, base_unit, seen_satang, price_satang, outcome, created_by, updated_by)
			select 1, r.id, u.product_id, u.id, u.name, u.factor, 'made up', 1000, 1200, 'proposed', 1, 1 from purchase.goods_receipt r, (select * from catalog.product_unit order by id limit 1) u where r.status = 'draft';`,
		49: `insert into purchase.goods_receipt_price_decision (shop_id, price_id, is_taken, reason, created_by) select 1, id, false, 'made up', 1 from purchase.goods_receipt_price;`,
		50: `select set_config('pf.staff_id', '1', true); insert into stock.lot_change (shop_id, lot_id, version, lot_no, mfg_date, exp_date, reason) select 1, id, 1, 'made up again', '2026-01-02', '2099-12-30', 'made up' from stock.lot;`,
		51: `select set_config('pf.staff_id', '1', true); insert into purchase.goods_receipt_void (shop_id, receipt_id, reason) select 1, id, 'made up' from purchase.goods_receipt where status = 'confirmed';`,
		52: `insert into purchase.goods_receipt (shop_id, request_key, replaces_id, is_rate_filled, is_of_others, created_by, updated_by) select 1, gen_random_uuid(), receipt_id, false, true, 1, 1 from purchase.goods_receipt_void;`,
		53: `insert into stock.backorder (shop_id, ref, product_id, qty, why, claimed_lot, box_expires_on, sold_at, created_by) select 1, 'sale.made_up:1', product_id, 5, 'lot_short', id, '2099-12-31', now(), 1 from stock.lot where id in (select lot_id from stock.stock_balance);
			insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, in_hand, look, backorder_id, filled_by, created_by) select 1, claimed_lot, 'sellable', -1, 'sale', ref, true, 'expired_since', id, 'purchase.made_up:2', 1 from stock.backorder;`,
		54: `insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, sold_at, seller_id, total, shop_name, legal_name, address_short, tax_address, phone, license_no, tax_id, tax_branch, vat_registered, vat_rate, created_by)
				select d.shop_id, h.legal_entity_id, gen_random_uuid(), d.id, '{}', 'made up', now(), 1, 1, 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x', true, 700, 1 from org.device d join org.shop h on h.id = d.shop_id where d.shop_id = 1 limit 1;
			insert into sale.sale_line (shop_id, sale_id, position, product_id, printed_name, unit_name, factor, qty, qty_base, total, discount) select 1, id, 1, (select min(id) from catalog.product), 'x', 'x', 1, 1, 1, 1, 0 from sale.sale;
			insert into sale.sale_line_lot (shop_id, line_id, lot_id, qty_base, unit_cost) select 1, id, (select min(id) from stock.lot where shop_id = 1), 1, 0.5 from sale.sale_line;
			insert into sale.sale_payment (shop_id, sale_id, amount, tendered, change) select 1, id, 1, 1, 0 from sale.sale;
			insert into sale.sale_check (shop_id, sale_id, line_id, why) select 1, sale_id, id, 'short' from sale.sale_line;
			insert into sale.sale_other (shop_id, sale_id, device_id, content, content_hash, created_by) select 1, id, device_id, '{}', 'x', 1 from sale.sale;`,
		55: `insert into sale.sale_sent (shop_id, device_id, device_seq, event_id, why, body) select 1, device_id, 1, event_id, 'unreadable', 'x' from sale.sale;`,
		57: `insert into sale.bill_series (shop_id, device_id, n, name, store, epoch, created_by) select 1, device_id, 2, 'A2', gen_random_uuid(), 'made up', 1 from sale.sale;
			insert into sale.sale_sent (shop_id, device_id, series, device_seq, event_id) select 1, device_id, 'A2', 1, event_id from sale.sale;`,
		58: `update org.device set epoch = 'made up';`,
		59: `insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no) select shop_id, legal_entity_id, gen_random_uuid(), device_id, '{}', 'made up' from sale.sale limit 1;
			insert into sale.sale_line (shop_id, sale_id, position, printed_name, unit_name, factor, qty) select 1, max(id), 1, 'x', 'x', 1, 1 from sale.sale;
			insert into sale.sale_priced (shop_id, sale_id, line_id, total, discount) select 1, sale_id, id, 1, 0 from sale.sale_line order by id desc limit 1;`,
		61: `with picture as (insert into platform.file_object (organization_id, kind, storage_key, mime, size) values (1, 'product_picture', repeat('f', 64), 'image/png', 1) returning id)
			update catalog.product p set picture_file_id = picture.id from picture where p.id = (select min(id) from catalog.product);`,
		62: `update catalog.product set picture_to_check = true where picture_file_id is not null;`,
		63: `select set_config('pf.staff_id', '1', true); insert into sale.queue_closing (shop_id, entry, reason, is_by_party) select 1, entry, 'made up', false from sale.queue_thing limit 1;
			insert into sale.queue_closed (shop_id, closing_id, check_id, other_id, sent_id) select 1, c.id, t.check_id, t.other_id, t.sent_id from sale.queue_closing c join sale.queue_thing t on t.entry = c.entry;`,
		64: `insert into sale.sale_sent (shop_id, device_id, why, body, parties, has_all_parties) select 1, min(id), 'unreadable', 'x', '{1}', true from org.device where shop_id = 1;`,
		65: `with picture as (insert into platform.file_object (organization_id, kind, storage_key, mime, size) values (1, 'product_picture', repeat('e', 64), 'image/png', 1) returning id)
			insert into catalog.sent_picture (organization_id, product_id, file_id, event_id, from_shop, seen_file_id, outcome, ended_at, ended_by, created_by) select 1, p.id, picture.id, gen_random_uuid(), 1, p.picture_file_id, 'declined', now(), 1, 1 from picture, catalog.product p where p.picture_file_id is not null;`,
		66: `update catalog.product set named_version = 2;`,
		69: `insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, rounding) select shop_id, legal_entity_id, gen_random_uuid(), device_id, '{}', 'made up', -25 from sale.sale limit 1;
			insert into sale.sale_payment (shop_id, sale_id, method, channel, amount, reference, confirmed_by) select 1, max(id), 'transfer', 'made up', 1, 'made up', 1 from sale.sale;`,
		70: `insert into org.pin_key (legal_entity_id, public_key, private_key, replaced_at) values (1, decode(repeat('04', 65), 'hex'), decode(repeat('01', 32), 'hex'), now());`,
		71: `insert into org.device_event (shop_id, device_id, event_id, device_seq, kind, happened_at, staff_id, content, result, in_pause, pin_key_id, sealed_pin) select 1, min(id), gen_random_uuid(), 1, 'unlock', now(), 1, sha256('x'), 'waiting', true, gen_random_uuid(), 'x' from org.device where shop_id = 1;
			insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result, checked_at) select 1, min(id), gen_random_uuid(), 'A', 1, 'unlock', now(), 1, sha256('y'), 'right', now() from org.device where shop_id = 1;
			insert into org.device_event_other (shop_id, device_id, why, staff_id, content, body) select 1, min(id), 'unreadable', 1, sha256('x'), 'x' from org.device where shop_id = 1;`,
		72: `insert into org.shop_setting (shop_id, key, value) values (1, 'cash_rounding', '25');
			insert into org.pay_channel (shop_id, name, method, needs_reference, retired_at, created_by, updated_by) values (1, 'made up', 'card', true, now(), 1, 1);`,
		74: `insert into org.pay_channel (shop_id, name, method, promptpay_id, needs_reference, created_by, updated_by) values (1, 'made up too', 'promptpay', '0800000000', false, 1, 1);`,
		75: `insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, series, device_seq, kind, happened_at, staff_id, is_by_program, checks) select 1, min(id), 'x', gen_random_uuid(), gen_random_uuid(), 'A', 1, 'open', now(), 1, true, '{staff_unknown}' from org.device where shop_id = 1;
			insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, kind, amount, removed, reason, pieces, shown_expected, shown_cash) select 1, min(id), 'y', gen_random_uuid(), gen_random_uuid(), 2, 'close', 1, 1, 'made up', '[]', 1, 1 from org.device where shop_id = 1;
			insert into sale.shift_event (shop_id, device_id, content, why) select 1, min(id), 'z', 'unreadable' from org.device where shop_id = 1;`,
		77: `insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result, in_pause, pin_key_id, sealed_pin, approved_hash) select 1, min(id), gen_random_uuid(), 'A', 2, 'approve', now(), 1, sha256('z'), 'waiting', true, gen_random_uuid(), 'x', sha256('x') from org.device where shop_id = 1;`,
		80: `insert into sale.shift_ack (shop_id, event_id, reason, created_by) select 1, max(id), 'made up', 1 from sale.shift_event where shop_id = 1;`,
		81: `insert into org.staff_unlock (shop_id, device_id, session_id, staff_id, unlocked_at, locked_at, locked_why) select shop_id, device_id, id, staff_id, now(), now(), 'locked' from org.device_session where shop_id = 1 order by id limit 1;
			insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result, checked_at, staff_unlock_id) select shop_id, device_id, gen_random_uuid(), 'A', 3, 'opened', now(), staff_id, sha256('w'), 'right', now(), id from org.staff_unlock where shop_id = 1 order by id desc limit 1;`,
		82: `insert into org.staff (organization_id, name, created_by, updated_by) values (1, 'made up', 1, 1);
			insert into org.pharmacist_post (shop_id, staff_id, type, replaces_staff_id, starts_on, ends_on, notified_on, notice_ref, created_by) select 1, 1, 'substitute', max(id), '2026-12-02', '2026-12-09', '2026-12-01', 'made up', 1 from org.staff;
			insert into org.pharmacist_post (shop_id, staff_id, type, replaces_staff_id, starts_on, ends_on, notified_on, replaces_id, is_cancelled, reason, created_by) select shop_id, staff_id, type, replaces_staff_id, starts_on, ends_on, notified_on, id, true, 'made up', 1 from org.pharmacist_post;`,
		83: `select set_config('pf.staff_id', '1', true), set_config('pf.action', 'made.up', true);
			insert into sale.sale_return (shop_id, legal_entity_id, sale_id, n, return_no, event_id, content_hash, reason, amount, series, device_seq, device_id) select 1, legal_entity_id, id, 1, 'RF', gen_random_uuid(), 'x', 'made up', 1, 'A', 3, device_id from sale.sale where shop_id = 1 order by id limit 1;
			insert into sale.sale_return_line (shop_id, return_id, line_id, lot_id, qty_base, condition, amount) select 1, r.id, t.line_id, t.lot_id, 1, 'unchecked', 1 from sale.sale_return r, sale.sale_line_lot t limit 1;
			insert into sale.sale_return_payment (shop_id, return_id, method, channel, amount) select 1, id, 'cash', 'made up', 1 from sale.sale_return;`,
		85: `insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result, checked_at, duty_why) select 1, min(id), gen_random_uuid(), 'A', 4, 'duty', now(), 1, sha256('v'), 'right', now(), 'not_in_charge' from org.device where shop_id = 1;
			insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content) select 1, min(id), gen_random_uuid(), 'A', 5, 'off_duty', now(), 1, sha256('u') from org.device where shop_id = 1;`,
		86: `insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, kind, amount, unanswered) select 1, min(id), 'u', gen_random_uuid(), gen_random_uuid(), 3, 'count', 1, array[gen_random_uuid()] from org.device where shop_id = 1;`,
		87: `select set_config('pf.staff_id', '1', true), set_config('pf.action', 'made.up', true); insert into stock.lot_move (shop_id, lot_id, event_id, from_status, to_status, qty, reason) select shop_id, id, gen_random_uuid(), 'sellable', 'to_destroy', 1, 'made up' from stock.lot where shop_id = 1 order by id limit 1;
			insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason, created_by) select shop_id, lot_id, 'to_destroy', 1, 'to_destroy', 'stock.lot_move:' || id, 'made up', 1 from stock.lot_move;`,
		88: `select set_config('pf.staff_id', '1', true), set_config('pf.action', 'made.up', true);
			insert into purchase.goods_receipt_unkept (shop_id, receipt_id, lot_id, status, qty) select 1, r.id, (select min(id) from stock.lot where shop_id = 1), 'quarantined', 1 from purchase.goods_receipt r where r.shop_id = 1 and r.status = 'draft' order by r.id limit 1;`,
		89: `update catalog.product set bottle_ml = 60;`,
		90: `insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no) select shop_id, legal_entity_id, gen_random_uuid(), device_id, '{}', 'made up' from sale.sale where shop_id = 1 limit 1;
			insert into sale.sale_line (shop_id, sale_id, position, printed_name, unit_name, factor, qty) select 1, max(id), 1, 'x', 'x', 1, 1 from sale.sale where shop_id = 1;
			insert into sale.sale_review (shop_id, sale_id, line_id, topic, staff_id, amount) select 1, sale_id, id, 'discount', 1, 1 from sale.sale_line where shop_id = 1 order by id desc limit 1;`,
		92: `insert into catalog.till_product (organization_id, product_id, from_shop, from_device, till_id, name, unit_name, price_satang, barcode_id, said_by, said_at, looked_at, looked_by) select 1, (select min(id) from catalog.product), 1, min(id), gen_random_uuid(), 'made up', 'x', 1, (select min(id) from catalog.product_barcode), 1, now(), now(), 1 from org.device where shop_id = 1;`,
		94: `insert into label.product_label (legal_entity_id, product_id, audience, symptom, code, drug_key, label_key, chosen_by) select 1, (select min(id) from catalog.product), 'any', 'x', min(code), 'made up', 'made up', 1 from drugref.content;
			insert into label.drug_change (organization_id, product_id, created_by) select 1, min(id), 1 from catalog.product;`,
		95: `update catalog.shop_product set is_quick = true;`,
		96: `insert into org.shop_setting (shop_id, key, value) values (1, 'show_pictures', 'off');`,
		97: `insert into label.own_label (legal_entity_id, product_id, ended_at, ended_by) select 1, min(id), now(), 1 from catalog.product;
			insert into label.own_revision (legal_entity_id, own_label_id, number, drug_key, name, audience, min_age_months, max_age_months, written_by, is_accepted, reason, decided_at, decided_by) values (1, 1, 1, 'made up', 'x', 'any', 1, 2, 1, false, 'x', now(), 1);
			insert into label.own_line (legal_entity_id, revision_id, position, field, phrase_revision_id, numbers, text_th) values (1, 1, 1, 'dose', 1, '{"n": "1"}', null), (1, 1, 2, 'dose', null, '{}', 'x');`,
		98: `insert into label.product_label (legal_entity_id, product_id, audience, symptom, own_label_id, drug_key, label_key, chosen_by) select legal_entity_id, product_id, 'any', 'y', id, 'made up', 'made up', 1 from label.own_label;`,
		99: `insert into sale.label_print (shop_id, print_id, content_hash, bill_event_id, device_id, printed_at, is_before_sale, staff_id, checks, shop_name, shop_address, shop_phone, printed_day, pharmacist, has_person) select 1, gen_random_uuid(), 'x', event_id, device_id, now(), false, 1, '{clock_other}', 'x', 'x', 'x', 'x', 'x', true from sale.sale where shop_id = 1 order by id limit 1;
			insert into sale.label_printed (shop_id, print, line, copies, is_reprint, drug, generic, strength, quantity, used_for, dose, frequency, meal, warning, edited, label_code, label_release, is_checked) select 1, id, 1, 1, false, 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x', '{dose}', 'made up', 1, false from sale.label_print;
			insert into sale.label_print_person (shop_id, id, name, years, months) select 1, id, 'made up', 1, 1 from sale.label_print;`,
		100: `insert into org.shop_setting (shop_id, key, value) values (1, 'block_over_ceiling', 'on'), (1, 'ask_pin_again', 'on');`,
		101: `update catalog.till_product set class_said = 'general', class_by = 1, class_at = now();`,
		102: `update catalog.till_product set confirmed_at = now();`,
		103: `insert into sale.sale_return (shop_id, legal_entity_id, sale_id, n, return_no, event_id, content_hash, content, happened_at, returned_by, amount, device_id) select 1, legal_entity_id, id, 2, 'RF2', gen_random_uuid(), 'x', '{}', now(), 1, 1, device_id from sale.sale where shop_id = 1 order by id limit 1;
			insert into sale.sale_check (shop_id, sale_id, return_id, line_id, why, qty) select 1, r.sale_id, r.id, l.id, 'return_made_up', 1 from sale.sale_return r join sale.sale_line l on l.sale_id = r.sale_id where r.content is not null limit 1;`,
		104: `insert into cash.cutoff_plan (shop_id, mode, count_minutes, updated_by) values (1, 'remind', 45, 1); insert into cash.shift_cutoff (shop_id, minute, weekdays, is_on, created_by) values (1, 1080, 127, true, 1);`,
		105: `insert into sale.sale_return (shop_id, legal_entity_id, sale_id, n, return_no, event_id, content_hash, content, returned_by, used_by, is_unproven, amount, device_id) select 1, legal_entity_id, id, 3, 'RF3', gen_random_uuid(), 'x', '{}', 1, '{2}', true, 1, device_id from sale.sale where shop_id = 1 order by id limit 1;`,
		107: `insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, kind, is_by_program, cut_at, user_check) select 1, min(d.id), 'c', '00000000-0000-4000-8000-000000000107', gen_random_uuid(), 107, k, true, now(), 'staff_unproven' from org.device d, unnest(array['cut', 'open']) k where d.shop_id = 1 group by k;`,
		108: `with o as (insert into catalog.product (organization_id, trade_name) values (1, 'made up twice') returning id) insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by, undone_at, undone_by)
			select 1, o.id, u.product_id, u.id, u.factor, 1, now(), 1 from o, (select * from catalog.product_unit where organization_id = 1 and retired_at is null order by id limit 1) u;`,
		109: `insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, kind, amount, removed, unanswered, user_check, settled) select 1, min(d.id), 'd', '00000000-0000-4000-8000-000000000109', gen_random_uuid(), 109, 'close', 5, 1, '{}', 'staff_unproven', array[gen_random_uuid()] from org.device d where d.shop_id = 1;`,
		113: `insert into label.own_warning (legal_entity_id, text_th, added_by, ended_at, ended_by) values (1, 'x', 1, now(), 1);
			insert into label.own_revision (legal_entity_id, own_label_id, number, drug_key, name, audience, written_by, copied_from, copied_version, copied_details) select 1, 1, 2, 'made up', 'x', 'any', 1, min(id), 1, '{}' from catalog.product;`,
		115: `do $$ begin if (select array_agg(qty) from stock.backorder_left) is distinct from '{4}' then raise 'BIL-03/S133 of the 5 of version 53, 1 is filled and 4 wait'; end if; end $$;
			insert into stock.backorder_drop (shop_id, backorder_id, qty, ref, created_by) select 1, id, 1, 'sale.made_up:1', 1 from stock.backorder;`,
		116: `select set_config('pf.staff_id', '1', true), set_config('pf.action', 'made.up', true);
			insert into sale.sale_return (shop_id, legal_entity_id, sale_id, n, return_no, event_id, content_hash, reason, amount, series, device_seq, device_id) select 1, legal_entity_id, id, 4, 'RF4', gen_random_uuid(), 'x', 'made up', 1, 'A', 9, device_id from sale.sale where shop_id = 1 order by id limit 1;
			insert into sale.sale_return_line (shop_id, return_id, line_id, qty_base, condition, amount) select 1, r.id, l.id, 1, 'unsellable', 1 from (select max(id) as id from sale.sale_return where shop_id = 1) r, (select min(id) as id from sale.sale_line where shop_id = 1) l;`,
		117: `update catalog.till_product set made_for = 'sale.sale_line:1', barcode_drug = product_id`,
		118: `insert into stock.lot (shop_id, product_id, received_on) select 1, min(id), '2026-01-31' from catalog.product; update stock.backorder_drop set apart = 1;`,
		122: `insert into label.own_revision (legal_entity_id, own_label_id, number, drug_key, name, audience, written_by, warned) values (1, 1, 3, 'made up', 'x', 'any', 1, '{}');`,
		123: `insert into stock.backorder_fill (shop_id, event_id, backorder_id, lot_id, qty, unfit, created_by) select 1, gen_random_uuid(), b.id, l.id, 1, '{lot_day_unknown}', 1 from stock.backorder b, (select min(id) as id from stock.lot where shop_id = 1) l;`,
		126: `insert into sale.sale_reason (shop_id, bill_event_id, device_id, pin_event_id, gates, staff_id, code, words, is_late) select 1, event_id, device_id, gen_random_uuid(), '{6,7}', 1, c, case when c is null then 'made up' end, false from (select * from sale.sale where shop_id = 1 order by id limit 1) s, unnest(array['made_up', null]) c;`,
		127: `with m as (insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, backorder_id, filled_by) select 1, l.id, 'sellable', -1, 'sale', b.ref, b.id, 'stock.made_up:124' from (select min(id) as id from stock.lot where shop_id = 1) l, (select * from stock.backorder where shop_id = 1 order by id limit 1) b returning id)
			insert into stock.backorder_undo (shop_id, event_id, fill_id, qty, to_status, reason, created_by) select 1, gen_random_uuid(), id, 1, 'sellable', 'x', 1 from m;`,
		131: `with c as (insert into customer.customer (legal_entity_id, key, name, phone, created_shop_id, device_id, created_by, updated_by) select 1, gen_random_uuid(), 'made up', '0000000001', 1, min(id), 1, 1 from org.device where shop_id = 1 returning id)
			insert into customer.customer_access (legal_entity_id, customer_id, owner_entity_id, revoked_at) select 1, id, 1, now() from c;`,
		132: `insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result, checked_at, duty_why, approved_hash) select 1, min(id), gen_random_uuid(), 'A', 6, 'duty_approve', now(), 1, sha256('t'), 'right', now(), 'not_in_charge', sha256('x') from org.device where shop_id = 1;`,
		133: `insert into stock.backorder_drop (shop_id, backorder_id, qty, kind, event_id, reason, created_by) select 1, min(id), 1, 'not_coming', gen_random_uuid(), 'made up', 1 from stock.backorder;
			insert into stock.backorder_drop (shop_id, backorder_id, qty, kind, undoes_id, event_id, reason, created_by) select 1, backorder_id, 1, 'waits_again', id, gen_random_uuid(), 'made up', 1 from stock.backorder_drop where kind = 'not_coming';`,
		134: `insert into customer.customer_change (legal_entity_id, customer_id, name, phone, created_by) select 1, id, 'made up before', '0000000002', 1 from customer.customer;`,
		136: `insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no) select shop_id, legal_entity_id, gen_random_uuid(), device_id, '{}', 'made up' from sale.sale where shop_id = 1 limit 1;
			insert into sale.sale_customer (shop_id, legal_entity_id, sale_id, role, customer_key) select 1, 1, max(id), r, gen_random_uuid() from sale.sale, unnest('{patient,buyer}'::text[]) r where shop_id = 1 group by r;`,
		137: `insert into customer.customer (legal_entity_id, key, name, created_shop_id, created_by, updated_by) values (1, gen_random_uuid(), 'made up twice', 1, 1, 1);
			insert into customer.customer_merge (legal_entity_id, customer_id, into_id, into_version, created_by, undone_at, undone_by) select 1, max(id), min(id), 1, 1, now(), 1 from customer.customer where legal_entity_id = 1;`,
		139: `insert into customer.customer (legal_entity_id, key, name, created_shop_id, device_id, said_by, said_at) select 1, gen_random_uuid(), 'made up on a till', 1, min(id), 1, now() from org.device where shop_id = 1`,
		140: `insert into customer.customer_asked (legal_entity_id, customer_id, about, is_yes, asked_at, asked_by, asked_at_shop_id, device_id, confirmed_at, confirmed_by, confirmed_shop_id, confirmed_device_id) select 1, c.id, about, about <> 'asthma', now(), 1, 1, d.id, now(), 1, 1, d.id
				from (select min(id) as id from customer.customer where legal_entity_id = 1) c, (select min(id) as id from org.device where shop_id = 1) d, unnest('{allergy,medicine,asthma}'::text[]) about;
			insert into customer.customer_allergy (legal_entity_id, customer_id, asked_id, ingredient_id, drug_group, raw_text, created_by, created_shop_id, device_id, ended_at, ended_by, ended_shop_id, ended_device_id, ended_reason)
				select 1, customer_id, id, 1, 'allergy_nsaid', 'made up', 1, 1, device_id, now(), 1, 1, device_id, 'made up' from customer.customer_asked where about = 'allergy';
			insert into customer.customer_medicine (legal_entity_id, customer_id, asked_id, ingredient_id, raw_text, created_by) select 1, customer_id, id, 1, 'made up', 1 from customer.customer_asked where about = 'medicine';
			insert into customer.health_access_log (legal_entity_id, customer_id, about, opened_by, opened_at_shop_id, device_id) select 1, customer_id, 'health', 1, 1, device_id from customer.customer_asked where about = 'medicine'`,
		141: `insert into sale.sale_prescription (shop_id, bill_event_id, device_id, staff_id, is_readable, content_hash, lines, patient_name, patient_years, patient_months, patient_address, prescriber_name, prescriber_profession, prescriber_place, prescription_no, is_late) select 1, event_id, device_id, 1, true, sha256('made up'), '{1}', n, 40, 1, n, n, 'physician', n, n, false from (select * from sale.sale where shop_id = 1 order by id limit 1) s, (values ('made up')) v (n);
			insert into sale.sale_prescription (shop_id, bill_event_id, device_id, is_readable, content_hash, is_late) select shop_id, bill_event_id, device_id, false, 'x', true from sale.sale_prescription;`,
		142: `insert into sale.sale_prescription (shop_id, bill_event_id, device_id, is_readable, content_hash, lines, seal_salt, is_late) select shop_id, bill_event_id, device_id, true, 'y', '{1}', repeat('0a', 32), true from sale.sale_prescription where is_readable;`,
		143: `insert into customer.customer_different (legal_entity_id, customer_id, version, other_id, other_version, said_by, said_at_shop_id, device_id) select 1, min(c.id), 1, max(c.id), 1, 1, 1, (select min(id) from org.device where shop_id = 1) from customer.customer c where legal_entity_id = 1;`,
		144: `insert into customer.customer_different (legal_entity_id, customer_id, version, other_id, other_version, nth, said_by, said_at_shop_id, device_id) select 1, customer_id, 1, other_id, 1, 2, 1, 1, device_id from customer.customer_different;`,
		145: `insert into sale.sale_prescription_fill (shop_id, sale_id, n, patient_name, patient_years, patient_months, patient_address, prescriber_name, prescriber_profession, prescriber_place, prescription_no, device_id, created_by) select 1, id, 1, v, 40, 1, v, v, 'dentist', v, v, device_id, 1 from (select * from sale.sale where shop_id = 1 order by id limit 1) s, (values ('made up')) t (v);`,
		146: `insert into sale.sale_prescription (shop_id, bill_event_id, device_id, is_readable, content_hash, lines, seal_salt, pictures, is_late) select shop_id, bill_event_id, device_id, true, 'z', '{1}', seal_salt, array[repeat('0b', 32)], true from sale.sale_prescription where seal_salt is not null;
			with f as (insert into platform.file_object (organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size, encryption_key) select legal.organization_id, s.legal_entity_id, s.id, 'prescription', repeat('0c', 32), 'image/png', 1, sha256('made up') from org.shop s join org.legal_entity legal on legal.id = s.legal_entity_id where s.id = 1 returning id)
			insert into sale.sale_prescription_picture (shop_id, prescription_id, n, file_id, device_id) select p.shop_id, p.id, 1, f.id, p.device_id from sale.sale_prescription p, f where p.pictures is not null;`,
	}
)

// upgrades tries every version from since on as the one that a shop has. It returns what went wrong. One database goes
// from version to version and gets the rows of data after each, and every shop is a copy of it. After a version without
// rows of its own that database is what a shop of the version before has become, so one copy goes on for both. A database
// that is already at version since, with its rows, spares the versions before.
func upgrades(t *testing.T, d dbtest.DB, data map[int64]string, changed changes, since int64) (wrong []string) {
	t.Helper()
	versions, err := db.Versions(d.Owner)
	if err != nil {
		t.Fatal(err)
	}
	for version := range data {
		if !slices.Contains(versions, version) {
			wrong = append(wrong, fmt.Sprintf("data for version %d, which does not exist", version))
		}
	}
	for version, all := range changed {
		if !slices.Contains(versions, version) {
			wrong = append(wrong, fmt.Sprintf("changed for version %d, which does not exist", version))
		}
		for name, c := range all {
			if strings.TrimSpace(c.why) == "" {
				wrong = append(wrong, fmt.Sprintf("changed for version %d does not say why %s changes", version, name))
			}
			if strings.Count(name, ".") == 1 && (c.filled || c.scale) {
				wrong = append(wrong, fmt.Sprintf("changed for version %d: filled and scale are for a column, and %s is a table", version, name))
			}
		}
	}
	shared := &states{hashes: map[string]string{}, rows: map[string][]map[string]string{}, lost: map[string][]string{}}
	var one sync.Mutex
	found := func(from int64, problems ...string) {
		one.Lock()
		defer one.Unlock()
		for _, problem := range problems {
			wrong = append(wrong, fmt.Sprintf("from %d: %s", from, problem))
		}
	}
	t.Run("from", func(t *testing.T) { // ends when all shops are at the newest version
		var shops []shop // the database is what each of them has now
		for i, from := range versions {
			if from < since {
				continue
			}
			if from != since {
				if err := db.MigrateTo(t.Context(), d.Owner, from); err != nil {
					for _, one := range shops {
						found(one.from, fmt.Sprintf("0 of %d applied, %v", len(one.left), err))
					}
					for _, version := range versions[i:] {
						found(version, fmt.Sprintf("cannot get there: %v", err))
					}
					return
				}
				for _, conn := range d.Owner.AcquireAllIdle(t.Context()) {
					var stays string
					err := conn.QueryRow(t.Context(), staysOnConnection).Scan(&stays)
					conn.Release()
					if err != nil {
						t.Fatal(err)
					}
					if stays != "" {
						found(from, "leaves on the connection: "+stays)
					}
				}
				d.Owner.Reset() // a shop of this version has nothing that a migration left on the connection
				exec(t, d.Owner, data[from])
			}
			left := versions[i+1:]
			if len(left) > 0 && data[left[0]] == "" {
				one, problems := begin(t, d, from, left, shared)
				found(from, problems...)
				shops = append(shops, one)
				continue
			}
			those := shops
			shops = nil
			t.Run(fmt.Sprint(from), func(t *testing.T) {
				its := d
				if len(left) > 0 {
					its = dbtest.Copy(t, d) // before the next version, and gone when this one ends
				}
				t.Parallel() // as many as dbtest lets, and has no connection while it waits
				one, problems := begin(t, its, from, left, shared)
				found(from, problems...)
				those = append(those, one)
				if n, err := db.Migrate(t.Context(), its.Owner); err != nil || n != len(left) {
					for _, one := range those {
						found(one.from, fmt.Sprintf("%d of %d applied, %v", n, len(one.left), err))
					}
					return
				}
				err := db.Check(t.Context(), its.App)
				after := content(t, its.Owner, shared)
				for _, one := range those {
					if err != nil {
						found(one.from, fmt.Sprintf("after migrate: %v", err))
					}
					found(one.from, one.lost(t, its, after, changed, shared)...)
				}
			})
		}
	})
	slices.Sort(wrong)
	return wrong
}

// staysOnConnection is what a migration left for the next one, which may then do something else in a shop that skips versions.
// PostgreSQL does not list settings with a name of ours, so those are the ones that a function or a policy reads.
const staysOnConnection = `select concat_ws(', ', (select string_agg(name || ' = ' || setting, ', ' order by name) from pg_settings where source = 'session'),
	(select string_agg(distinct m[1] || ' = ' || current_setting(m[1], true), ', ') from (select concat(prosrc, pg_get_function_sqlbody(oid)) from pg_proc union all select concat(qual, with_check) from pg_policies) c (text),
		regexp_matches(text, '''(pf\.\w+)''', 'g') m where current_setting(m[1], true) <> ''),
	(select string_agg('temporary ' || pg_describe_object(classid, objid, 0), ', ') from pg_depend where refclassid = 'pg_namespace'::regclass and refobjid = pg_my_temp_schema()),
	(select string_agg('prepared ' || name, ', ') from pg_prepared_statements where from_sql),
	(select 'advisory lock' where exists (select from pg_locks where locktype = 'advisory' and pid = pg_backend_pid())),
	(select 'account ' || current_user where current_user <> 'pharmaflow_owner'))`

// shop is one before it goes over the versions in left to the newest. The last one of those that share a database goes there in
// one go, as a shop that skips versions does. The others stop at each version up to that one, with MigrateTo.
type shop struct {
	from   int64
	left   []int64
	before map[string]string // what content said
}

func begin(t *testing.T, d dbtest.DB, from int64, left []int64, shared *states) (one shop, wrong []string) {
	t.Helper()
	problem := func(format string, about ...any) { wrong = append(wrong, fmt.Sprintf(format, about...)) }
	// Without this the open right alone would make it ErrBehind, whatever the version is.
	exec(t, d.Owner, "revoke temporary on database "+d.App.Config().ConnConfig.Database+" from public")
	if err := db.Check(t.Context(), d.App); len(left) > 0 && !errors.Is(err, db.ErrBehind) {
		problem("got %v, want ErrBehind", err)
	}
	one = shop{from, left, content(t, d.Owner, shared)}
	for table, state := range one.before {
		rows := shared.of(t, d.Owner, table, state)
		if len(rows) == 0 {
			problem("%s is empty, add rows to data", table)
			continue
		}
		for column := range rows[0] {
			if !slices.ContainsFunc(rows, func(row map[string]string) bool { return row[column] != "null" }) {
				problem("%s.%s has no value, add one to data", table, column)
			}
		}
	}
	return one, wrong
}

// lost is what is not there any more in d, which has after now. A migration may add columns and rows, but every value
// that was there must still be there.
func (one shop) lost(t *testing.T, d dbtest.DB, after map[string]string, changed changes, shared *states) (wrong []string) {
	t.Helper()
	for table, state := range one.before {
		isTouched := changed.touch(one.left, table)
		if after[table] == state && !isTouched {
			continue // each row is there as it was
		}
		find := func() (wrong []string) {
			find := finder{}
			for _, row := range shared.of(t, d.Owner, table, state) {
				name, want, twice := changed.over(one.left, table, row)
				if twice != "" {
					return append(wrong, fmt.Sprintf("%s: two columns have the name %s after changed, so say what happens to each", table, twice))
				}
				if name != "" && !find.has(t, shared.of(t, d.Owner, name, after[name]), want) {
					wrong = append(wrong, fmt.Sprintf("%s lost or changed %v", table, row))
				}
			}
			return wrong
		}
		if isTouched {
			wrong = append(wrong, find()...)
		} else {
			wrong = append(wrong, shared.once(table+" "+state+" "+after[table], find)...)
		}
	}
	return wrong
}

// finder has the rows that one table has after an upgrade, by what they hold in some of the columns. The central data has
// tens of thousands of rows, and a version that adds a column changes all of them: a scan for each takes minutes.
type finder map[string][]map[string]string

// has reports whether one of the rows has every value of want. The columns of want and what may have happened to them
// are the same each time, because the rows that a table had before all have the same columns.
func (f finder) has(t *testing.T, rows []map[string]string, want map[string]value) bool {
	t.Helper()
	exact := map[string]string{}
	for column, v := range want {
		if !v.filled && !v.scale {
			exact[column] = v.text
		}
	}
	if len(f) == 0 {
		for _, now := range rows {
			held := map[string]string{}
			for column := range exact {
				if text, ok := now[column]; ok {
					held[column] = text
				}
			}
			k := key(t, held)
			f[k] = append(f[k], now)
		}
	}
	return slices.ContainsFunc(f[key(t, exact)], func(now map[string]string) bool {
		for column, v := range want {
			if text, ok := now[column]; !ok || !v.is(text) {
				return false
			}
		}
		return true
	})
}

// key is the same for two rows only when every column and value is the same.
func key(t *testing.T, row map[string]string) string {
	t.Helper()
	b, err := json.Marshal(row)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// value is one that a shop had, as JSON, with what later versions may have done to it.
type value struct {
	text          string
	filled, scale bool
}

func (v value) is(now string) bool {
	if v.text == now || v.filled && v.text == "null" {
		return true
	}
	a, isNumber := new(big.Rat).SetString(v.text)
	b, stillNumber := new(big.Rat).SetString(now)
	return v.scale && isNumber && stillNumber && a.Cmp(b) == 0
}

// over takes a row through the versions: the name that its table has after them, or "" when it is gone, and its
// values by the names that the columns have then. twice is a name that two columns get.
func (all changes) over(versions []int64, table string, row map[string]string) (now string, values map[string]value, twice string) {
	values = map[string]value{}
	for column, text := range row {
		values[column] = value{text: text}
	}
	for _, version := range versions {
		next := map[string]value{}
		for column, v := range values {
			c, ok := all[version][table+"."+column]
			v.filled, v.scale = v.filled || c.filled, v.scale || c.scale
			switch {
			case c.now != "":
				column = c.now
			case ok && !c.filled && !c.scale:
				continue
			}
			if _, ok := next[column]; ok {
				return table, nil, column
			}
			next[column] = v
		}
		values = next
		if c, ok := all[version][table]; ok {
			if table = c.now; table == "" {
				return "", nil, ""
			}
		}
	}
	return table, values, ""
}

// touch reports whether one of the versions says something about the table or a column of it.
func (all changes) touch(versions []int64, table string) bool {
	return slices.ContainsFunc(versions, func(version int64) bool {
		for name := range all[version] {
			if name == table || strings.HasPrefix(name, table+".") {
				return true
			}
		}
		return false
	})
}

// states has the rows of a table by what content says of it. Most versions leave the central data as it is, so the shops
// share its rows: to read all of it twice for each shop takes longer with each new version.
type states struct {
	one, two sync.Mutex
	hashes   map[string]string // by what sameRows says
	rows     map[string][]map[string]string
	lost     map[string][]string // by a table and its states before and after
}

// hash returns the state that a table with these rows has, and keeps it when it is given.
func (s *states) hash(same, state string) (string, bool) {
	s.one.Lock()
	defer s.one.Unlock()
	if state != "" {
		s.hashes[same] = state
	}
	state, ok := s.hashes[same]
	return state, ok
}

// once finds what is lost between two states only for the first shop that has both.
func (s *states) once(states string, find func() []string) []string {
	s.two.Lock()
	defer s.two.Unlock()
	lost, ok := s.lost[states]
	if !ok {
		lost = find()
		s.lost[states] = lost
	}
	return lost
}

// of returns the rows of a table that is in this state now, or was when they were asked for before. Each value is written
// as JSON, so an empty column is null.
func (s *states) of(t *testing.T, pool *pgxpool.Pool, table, state string) []map[string]string {
	t.Helper()
	s.one.Lock()
	defer s.one.Unlock()
	if rows, ok := s.rows[state]; ok || state == "" { // "" is a table that is gone
		return rows
	}
	found, err := pool.Query(t.Context(), "select (select jsonb_object_agg(key, value::text) from jsonb_each(to_jsonb(t))) from "+table+" t")
	if err != nil {
		t.Fatal(err)
	}
	rows, err := pgx.CollectRows(found, pgx.RowTo[map[string]string])
	if err != nil {
		t.Fatal(err)
	}
	s.rows[state] = rows
	return rows
}

// sameRows is the same for a table of two shops only when the state is, and takes a tenth of the time. The shops are copies of
// one database, and all the databases of a server count their transactions together. So a row that is at the same place and
// was written by the same transaction is the same row: PostgreSQL never changes one where it is. What a table says without
// its rows is here as well: what a new column has in the rows from before it, one that is worked out, and the names of an enum.
const sameRows = `with r (oid, name, n, sum) as (%s) select concat(r.name, e'\n', r.oid, ' ', pg_relation_filenode(r.oid), ' ', c.all, ' ', r.n, ' ', r.sum, ' ', (select string_agg(enumtypid || enumlabel, ' ' order by enumtypid, enumsortorder) from pg_enum))
	from r join (select a.attrelid, string_agg(concat_ws(' ', a.attnum, quote_ident(a.attname), format_type(a.atttypid, a.atttypmod), case when a.attgenerated <> '' then pg_get_expr(g.adbin, g.adrelid) end, a.attmissingval), ', ' order by a.attnum) as all
		from pg_attribute a left join pg_attrdef g on g.adrelid = a.attrelid and g.adnum = a.attnum where a.attnum > 0 and not a.attisdropped group by a.attrelid) c on c.attrelid = r.oid`
const rowsOf = `select '%s'::regclass::oid, '%[1]s', count(*), sum(hashtextextended(concat_ws(' ', t.tableoid, t.ctid, t.xmin), 0)) from %[2]s t`

// content returns the state of every table. It is the same for two only when the columns, their types and all rows are.
func content(t *testing.T, pool *pgxpool.Pool, shared *states) map[string]string {
	t.Helper()
	tx, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	// Workers need /dev/shm, of which a container has 64 MB for all the packages that are tested at the same time.
	if _, err := tx.Exec(t.Context(), "set local max_parallel_workers_per_gather = 0"); err != nil {
		t.Fatal(err)
	}
	all := map[string]string{}
	each := list(t, tx, compared)
	for i, table := range each {
		each[i] = fmt.Sprintf(rowsOf, strings.ReplaceAll(table, "'", "''"), table)
	}
	if len(each) == 0 {
		return all
	}
	for _, same := range list(t, tx, fmt.Sprintf(sameRows, strings.Join(each, " union all "))) {
		table, _, _ := strings.Cut(same, "\n")
		if state, ok := shared.hash(same, ""); ok {
			all[table] = state
			continue
		}
		all[table] = list(t, tx, `select concat((select string_agg(quote_ident(attname) || ' ' || format_type(atttypid, atttypmod), ', ' order by attnum)
				from pg_attribute where attrelid = '`+strings.ReplaceAll(table, "'", "''")+`'::regclass and attnum > 0 and not attisdropped), ': ',
			encode(sha256(string_agg(one, '' order by one)), 'hex')) from (select sha256(convert_to((t.*)::text, 'UTF8')) as one from `+table+` t)`)[0]
		shared.hash(same, all[table])
	}
	return all
}

// Nothing writes the rows again for a new column, so all of them are where they were.
func TestRowsThatOnlySeemTheSame(t *testing.T) {
	three, seen := atVersion3(t), map[string]bool{}
	shared := &states{hashes: map[string]string{}, rows: map[string][]map[string]string{}, lost: map[string][]string{}}
	for _, value := range []string{"a", "b"} {
		d := dbtest.Copy(t, three)
		exec(t, d.Owner, "alter table org.shop add column code text default '"+value+"'")
		seen[content(t, d.Owner, shared)["org.shop"]] = true
	}
	if len(seen) != 2 {
		t.Error("db/S17 another value in a new column seems to be the same")
	}
}

// Version 3 is the first with tables, so version 4 is the first that runs over rows. TestMigrateFindsLostData
// shows that a mistake is found.
func TestMigrateFromEarlierVersion(t *testing.T) {
	for _, wrong := range upgrades(t, dbtest.Empty(t), data, changed, 0) {
		t.Errorf("db/S17 %s", wrong)
	}
}

// atVersion3 is a shop at the version after which ReplaceMigrations puts those of a test.
func atVersion3(t *testing.T) dbtest.DB {
	t.Helper()
	dbtest.Alone(t, "it changes the migrations that all of them run")
	restore, err := db.ReplaceMigrations()
	if err != nil {
		t.Fatal(err)
	}
	defer restore()
	d := dbtest.Empty(t)
	for version := range int64(3) {
		if err := db.MigrateTo(t.Context(), d.Owner, version+1); err != nil {
			t.Fatal(err)
		}
	}
	exec(t, d.Owner, data[3])
	return d
}

// Nobody can know which entries of an earlier version one transaction wrote.
func TestOldEntriesGetNoNumber(t *testing.T) {
	d := dbtest.Empty(t)
	if err := db.MigrateTo(t.Context(), d.Owner, 11); err != nil {
		t.Fatal(err)
	}
	const more = `insert into platform.audit_log (organization_id, job, action, change) values (1, 'expiry', 'shop.checked', 'event');`
	exec(t, d.Owner, data[3]+more+more)
	if _, err := db.Migrate(t.Context(), d.Owner); err != nil {
		t.Fatal(err)
	}
	exec(t, d.Owner, more)
	const numbers = "select concat(write_id, '/', transaction_id is not null) from platform.audit_log order by id"
	if got := list(t, d.Owner, numbers); !slices.Equal(got, []string{"/f", "/f", "1/t"}) {
		t.Errorf("SYS-06/S22 got %q", got)
	}
}

func TestMigrateFindsLostData(t *testing.T) {
	three := atVersion3(t)
	const box, code = "create table stock.box (id bigint, name text)", "alter table org.shop add column code text"
	const rename = "alter table org.shop rename column name to title"
	const boxRow, codeValue = "insert into stock.box values (1, 'old');", "update org.shop set code = 'x' where id = 1;"
	const price = "alter table org.shop add column price numeric(10, 2)"
	const priceValue = "update org.shop set price = 5.25 where id = 1;"
	type names = map[string]change
	renamed := func(now string) change { return change{why: "test", now: now} }
	gone := change{why: "test"}
	for _, c := range []struct {
		name    string
		up      []string // versions 4, 5 and so on
		data    map[int64]string
		changed changes
		want    []string // the start of each problem
	}{
		{name: "nothing wrong", up: []string{box + ";" + code, "insert into stock.box values (2, 'new')"}, data: map[int64]string{4: boxRow + codeValue}},
		{name: "shop moved to another legal entity", up: []string{"update org.shop set legal_entity_id = 2 where id = 2"},
			want: []string{"from 3: org.shop lost or changed"}},
		{name: "legal entity renamed", up: []string{"update org.legal_entity set name = 'c' where id = 2"},
			want: []string{"from 3: org.legal_entity lost or changed"}},
		{name: "table wiped", up: []string{box, "delete from stock.box"}, data: map[int64]string{4: boxRow},
			want: []string{"from 4: stock.box lost or changed", "from 5: stock.box is empty"}},
		{name: "column of another type", up: []string{box, "alter table stock.box alter column id type text"}, data: map[int64]string{4: boxRow},
			want: []string{"from 4: stock.box lost or changed"}},
		{name: "table dropped", up: []string{box, "drop table stock.box"}, data: map[int64]string{4: boxRow},
			want: []string{"from 4: stock.box lost or changed"}},
		{name: "new column wiped", up: []string{code, "update org.shop set code = null"}, data: map[int64]string{4: codeValue},
			want: []string{"from 4: org.shop lost or changed", "from 5: org.shop.code has no value"}},
		{name: "required column without a value", up: []string{code + " not null"},
			want: []string{"from 3: 0 of 1 applied", "from 4: cannot get there"}},
		{name: "only a shop that skips a version fails", data: map[int64]string{4: boxRow},
			up:   []string{box, code + "; update org.shop set code = (select name from stock.box); alter table org.shop alter column code set not null"},
			want: []string{"from 3: 0 of 2 applied"}},

		{name: "db/S31 a version needs what the one before left on the connection", up: []string{"create temp table kept as select 1", "select * from kept"},
			want: []string{"from 3: 0 of 2 applied", "from 4: 0 of 1 applied", "from 4: leaves on the connection: temporary ", "from 5: cannot get there"}},
		{name: "db/S31 a version needs the search path of the one before", up: []string{"set search_path = org", "update shop set name = name"},
			want: []string{"from 3: 0 of 2 applied", "from 4: 0 of 1 applied", "from 4: leaves on the connection: search_path = org", "from 5: cannot get there"}},
		{name: "db/S31 what a version left on the connection stops the next one", data: map[int64]string{4: boxRow},
			up:   []string{box, "set search_path = org", "do $$ begin if current_setting('search_path') = 'org' then raise 'made up'; end if; end $$"},
			want: []string{"from 3: 0 of 3 applied", "from 5: leaves on the connection: search_path = org"}},
		{name: "db/S31 rows of an earlier version changed because of it", data: map[int64]string{4: boxRow},
			up:   []string{box, "set search_path = stock, public", "do $$ begin if to_regclass('box') is not null then update box set name = 'new'; end if; end $$"},
			want: []string{"from 5: leaves on the connection: search_path = stock, public"}},
		{name: "db/S31 all else that stays", up: []string{"set pf.shop_id = '1'; prepare kept as select 1; select pg_advisory_lock(1); reset session authorization"},
			want: []string{"from 4: leaves on the connection: pf.shop_id = 1, prepared kept, advisory lock, account "}},
		{name: "db/S31 only until the version ends", up: []string{"set local search_path = org; select set_config('pf.shop_id', '1', true), pg_advisory_xact_lock(1); create temp table own on commit drop as select 1"}},

		{name: "table without rows", up: []string{box}, want: []string{"from 4: stock.box is empty"}},
		{name: "column without a value", up: []string{code}, want: []string{"from 4: org.shop.code has no value"}},
		{name: "rows for no version", data: map[int64]string{4: "select 1"}, want: []string{"data for version 4, which does not exist"}},

		{name: "column renamed", up: []string{rename},
			want: []string{"from 3: org.shop lost or changed", "from 3: org.shop lost or changed"}},
		{name: "column renamed twice on purpose", up: []string{rename, "alter table org.shop rename column title to label"},
			changed: changes{4: names{"org.shop.name": renamed("title")}, 5: names{"org.shop.title": renamed("label")}}},
		{name: "column renamed on purpose without its values", up: []string{"alter table org.shop add column title text not null default ''; alter table org.shop drop column name"},
			changed: changes{4: names{"org.shop.name": renamed("title")}},
			want:    []string{"from 3: org.shop lost or changed", "from 3: org.shop lost or changed"}},
		{name: "shop moved while its name is removed on purpose", up: []string{"alter table org.shop drop column name; update org.shop set legal_entity_id = 2 where id = 2"},
			changed: changes{4: names{"org.shop.name": gone}},
			want:    []string{"from 3: org.shop lost or changed"}},
		{name: "column changed on purpose and wiped later", up: []string{"update org.shop set name = upper(name)", "update org.shop set name = ''"},
			changed: changes{4: names{"org.shop.name": gone}},
			want:    []string{"from 4: org.shop lost or changed", "from 4: org.shop lost or changed"}},

		{name: "db/S26 table renamed", up: []string{box, "alter table stock.box rename to pack"}, data: map[int64]string{4: boxRow},
			want: []string{"from 4: stock.box lost or changed"}},
		{name: "db/S26 table renamed on purpose, with a column then and one later", data: map[int64]string{4: boxRow},
			up:      []string{box, "alter table stock.box rename column name to title; alter table stock.box rename to pack", "alter table stock.pack rename column title to label"},
			changed: changes{5: names{"stock.box": renamed("stock.pack"), "stock.box.name": renamed("title")}, 6: names{"stock.pack.title": renamed("label")}}},
		{name: "db/S26 table moved on purpose", up: []string{box, "alter table stock.box set schema purchase"}, data: map[int64]string{4: boxRow},
			changed: changes{5: names{"stock.box": renamed("purchase.box")}}},
		{name: "db/S26 table moved on purpose and a value lost", up: []string{box, "alter table stock.box set schema purchase; update purchase.box set name = 'new'"}, data: map[int64]string{4: boxRow},
			changed: changes{5: names{"stock.box": renamed("purchase.box")}},
			want:    []string{"from 4: stock.box lost or changed"}},
		{name: "db/S26 table dropped on purpose", up: []string{box, "drop table stock.box"}, data: map[int64]string{4: boxRow},
			changed: changes{5: names{"stock.box": gone}}},
		{name: "db/S26 table wiped before the version that drops it", up: []string{box, "delete from stock.box", "drop table stock.box"}, data: map[int64]string{4: boxRow},
			changed: changes{6: names{"stock.box": gone}},
			want:    []string{"from 5: stock.box is empty"}},
		{name: "db/S26 column dropped and its name given to another, with only that one written down", data: map[int64]string{4: codeValue},
			up:      []string{code, "alter table org.shop drop column name; alter table org.shop rename column code to name"},
			changed: changes{5: names{"org.shop.code": renamed("name")}},
			want:    []string{"from 3: org.shop lost or changed", "from 3: org.shop lost or changed", "from 4: org.shop: two columns have the name name"}},
		{name: "db/S26 column dropped and its name given to another on purpose", data: map[int64]string{4: codeValue},
			up:      []string{code, "alter table org.shop drop column name; alter table org.shop rename column code to name"},
			changed: changes{5: names{"org.shop.name": gone, "org.shop.code": renamed("name")}}},
		{name: "db/S26 column renamed only in words", up: []string{"select 1"}, changed: changes{4: names{"org.shop.name": renamed("title")}},
			want: []string{"from 3: org.shop lost or changed", "from 3: org.shop lost or changed"}},
		{name: "db/S26 no reason", up: []string{box, "drop table stock.box"}, data: map[int64]string{4: boxRow},
			changed: changes{5: names{"stock.box": {why: " "}}},
			want:    []string{"changed for version 5 does not say why stock.box changes"}},
		{name: "db/S26 no such version", changed: changes{4: names{"org.shop": gone}},
			want: []string{"changed for version 4, which does not exist"}},

		{name: "db/S27 empty column filled", up: []string{code, "update org.shop set code = 'new' where code is null"}, data: map[int64]string{4: codeValue},
			want: []string{"from 4: org.shop lost or changed"}},
		{name: "db/S27 empty column filled with an empty text", up: []string{code, "update org.shop set code = '' where code is null"}, data: map[int64]string{4: codeValue},
			want: []string{"from 4: org.shop lost or changed"}},
		{name: "db/S27 empty column filled on purpose", up: []string{code, "update org.shop set code = 'new' where code is null"}, data: map[int64]string{4: codeValue},
			changed: changes{5: names{"org.shop.code": {why: "test", filled: true}}}},
		{name: "db/S27 empty column filled on purpose, over a value", up: []string{code, "update org.shop set code = 'new'"}, data: map[int64]string{4: codeValue},
			changed: changes{5: names{"org.shop.code": {why: "test", filled: true}}},
			want:    []string{"from 4: org.shop lost or changed"}},
		{name: "db/S27 a table instead of the column", up: []string{box, code}, data: map[int64]string{4: boxRow, 5: codeValue},
			changed: changes{5: names{"stock.box": {why: "test", filled: true}, "org.shop": {why: "test", scale: true}}},
			want:    []string{"changed for version 5: filled and scale are for a column, and org.shop is a table", "changed for version 5: filled and scale are for a column, and stock.box is a table"}},
		{name: "db/S27 more decimals", up: []string{price, "alter table org.shop alter column price type numeric(12, 4)"}, data: map[int64]string{4: priceValue},
			want: []string{"from 4: org.shop lost or changed"}},
		{name: "db/S27 more decimals and another name on purpose", up: []string{price, "alter table org.shop alter column price type numeric(12, 4); alter table org.shop rename column price to cost"}, data: map[int64]string{4: priceValue},
			changed: changes{5: names{"org.shop.price": {why: "test", scale: true, now: "cost"}}}},
		{name: "db/S27 fewer decimals than a value has", up: []string{price, "alter table org.shop alter column price type numeric(10, 1)"}, data: map[int64]string{4: priceValue},
			changed: changes{5: names{"org.shop.price": {why: "test", scale: true}}},
			want:    []string{"from 4: org.shop lost or changed"}},
	} {
		if !strings.HasPrefix(c.name, "db/S") {
			c.name = "db/S17 " + c.name
		}
		t.Run(c.name, func(t *testing.T) {
			restore, err := db.ReplaceMigrations(c.up...)
			if err != nil {
				t.Fatal(err)
			}
			defer restore()
			rows := map[int64]string{3: data[3]}
			maps.Copy(rows, c.data)
			if wrong := upgrades(t, dbtest.Copy(t, three), rows, c.changed, 3); !slices.EqualFunc(wrong, c.want, strings.HasPrefix) {
				t.Errorf("got %q, want %q", wrong, c.want)
			}
		})
	}
}

func TestRefuseNewerDatabase(t *testing.T) {
	ctx, d := t.Context(), dbtest.New(t)
	exec(t, d.Owner, "insert into goose_db_version (version_id, is_applied) values (99999, true)")
	if err := db.Check(ctx, d.App); !errors.Is(err, db.ErrAhead) {
		t.Fatalf("Check: got %v, want ErrAhead", err)
	}
	if _, err := db.Migrate(ctx, d.Owner); !errors.Is(err, db.ErrAhead) {
		t.Fatalf("Migrate: got %v, want ErrAhead", err)
	}
}

func TestMigrateNeedsBothAccounts(t *testing.T) {
	dbtest.Alone(t, "it changes the name of the account that all of them look for")
	ctx, d := t.Context(), dbtest.Empty(t)
	if _, err := db.Migrate(ctx, d.App); !errors.Is(err, db.ErrAppMigrates) {
		t.Errorf("db/S12 as the account of the server: %v", err)
	}
	defer db.SetApp("pf_test_missing")()
	if _, err := db.Migrate(ctx, d.Owner); !errors.Is(err, db.ErrNoApp) {
		t.Errorf("db/S12 without the account of the server: %v", err)
	}
	if left := list(t, d.Owner, "select tablename::text from pg_tables where schemaname !~ '^(pg_|information)'"); len(left) != 0 {
		t.Errorf("db/S12 changed the database: %v", left)
	}
}

// PostgreSQL looks in the schema that is called like the account before it looks in public.
func TestOwnerNamedLikeAModule(t *testing.T) {
	d := dbtest.New(t)
	name := d.App.Config().ConnConfig.Database
	account := "pf_test_module_" + name[len(name)-8:]
	dbtest.Account(t, account, "superuser") // superuser: the tables belong to pharmaflow_owner
	exec(t, d.Owner, "create schema "+account)
	if n, err := db.Migrate(t.Context(), dbtest.As(t, name, account)); err != nil || n != 0 {
		t.Errorf("%d applied, %v", n, err)
	}
}

// The right to create temporary things belongs to the database and not to what is in it, so pg_dump leaves
// out that it was taken away.
func TestCopyIsClosedAgain(t *testing.T) {
	ctx, d := t.Context(), dbtest.New(t)
	name := d.App.Config().ConnConfig.Database
	exec(t, d.Owner, "grant temporary on database "+name+" to public")
	if err := db.Check(ctx, d.App); !errors.Is(err, db.ErrBehind) {
		t.Errorf("SYS-06/S12 before migrate: got %v, want ErrBehind", err)
	}
	if n, err := db.Migrate(ctx, d.Owner); err != nil || n != 0 {
		t.Errorf("SYS-06/S12 %d applied, %v", n, err)
	}
	if err := db.Check(ctx, d.App); err != nil {
		t.Errorf("SYS-06/S12 after migrate: %v", err)
	}
	exec(t, d.Owner, "grant temporary on database "+name+" to pharmaflow_app") // not through public
	if _, err := db.Migrate(ctx, d.Owner); err != nil {
		t.Errorf("SYS-06/S12 %v", err)
	}
	if err := db.Check(ctx, d.App); err != nil {
		t.Errorf("SYS-06/S12 after the right of the account itself: %v", err)
	}

	admin := d.App.Config().ConnConfig.User
	exec(t, d.Owner, "grant temporary on database "+name+" to public")
	exec(t, dbtest.As(t, name, admin), "alter database "+name+" owner to "+pgx.Identifier{admin}.Sanitize())
	if _, err := d.Owner.Exec(ctx, "select platform.close_database()"); err == nil || !strings.Contains(err.Error(), "own the database") {
		t.Errorf("SYS-06/S12 closed by an account that does not own the database: %v", err)
	}
	removed := list(t, d.Owner, removeNewest)[0] // so that something is missing, which must stay so
	before := list(t, d.Owner, applied)
	fix := "revoke temporary on database " + name + " from public, pharmaflow_app"
	if n, err := db.Migrate(ctx, d.Owner); !errors.Is(err, db.ErrNotDatabaseOwner) || n != 0 || !strings.Contains(err.Error(), admin+" ") || !strings.HasSuffix(err.Error(), fix) {
		t.Errorf("SYS-06/S12 by an account that does not own the database: %d applied, %v", n, err)
	}
	if after := list(t, d.Owner, applied); !slices.Equal(before, after) {
		t.Errorf("SYS-06/S12 before %v, after %v", before, after)
	}
	exec(t, d.Owner, "insert into goose_db_version (version_id, is_applied) values ("+removed+", true)")
	exec(t, dbtest.As(t, name, admin), fix)
	if _, err := db.Migrate(ctx, d.Owner); err != nil {
		t.Errorf("SYS-06/S12 after the command in the message: %v", err)
	}
	if owner := list(t, d.Owner, "select pg_get_userbyid(datdba)::text from pg_database where datname = current_database()"); owner[0] != admin {
		t.Errorf("SYS-06/S19 the database now belongs to %s", owner[0])
	}
}

// On a cloud database nobody who works with it is a superuser. The names need quotes.
func TestOwnerOfDatabaseClosesIt(t *testing.T) {
	ctx, d := t.Context(), dbtest.Empty(t)
	base, super := d.App.Config().ConnConfig.Database, d.App.Config().ConnConfig.User
	tail := base[len(base)-8:]
	name, cloud, tables := `pf_test_the "shop" `+tail, `pf_test_cloud "admin" `+tail, `pf_test_the "tables" `+tail
	id := func(name string) string { return pgx.Identifier{name}.Sanitize() }
	admin := dbtest.As(t, base, super)
	dbtest.Account(t, cloud, "")
	dbtest.Account(t, tables, "")
	exec(t, admin, "create database "+id(name)+" owner "+id(cloud))
	defer exec(t, admin, "drop database "+id(name)+" with (force)")
	owner, migrates := dbtest.As(t, name, cloud), dbtest.As(t, name, tables)
	missing := []string{
		"grant create on database " + id(name) + " to " + id(tables), "grant create on schema public to " + id(tables),
		"revoke temporary on database " + id(name) + " from public, pharmaflow_app",
	}
	fix := func(want ...string) string {
		t.Helper()
		n, err := db.Migrate(ctx, migrates)
		if !errors.Is(err, db.ErrNotDatabaseOwner) || n != 0 || !strings.HasSuffix(err.Error(), " "+cloud+" รัน: "+strings.Join(want, "; ")) {
			t.Fatalf("SYS-06/S19 got %d applied, %v, want ErrNotDatabaseOwner with only %v", n, err, want)
		}
		_, commands, _ := strings.Cut(err.Error(), " รัน: ")
		return commands
	}
	for i, one := range missing { // what is done is not asked again
		others := slices.Delete(slices.Clone(missing), i, i+1)
		exec(t, owner, one)
		fix(others...)
		exec(t, owner, strings.NewReplacer("grant ", "revoke ", " to ", " from ", "revoke ", "grant ", " from public, pharmaflow_app", " to public").Replace(one))
	}
	commands := fix(missing...)
	if _, err := owner.Exec(ctx, commands); err != nil {
		t.Fatalf("SYS-06/S19 the owner of the database runs %s: %v", commands, err)
	}
	if n, err := db.Migrate(ctx, migrates); err != nil || n == 0 {
		t.Errorf("SYS-06/S19 after %s: %d applied, %v", commands, n, err)
	}
	if err := db.Check(ctx, dbtest.As(t, name, "pharmaflow_app")); err != nil {
		t.Errorf("SYS-06/S19 after %s: %v", commands, err)
	}
	exec(t, owner, "revoke create on database "+id(name)+" from "+id(tables)+"; revoke create on schema public from "+id(tables))
	if _, err := db.Migrate(ctx, migrates); err != nil {
		t.Errorf("SYS-06/S19 after the first time these rights are not needed: %v", err)
	}
}

func TestAccountsThatCloseTheDatabaseThemselves(t *testing.T) {
	ctx, d := t.Context(), dbtest.New(t)
	name := d.App.Config().ConnConfig.Database
	group, member := "pf_test_group_"+name[len(name)-8:], "pf_test_member_"+name[len(name)-8:]
	dbtest.Account(t, group, "")
	dbtest.Account(t, member, "in role "+group+", pharmaflow_owner") // reads the version, but does not own the tables
	admin := dbtest.As(t, name, d.App.Config().ConnConfig.User)
	exec(t, admin, "alter database "+name+" owner to "+group)
	defer exec(t, admin, "alter database "+name+" owner to pharmaflow_owner") // or the group cannot be dropped
	for _, account := range []string{member, d.App.Config().ConnConfig.User} {
		exec(t, admin, "grant temporary on database "+name+" to public")
		if _, err := db.Migrate(ctx, dbtest.As(t, name, account)); err != nil {
			t.Errorf("SYS-06/S19 %s: %v", account, err)
		}
		if err := db.Check(ctx, d.App); err != nil {
			t.Errorf("SYS-06/S19 after %s: %v", account, err)
		}
	}
}

// lost leaves the same as pg_restore -x: PostgreSQL has nothing written about any right, so its defaults hold.
const lost = `set local allow_system_table_mods = on; delete from pg_default_acl;
	update pg_proc set proacl = null where pronamespace in (select oid from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema');
	update pg_class set relacl = null where relnamespace in (select oid from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema');
	update pg_namespace set nspacl = null where nspname !~ '^pg_' and nspname not in ('information_schema', 'public')`

func TestRestoredWithoutRights(t *testing.T) {
	ctx, d := t.Context(), dbtest.New(t)
	name := d.App.Config().ConnConfig.Database
	exec(t, d.Owner, "grant temporary on database "+name+" to public")
	if err := db.Check(ctx, d.App); !errors.Is(err, db.ErrBehind) {
		t.Errorf("db/S19 restored with the rights: got %v, want ErrBehind", err)
	}
	exec(t, dbtest.As(t, name, d.App.Config().ConnConfig.User), lost)
	refusedByBoth(t, d, "db/S19", db.ErrNoRights, "")
}

// refusedByBoth: migrate must not say that it is done with a database that the server then refuses.
func refusedByBoth(t *testing.T, d dbtest.DB, scenario string, want error, table string) {
	t.Helper()
	for _, when := range []string{"before", "after"} {
		if err := db.Check(t.Context(), d.App); !errors.Is(err, want) || !strings.Contains(err.Error(), "กู้") || !strings.HasSuffix(err.Error(), table) {
			t.Errorf("%s the server %s migrate: got %v, want %v", scenario, when, err, want)
		}
		if _, err := db.Migrate(t.Context(), d.Owner); !errors.Is(err, want) || !strings.HasSuffix(err.Error(), table) {
			t.Errorf("%s migrate: got %v, want %v", scenario, err, want)
		}
	}
}

func TestFunctionThatAnyoneMayCall(t *testing.T) {
	d := dbtest.New(t)
	for _, schema := range []string{"platform", "org", "stock", "payroll"} {
		t.Run("db/S19 "+schema, func(t *testing.T) {
			exec(t, d.Owner, "create function "+schema+".leak() returns int language sql security definer set search_path = '' as 'select 1'")
			if err := db.Check(t.Context(), d.App); err != nil {
				t.Errorf("closed: %v", err)
			}
			exec(t, d.Owner, "grant execute on function "+schema+".leak() to public")
			refusedByBoth(t, d, "db/S19", db.ErrNoRights, "")
			exec(t, d.Owner, "drop function "+schema+".leak()")
		})
	}
	exec(t, d.Owner, "create function stock.open() returns int language sql as 'select 1'; grant execute on function stock.open() to public")
	if err := db.Check(t.Context(), d.App); err != nil {
		t.Errorf("db/S19 it runs as the one who calls it: %v", err)
	}
}

// unguarded leaves the same as pg_restore --no-policies.
const unguarded = `do $$ declare one record; begin
	for one in select polname, polrelid::regclass as at from pg_policy loop execute format('drop policy %I on %s', one.polname, one.at); end loop;
	for one in select oid::regclass as at from pg_class where relrowsecurity loop execute format('alter table %s disable row level security', one.at); end loop;
end $$`

func TestRestoredWithoutRowSecurity(t *testing.T) {
	t.Run("db/S20 everywhere", func(t *testing.T) {
		d := dbtest.New(t)
		exec(t, d.Owner, unguarded)
		refusedByBoth(t, d, "db/S20", db.ErrNoRowSecurity, " cash.cutoff_plan") // the first by name
	})
	d := dbtest.New(t)
	for _, c := range []struct{ name, sql, table string }{
		{"the group", "alter table org.organization disable row level security", "org.organization"},
		{"a table of org without these columns", "create table org.lost (id bigint)", "org.lost"},
		{"a shop", "create table stock.lost (shop_id bigint)", "stock.lost"},
		{"a legal entity", "create table payroll.lost (legal_entity_id bigint)", "payroll.lost"},
		{"a group", "create table drugref.lost (organization_id bigint)", "drugref.lost"},
		{"a partition", "create table stock.lost (shop_id bigint) partition by list (shop_id); alter table stock.lost enable row level security; create table stock.lost_1 partition of stock.lost default", "stock.lost_1"},
		{"row security without a policy", "create table stock.lost (shop_id bigint); alter table stock.lost enable row level security", ""},
		{"none of these columns", "create table stock.lost (id bigint)", ""},
		{"a column that was removed", "create table stock.lost (id bigint, shop_id bigint); alter table stock.lost drop column shop_id", ""},
	} {
		t.Run("db/S20 "+c.name, func(t *testing.T) {
			exec(t, d.Owner, c.sql)
			if c.table != "" {
				refusedByBoth(t, d, "db/S20", db.ErrNoRowSecurity, " "+c.table)
			} else if err := db.Check(t.Context(), d.App); err != nil {
				t.Error(err)
			}
			exec(t, d.Owner, "drop table if exists stock.lost, org.lost, payroll.lost, drugref.lost; alter table org.organization enable row level security")
		})
	}
	if err := db.Check(t.Context(), d.App); err != nil {
		t.Errorf("db/S20 after everything is back: %v", err)
	}
}

const applied = "select version_id::text from goose_db_version order by 1"

func TestOnlyTheOwnerMigrates(t *testing.T) {
	ctx, d := t.Context(), dbtest.New(t)
	name := d.App.Config().ConnConfig.Database
	exec(t, d.Owner, "delete from goose_db_version where version_id = (select max(version_id) from goose_db_version)")
	before := list(t, d.Owner, applied)
	ordinary := "pf_test_ordinary_" + name[len(name)-8:]
	dbtest.Account(t, ordinary, "")
	for _, account := range []string{ordinary, d.App.Config().ConnConfig.User} {
		if n, err := db.Migrate(ctx, dbtest.As(t, name, account)); !errors.Is(err, db.ErrNotOwner) || n != 0 || !strings.Contains(err.Error(), "ให้ใช้บัญชี pharmaflow_owner") {
			t.Errorf("SYS-06/S12 %s: %d applied, %v, want ErrNotOwner", account, n, err)
		}
	}
	if after := list(t, d.Owner, applied); !slices.Equal(before, after) {
		t.Errorf("SYS-06/S12 before %v, after %v", before, after)
	}
}

func TestRefuseStrongAccount(t *testing.T) {
	d := dbtest.New(t)
	name := d.App.Config().ConnConfig.Database
	accounts := map[string]string{ // what each one may do more than the server needs
		"bypass":   "bypassrls",
		"replica":  "replication", // reads the changes of every shop
		"roles":    "createrole",
		"bases":    "createdb",
		"program":  "in role pg_execute_server_program",
		"files":    "in role pg_read_server_files",
		"data":     "in role pg_read_all_data",
		"super":    "superuser",
		"member":   "in role pharmaflow_owner",
		"indirect": "noinherit in role pharmaflow_owner",
	}
	for account, more := range accounts {
		t.Run("db/S9 "+account, func(t *testing.T) {
			account = "pf_test_" + account + "_" + name[len(name)-8:]
			dbtest.Account(t, account, more)
			refused(t, dbtest.As(t, name, account))
		})
	}
	t.Run("db/S9 owner", func(t *testing.T) { refused(t, d.Owner) })
	t.Run("db/S9 another account", func(t *testing.T) {
		account := "pf_test_other_" + name[len(name)-8:]
		dbtest.Account(t, account, "")
		if err := db.Check(t.Context(), dbtest.As(t, name, account)); !errors.Is(err, db.ErrNotApp) {
			t.Fatalf("got %v, want ErrNotApp", err)
		}
	})
	t.Run("db/S9 owner of one function", func(t *testing.T) {
		admin := dbtest.As(t, name, d.App.Config().ConnConfig.User)
		exec(t, admin, "create function public.mine() returns int language sql as 'select 1'; alter function public.mine() owner to pharmaflow_app")
		defer exec(t, admin, "drop function public.mine()")
		refused(t, d.App)
	})
	t.Run("db/S9 owner in another database", func(t *testing.T) {
		other := dbtest.Empty(t)
		admin := dbtest.As(t, other.App.Config().ConnConfig.Database, d.App.Config().ConnConfig.User)
		exec(t, admin, "create function public.mine() returns int language sql as 'select 1'; alter function public.mine() owner to pharmaflow_app")
		if err := db.Check(t.Context(), d.App); err != nil {
			t.Errorf("it has no more rights here: %v", err)
		}
	})
	t.Run("db/S9 administrator that took the role of the server", func(t *testing.T) {
		pool := dbtest.As(t, name, d.App.Config().ConnConfig.User)
		conn, err := pool.Acquire(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		_, err = conn.Exec(t.Context(), "set role pharmaflow_app")
		conn.Release()
		if err != nil {
			t.Fatal(err)
		}
		refused(t, pool)
	})
}

func refused(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	if err := db.Check(t.Context(), pool); !errors.Is(err, db.ErrOwner) {
		t.Fatalf("got %v, want ErrOwner", err)
	}
}

func TestAppCannotChangeStructure(t *testing.T) {
	d := dbtest.New(t)
	exec(t, d.Owner, "create table stock.closed (id bigint)")
	for _, sql := range []string{
		"create table stock.mine (id bigint)",
		"create table public.mine (id bigint)",
		"create schema mine",
		"alter table org.shop disable row level security",
		"drop table org.shop",
		"set role pharmaflow_owner",
		"insert into org.organization (name) values ('x')",
		"insert into public.goose_db_version (version_id, is_applied) values (99999, true)",
		"select * from stock.closed",
	} {
		t.Run("db/S10 "+sql, func(t *testing.T) {
			_, err := d.App.Exec(t.Context(), sql)
			if code(err) != "42501" {
				t.Fatalf("got %v, want permission denied", err)
			}
		})
	}
}

// Reads the structure, so it also covers the tables and functions of later migrations.
func TestStructureKeepsShopsApart(t *testing.T) {
	d := dbtest.New(t)
	for _, c := range []struct{ name, find, mistake, want string }{
		{"db/S11 table without row security", noRowSecurity, "create table stock.lost (shop_id bigint)", "stock.lost"},
		{"db/S11 policy for everyone", openPolicy, "create table stock.lost (id bigint); create policy see on stock.lost using (true)", "stock.lost"},
		{"db/S11 view that reads as the owner", readsAsOwner, "create view stock.seen as select * from org.shop", "stock.seen"},
		{"db/S11 view that keeps a copy", readsAsOwner, "create materialized view stock.kept as select * from org.shop", "stock.kept"},
		{"db/S11 table that the server may empty", emptied, "create table stock.lost (id bigint); grant truncate on stock.lost to pharmaflow_app", "stock.lost"},
		{"db/S11 table without a module", homeless, "select 1 as id into shared", "public.shared"},
		{"db/S11 function that anyone may call", callable,
			"create function stock.leak() returns int language sql security definer set search_path = '' as 'select 1'; grant execute on function stock.leak() to public", "stock.leak()"},
		{"db/S11 function without a search path", callable, "create function stock.loose() returns int language sql security definer as 'select 1'", "stock.loose()"},
	} {
		t.Run(c.name, func(t *testing.T) {
			if found := list(t, d.Owner, c.find); len(found) != 0 {
				t.Errorf("wrong: %v", found)
			}
			exec(t, d.Owner, c.mistake)
			if found := list(t, d.Owner, c.find); len(found) != 1 || found[0] != c.want {
				t.Errorf("the mistake %s is not found: %v", c.want, found)
			}
			exec(t, d.Owner, "drop view if exists stock.seen; drop materialized view if exists stock.kept; drop table if exists stock.lost, shared; drop function if exists stock.leak(), stock.loose()")
		})
	}
}

// Reads the structure, so it also covers the tables of later migrations.
func TestStructureReadsAllWritesOne(t *testing.T) {
	d := dbtest.New(t)
	if found := list(t, d.Owner, mixed); len(found) != 0 {
		t.Errorf("db/S18 wrong: %v", found)
	}
	const read, write = "shop_id = any ((select org.shops())::bigint[])", "shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[])"
	const right = `create policy see on stock.lost for select using (` + read + `); create policy add on stock.lost for insert with check (` + write + `);
		create policy change on stock.lost for update using (` + write + `); create policy remove on stock.lost for delete using (` + write + `);`
	for _, c := range []struct {
		name, sql string
		wrong     bool
	}{
		{"read and write apart", right, false},
		{"the new row is checked too", "create policy odd on stock.lost for update using (" + write + ") with check (" + write + ")", false},
		{"no policy", "", false},
		{"one policy, shops that may be read", "create policy odd on stock.lost using (" + read + ")", true},
		{"one policy, shop that may be written", "create policy odd on stock.lost using (" + write + ")", true},
		{"one policy that checks only the new row", "create policy odd on stock.lost using (" + read + ") with check (" + write + ")", true},
		{"right, and one policy more", right + "create policy odd on stock.lost using (" + read + ")", true},
		{"reads one shop", "create policy odd on stock.lost for select using (" + write + ")", true},
		{"adds to every shop", "create policy odd on stock.lost for insert with check (" + read + ")", true},
		{"changes every shop", "create policy odd on stock.lost for update using (" + read + ") with check (" + write + ")", true},
		{"moves to every shop", "create policy odd on stock.lost for update using (" + write + ") with check (" + read + ")", true},
		{"removes from every shop", "create policy odd on stock.lost for delete using (" + read + ")", true},
		{"forgets which shops are allowed", "create policy odd on stock.lost for delete using (shop_id = org.shop())", true},
		{"reads more", "create policy odd on stock.lost for select using (" + read + " or shop_id is null)", true},
		{"narrows for all", right + "create policy odd on stock.lost as restrictive for select using (" + read + ")", true},
	} {
		t.Run("db/S18 "+c.name, func(t *testing.T) {
			exec(t, d.Owner, "create table stock.lost (shop_id bigint, id bigint);"+c.sql)
			var want []string
			if c.wrong {
				want = []string{"stock.lost odd"}
			}
			if found := list(t, d.Owner, mixed); !slices.Equal(found, want) {
				t.Errorf("got %v, want %v", found, want)
			}
			exec(t, d.Owner, "drop table stock.lost")
		})
	}
	for table, want := range map[string]int{"payroll.lost (shop_id bigint, legal_entity_id bigint)": 0, "stock.lost (legal_entity_id bigint)": 0, "stock.lost (legal_entity_id bigint, shop_id bigint)": 1} {
		t.Run("db/S18 policy of the legal entity on "+table, func(t *testing.T) {
			name, _, _ := strings.Cut(table, " ")
			exec(t, d.Owner, "create table "+table+"; create policy odd on "+name+" using (legal_entity_id = (select org.legal_entity()))")
			if found := list(t, d.Owner, mixed); len(found) != want {
				t.Errorf("got %v", found)
			}
			exec(t, d.Owner, "drop table "+name)
		})
	}
}

// Reads the structure, so it also covers the tables and views of later migrations. A view may use
// timestamp: a report needs the Thai day of a timestamptz.
func TestStructureKeepsExactMoneyAndTime(t *testing.T) {
	d := dbtest.New(t)
	exec(t, d.Owner, `create domain stock.unit_cost as numeric; -- a cost that does not divide evenly. A price is a bigint of satang
		create domain stock.rate as double precision;
		create type stock.visit as (id bigint, at timestamp);
		create type stock.rates as range (subtype = double precision);
		create table stock.fine (price bigint, cost stock.unit_cost, costs stock.unit_cost[], expires date, at timestamptz, lasts interval, open tstzrange, note text);
		create view stock.report as select price, at at time zone 'Asia/Bangkok' as thai from stock.fine`)
	if found := list(t, d.Owner, inexact); len(found) != 0 {
		t.Fatalf("db/S16 wrong: %v", found)
	}
	inTable := []string{
		"real", "double precision", "money", "timestamp", "time", "timetz",
		"real[]", "stock.rate", "stock.rate[]", "stock.rates", "stock.visit", "tsrange", "tsmultirange",
		"point", "line", "lseg", "box", "path", "polygon", "circle",
	}
	inView := []string{"real", "double precision", "money", "stock.rate[]", "circle"}
	check := func(kind, create, drop string) {
		t.Run("db/S16 "+kind, func(t *testing.T) {
			exec(t, d.Owner, create)
			if found := list(t, d.Owner, inexact); !slices.Equal(found, []string{"stock.lost.kept"}) {
				t.Errorf("the mistake is not found: %v", found)
			}
			exec(t, d.Owner, drop)
		})
	}
	for _, kind := range inTable {
		check(kind, "create table stock.lost (id bigint, kept "+kind+")", "drop table stock.lost")
	}
	for _, kind := range inView {
		check("view with "+kind, "create view stock.lost as select null::"+kind+" as kept", "drop view stock.lost")
	}
}
