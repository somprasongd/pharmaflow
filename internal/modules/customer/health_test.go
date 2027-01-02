package customer

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// The server cannot write any of this, so the account of the owner does. All drugs and conditions are made up, and all days are in 2026.

func ill(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	s, owner := merging(t)
	change(t, owner, `insert into drugref.warning_topic (code, name_th, kind) values ('made_up', 'โรคสมมติ ก', 'disease'), ('made_up_too', 'โรคสมมติ ข', 'disease'), ('allergy_made_up', 'แพ้กลุ่มยาสมมติ', 'allergy');
		insert into drugref.ingredient (code, name_en) values ('ING-99999', 'made up')`)
	return s, owner
}

const last = " where id = (select max(id) from customer.customer_asked)"

// says adds an answer, with each of these on the list.
func says(t *testing.T, owner *pgxpool.Pool, file int, about string, isYes bool, day string, these ...string) {
	t.Helper()
	change(t, owner, fmt.Sprintf(`insert into customer.customer_asked (legal_entity_id, customer_id, about, is_yes, asked_at, asked_by, asked_at_shop_id, device_id) values (1, %d, '%s', %t, '2026-%s 12:00+07', 4, 1, 1)`, file, about, isYes, day))
	for _, one := range these {
		more, values := "", ""
		if about == "allergy" {
			more, values = ", created_by, created_shop_id", ", 4, 1"
		}
		change(t, owner, "insert into customer.customer_"+about+" (legal_entity_id, customer_id, asked_id, raw_text"+more+") select 1, customer_id, id, '"+one+"'"+values+" from customer.customer_asked"+last)
	}
}

func confirm(t *testing.T, owner *pgxpool.Pool) {
	t.Helper()
	change(t, owner, "update customer.customer_asked set confirmed_at = now(), confirmed_by = 4"+last)
}

func agreed(context.Context, db.Reader, Files) (bool, error) { return true, nil }

var both = []org.Right{org.ViewAllergies, org.ViewHealth}

func (s *Service) looks(t *testing.T, who db.Actor, key pgtype.UUID, mayUse consent, about ...org.Right) (out Health, code string) {
	t.Helper()
	err := s.db.Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) (err error) {
		out, err = healthOf(ctx, tx, key, mayUse, about)
		return err
	})
	return out, said(t, err)
}

// health is what the pharmacist sees of a file, when the customer agreed.
func (s *Service) health(t *testing.T, n int) string {
	t.Helper()
	h, code := s.looks(t, pharmacist, keyOf(n), agreed, both...)
	if code != "" || h.AllergiesUse != Usable || h.HealthUse != Usable {
		t.Fatalf("%s %+v", code, h)
	}
	return list("allergy", h.Allergy, h.Allergies) + conditions(h) + list(", medicine", h.Medicine, h.Medicines)
}

func conditions(h Health) (text string) {
	for _, topic := range slices.Sorted(maps.Keys(h.Conditions)) {
		text += list(", "+topic, h.Conditions[topic], nil)
	}
	return text
}

func list(name string, a Answer, drugs []Drug) string {
	day := func(s *Said) string {
		if s == nil {
			return ""
		}
		return fmt.Sprintf(" %s/%d/%d", s.At.UTC().Format("01-02"), s.Staff, s.Shop)
	}
	text := name + " " + string(a.Is) + day(a.Said)
	if a.IsConflict {
		text += " conflict"
	}
	for _, d := range drugs {
		for _, its := range []*string{d.Group, d.Text} {
			if its != nil {
				text += " +" + *its
			}
		}
		if d.Ingredient != nil {
			text += " +ingredient"
		}
		text += day(d.Said)
	}
	return text
}

func TestHealthOnFile(t *testing.T) {
	s, owner := ill(t)
	equal(t, "CUS-01/S30 nobody asked", s.health(t, 1), "allergy not_asked, medicine not_asked")
	says(t, owner, 1, "allergy", false, "03-01")
	says(t, owner, 1, "medicine", false, "03-01")
	says(t, owner, 1, "made_up", false, "03-01")
	says(t, owner, 1, "made_up", true, "02-01") // came later
	equal(t, "CUS-01/S30 there is none", s.health(t, 1), "allergy none 03-01/4/1, made_up none 03-01/4/1, medicine none 03-01/4/1")
	says(t, owner, 1, "medicine", true, "03-02")
	says(t, owner, 1, "made_up", true, "03-02")
	equal(t, "CUS-01/S30 it is not known which", s.health(t, 1), "allergy none 03-01/4/1, made_up yes 03-02/4/1, medicine yes 03-02/4/1")

	says(t, owner, 1, "allergy", true, "03-03", "ยาสมมติ ก", "ยาสมมติ ข")
	says(t, owner, 1, "medicine", true, "03-03", "ยาสมมติ ค")
	change(t, owner, `update customer.customer_allergy set ended_at = now(), ended_by = 4, ended_shop_id = 1, ended_reason = 'made up' where raw_text = 'ยาสมมติ ก'`)
	equal(t, "CUS-01/S31 CUS-01/S32 what still counts, as it was said", s.health(t, 1), "allergy yes 03-03/4/1 +ยาสมมติ ข 03-03/4/1, made_up yes 03-02/4/1, medicine yes 03-03/4/1 +ยาสมมติ ค 03-03/4/1")
	says(t, owner, 1, "allergy", false, "03-04")
	equal(t, "CUS-01/S32 none later ends nothing", strings.Split(s.health(t, 1), ",")[0], "allergy yes 03-03/4/1 conflict +ยาสมมติ ข 03-03/4/1")
	change(t, owner, `update customer.customer_allergy set ended_at = now(), ended_by = 4, ended_shop_id = 1, ended_reason = 'made up' where ended_at is null`)
	equal(t, "CUS-01/S32 all ended, and then none", strings.Split(s.health(t, 1), ",")[0], "allergy none 03-04/4/1")

	says(t, owner, 2, "allergy", true, "03-01", "ยาสมมติ ก")
	change(t, owner, `update customer.customer_allergy set ended_at = now(), ended_by = 4, ended_shop_id = 1, ended_reason = 'made up' where ended_at is null`)
	equal(t, "CUS-01/S32 all ended, and nobody said none", s.health(t, 2), "allergy not_asked, medicine not_asked")
	equal(t, "CUS-01/S32 the rows stay", rows(t, owner, "select count(*) from customer.customer_allergy"), 3)
	change(t, owner, `insert into customer.customer_allergy (legal_entity_id, customer_id, ingredient_id, drug_group, created_by, created_shop_id) select 1, 3, id, 'allergy_made_up', 4, 1 from drugref.ingredient where code = 'ING-99999'`)
	equal(t, "CUS-01/S31 from another program", s.health(t, 3), "allergy yes +allergy_made_up +ingredient, medicine not_asked")
}

func TestHealthIsKept(t *testing.T) {
	s, owner := ill(t)
	says(t, owner, 1, "allergy", true, "03-01", "ยาสมมติ ก")
	says(t, owner, 1, "allergy", false, "03-02")
	says(t, owner, 1, "medicine", true, "03-03", "ยาสมมติ ข")
	s.health(t, 1)
	confirm(t, owner)
	change(t, owner, `update customer.customer_allergy set ended_at = now(), ended_by = 4, ended_shop_id = 1, ended_reason = 'made up'`)
	const asks, allergy = "insert into customer.customer_asked (legal_entity_id, customer_id, asked_at, asked_by, asked_at_shop_id, about, is_yes) values (1, 1, ", "insert into customer.customer_allergy (legal_entity_id, created_by, created_shop_id, customer_id, asked_id, raw_text) values (1, 4, 1, "
	for _, c := range []struct{ what, sql, want string }{
		{"CUS-01/S30 not known", asks + "'2026-03-01', 4, 1, 'allergy', null)", "23502"},
		{"CUS-01/S30 a clock that is ahead", asks + "now() + interval '1 minute', 4, 1, 'allergy', true)", "customer_asked_not_ahead"},
		{"CUS-01/S31 no such condition", asks + "'2026-03-01', 4, 1, 'nothing', true)", "customer_asked_topic_fkey"},
		{"CUS-01/S31 an allergy as a condition", asks + "'2026-03-01', 4, 1, 'allergy_made_up', true)", "customer_asked_about_check"},
		{"CUS-01/S31 a group that is none", "insert into customer.customer_allergy (legal_entity_id, created_by, created_shop_id, customer_id, drug_group) values (1, 4, 1, 1, 'made_up')", "customer_allergy_drug_group_check"},
		{"CUS-01/S31 an allergy to nothing", allergy + "1, 1, null)", "customer_allergy_of_something"},
		{"CUS-01/S31 a medicine that is none", "insert into customer.customer_medicine (legal_entity_id, customer_id, asked_id) values (1, 1, 3)", "customer_medicine_of_something"},
		{"CUS-01/S31 of another file", allergy + "2, 1, 'x')", "customer_allergy_of_a_yes"},
		{"CUS-01/S31 of a no", allergy + "1, 2, 'x')", "customer_allergy_of_a_yes"},
		{"CUS-01/S31 of another question", allergy + "1, 3, 'x')", "customer_allergy_of_a_yes"},
		{"CUS-01/S32 ended without a reason", "insert into customer.customer_allergy (legal_entity_id, created_by, created_shop_id, customer_id, raw_text, ended_at, ended_by, ended_shop_id) values (1, 4, 1, 1, 'x', now(), 4, 1)", "customer_allergy_ended_by_one"},
		{"CUS-01/S33 another answer", "update customer.customer_asked set is_yes = false where id = 1", "customer_asked_kept"},
		{"CUS-01/S33 confirmed twice", "update customer.customer_asked set confirmed_at = now() where id = 3", "customer_asked_kept"},
		{"CUS-01/S33 another allergy", "update customer.customer_allergy set raw_text = 'x'", "customer_allergy_kept"},
		{"CUS-01/S33 no end after all", "update customer.customer_allergy set ended_at = null, ended_by = null, ended_shop_id = null, ended_reason = null", "customer_allergy_kept"},
		{"CUS-01/S33 another medicine", "update customer.customer_medicine set raw_text = 'x'", "customer_medicine_kept"},
		{"CUS-01/S33 somebody else looked", "update customer.health_access_log set opened_by = 1", "health_access_log_kept"},
	} {
		if p, _ := errors.AsType[*pgconn.PgError](dbtest.Exec(t, owner, c.sql)); p == nil || p.ConstraintName != c.want && p.Code != c.want || strings.Contains(p.Error(), "สมมติ") {
			t.Errorf("%s: %+v", c.what, p)
		}
	}
	for _, sql := range []string{
		asks + "'2026-03-01', 4, 1, 'allergy', true)", allergy + "1, 1, 'x')", "insert into customer.customer_medicine (legal_entity_id, customer_id, asked_id, raw_text) values (1, 1, 3, 'x')",
		"update customer.customer_asked set confirmed_at = now(), confirmed_by = 4", "update customer.customer_allergy set ended_at = now()", "update customer.customer_medicine set raw_text = 'x'", "update customer.health_access_log set about = 'health'",
		"insert into customer.health_access_log (customer_id, about, opened_by) values (1, 'health', 1)", "delete from customer.customer_asked", "delete from customer.customer_allergy", "delete from customer.customer_medicine", "delete from customer.health_access_log",
	} {
		err := s.db.Write(t.Context(), pharmacist, func(ctx context.Context, tx *db.Tx) error { _, err := tx.Exec(ctx, sql); return err })
		if p, _ := errors.AsType[*pgconn.PgError](err); p == nil || p.Code != "42501" {
			t.Errorf("CUS-01/S33 the server may not: %s: %v", sql, err)
		}
	}
}

func TestWhoSeesHealth(t *testing.T) {
	s, owner := ill(t)
	says(t, owner, 1, "allergy", true, "03-01", "ยาสมมติ ก")
	says(t, owner, 1, "medicine", true, "03-01", "ยาสมมติ ข")
	says(t, owner, 1, "made_up", true, "03-01")
	change(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 7, 'view-allergies', false)")
	const looked = "select concat_ws(' ', customer_id, about, opened_by, opened_at_shop_id, device_id, opened_at > now() - interval '1 hour') from customer.health_access_log order by id"

	h, _ := s.looks(t, branch, keyOf(1), agreed, both...)
	equal(t, "CUS-01/S34 an assistant", list(string(h.AllergiesUse), h.Allergy, h.Allergies)+fmt.Sprintf(" %s %v %v %v", h.HealthUse, h.Conditions, h.Medicine, h.Medicines), "usable yes 03-01/4/1 +ยาสมมติ ก 03-01/4/1 no_right map[] { <nil> false} []")
	h, _ = s.looks(t, noCustomers, keyOf(1), agreed, both...)
	equal(t, "CUS-01/S34 only the rest", fmt.Sprint(h.AllergiesUse, h.Allergy, h.Allergies, " ", h.HealthUse)+conditions(h)+list(", medicine", h.Medicine, h.Medicines), "no_right{ <nil> false} [] usable, made_up yes 03-01/4/1, medicine yes 03-01/4/1 +ยาสมมติ ข 03-01/4/1")
	equal(t, "CUS-01/S36 only what was read", rows(t, owner, looked), "1 allergies 2 2 t, 1 health 7 1 t")
	withDevice := pharmacist
	withDevice.Device = 1
	s.looks(t, withDevice, keyOf(3), agreed, org.ViewHealth)
	equal(t, "CUS-01/S36 also when there is nothing", rows(t, owner, looked), "1 allergies 2 2 t, 1 health 7 1 t, 3 health 4 1 1 t")
	_, here4 := s.looks(t, otherPharmacist, keyOf(1), agreed, both...)
	_, nowhere := s.looks(t, otherPharmacist, keyOf(9), agreed, both...)
	equal(t, "CUS-01/S37 another legal entity", here4+" "+nowhere, "customer_not_found customer_not_found")
	if err := s.db.Read(t.Context(), otherPharmacist, func(ctx context.Context, r db.Reader) error {
		var n int
		err := r.QueryRow(ctx, "select (select count(*) from customer.customer_asked) + (select count(*) from customer.customer_allergy) + (select count(*) from customer.customer_medicine)").Scan(&n)
		equal(t, "CUS-01/S37 no row of it", n, 0)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	// Nobody can read a row from here on, so an answer comes without one.
	change(t, owner, "revoke select on customer.customer_asked, customer.customer_allergy, customer.customer_medicine from pharmaflow_app")
	for _, n := range []int{1, 3, 9} {
		h, code := s.looks(t, here, keyOf(n), agreed, both...)
		equal(t, "CUS-01/S34 nothing tells whether there is something", fmt.Sprintf("%+v%s", h, code), fmt.Sprintf("%+v", Health{AllergiesUse: NoRight, HealthUse: NoRight}))
	}
	for _, n := range []int{1, 3} {
		var h Health
		if err := s.db.Write(t.Context(), pharmacist, func(ctx context.Context, tx *db.Tx) (err error) {
			h, err = HealthOf(ctx, tx, keyOf(n), both...)
			return err
		}); err != nil {
			t.Fatalf("CUS-01/S35 a row was read: %v", err)
		}
		equal(t, "CUS-01/S35 without a consent", fmt.Sprintf("%+v", h), fmt.Sprintf("%+v", Health{AllergiesUse: NoConsent, HealthUse: NoConsent}))
	}
	equal(t, "CUS-01/S36 nothing was read", rows(t, owner, "select count(*) from customer.health_access_log"), 3)
	change(t, owner, `grant select on customer.customer_asked, customer.customer_allergy, customer.customer_medicine to pharmaflow_app; revoke insert (customer_id, about) on customer.health_access_log from pharmaflow_app`)
	if err := s.db.Write(t.Context(), pharmacist, func(ctx context.Context, tx *db.Tx) error {
		h, err := healthOf(ctx, tx, keyOf(1), agreed, both)
		equal(t, "CUS-01/S36 nobody can write it down", fmt.Sprintf("%+v", h), fmt.Sprintf("%+v", Health{}))
		return err
	}); err == nil || strings.Contains(err.Error(), "สมมติ") {
		t.Errorf("CUS-01/S36 CUS-01/S37 %v", err)
	}

	change(t, owner, `select set_config('pf.staff_id', '4', true), set_config('pf.organization_id', '1', true), set_config('pf.action', 'customer.answer_confirmed', true); update customer.customer_asked set confirmed_at = now(), confirmed_by = 4 where id = 1`)
	equal(t, "CUS-01/S37 what the audit log has", rows(t, owner, `select concat_ws(' ', action, change, entity, entity_id, before, after, other_columns) from platform.audit_log
		where entity ~ 'asked|allergy|medicine|health'`), "customer.answer_confirmed update customer.customer_asked 1 {confirmed_at,confirmed_by}")
}

func TestHealthOfMergedFiles(t *testing.T) {
	s, owner := ill(t)
	says(t, owner, 1, "allergy", true, "02-01", "ยาสมมติ ก")
	says(t, owner, 1, "medicine", true, "02-01", "ยาสมมติ ข")
	says(t, owner, 1, "made_up", true, "02-01")
	says(t, owner, 1, "made_up_too", false, "02-01")
	says(t, owner, 2, "allergy", false, "03-01")
	says(t, owner, 2, "medicine", true, "03-01", "ยาสมมติ ค")
	says(t, owner, 2, "made_up_too", false, "03-01")
	says(t, owner, 2, "made_up", false, "03-01")
	confirm(t, owner) // before the merge, so that decides nothing
	one, two := s.health(t, 1), s.health(t, 2)
	merge := func() {
		s.merges(t, 1, 2)
		change(t, owner, "update customer.customer_merge set created_at = '2026-06-01 12:00+07' where undone_at is null")
	}
	merge()
	change(t, owner, "delete from customer.health_access_log")
	const allergy = "allergy yes 02-01/4/1 conflict +ยาสมมติ ก 02-01/4/1, "
	merged := allergy + "made_up yes 02-01/4/1 conflict, made_up_too none 03-01/4/1, medicine yes 03-01/4/1 +ยาสมมติ ข 02-01/4/1 +ยาสมมติ ค 03-01/4/1"
	equal(t, "CUS-03/S40 CUS-03/S41 CUS-03/S42 by the main file", s.health(t, 2), merged)
	equal(t, "CUS-03/S44 every file", rows(t, owner, "select customer_id || about from customer.health_access_log order by id"), "2allergies, 1allergies, 2health, 1health")
	equal(t, "CUS-03/S40 by the other one", s.health(t, 1), merged)
	equal(t, "CUS-03/S43 split", s.splits(t, pharmacist, 1, 1)+s.health(t, 1)+s.health(t, 2), one+two)

	merge()
	says(t, owner, 1, "medicine", true, "05-01", "ยาสมมติ ง") // asked before the merge, and came after it
	equal(t, "CUS-03/S41 late", s.health(t, 2), strings.Replace(merged, "medicine yes 03-01/4/1 +ยาสมมติ ข 02-01/4/1 +ยาสมมติ ค 03-01/4/1", "medicine yes 05-01/4/1 +ยาสมมติ ค 03-01/4/1 +ยาสมมติ ง 05-01/4/1", 1))
	says(t, owner, 2, "medicine", false, "07-01")
	says(t, owner, 2, "allergy", false, "07-01")
	confirm(t, owner)
	says(t, owner, 2, "made_up", false, "07-01")
	equal(t, "CUS-03/S40 CUS-03/S41 CUS-03/S42 asked again", s.health(t, 1), allergy+"made_up yes 02-01/4/1 conflict, made_up_too none 03-01/4/1, medicine none 07-01/4/1")
	confirm(t, owner)
	says(t, owner, 1, "medicine", true, "07-02", "ยาสมมติ จ")
	equal(t, "CUS-03/S41 CUS-03/S42 in the merged file, and confirmed", s.health(t, 1), allergy+"made_up none 07-01/4/1, made_up_too none 03-01/4/1, medicine yes 07-02/4/1 +ยาสมมติ จ 07-02/4/1")
	equal(t, "CUS-03/S43 split again", s.splits(t, pharmacist, 1, 2)+s.health(t, 1), strings.Replace(one, "medicine yes 02-01/4/1 +ยาสมมติ ข 02-01/4/1", "medicine yes 07-02/4/1 +ยาสมมติ จ 07-02/4/1", 1))
	equal(t, "CUS-03/S43 the main one", s.health(t, 2), "allergy none 07-01/4/1, made_up none 07-01/4/1, made_up_too none 03-01/4/1, medicine none 07-01/4/1")
}
