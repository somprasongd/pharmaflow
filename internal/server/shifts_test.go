package server

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/modules/sale"
)

func TestShiftsThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	const cashOnly, seesOnly, neither, accountant = 5, 6, 7, 8
	// Shift 1 is of this shop, 2 of a shop of another legal entity and 3 of another shop of this one.
	if _, err := owner.Exec(t.Context(), `insert into org.shop (legal_entity_id, name) values (1, 'three'); insert into org.staff (organization_id, name) values (1, 'สมมติ ห้า'), (1, 'สมมติ หก'), (1, 'สมมติ เจ็ด'), (1, 'สมมติ บัญชี');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'owner'), (1, 6, 'owner'), (1, 7, 'owner'), (1, 8, 'accountant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) select 1, n, p, false from generate_series(5, 7) n, unnest(array['sell', 'manage-cash', 'view-expected-cash']) p where (n, p) not in ((5, 'manage-cash'), (6, 'view-expected-cash'));
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (2, 'A', 'หน้าร้าน', 4), (3, 'A', 'หน้าร้าน', 1);
		insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, kind, happened_at, amount, shown_expected, reason) select n, n, 'x', gen_random_uuid(), gen_random_uuid(), 1, 'close', '2026-12-01Z', 5, 98765, 'ทอนเงินผิด' from generate_series(1, 3) n`); err != nil {
		t.Fatal(err)
	}
	const list = "/api/shifts?from=2026-12-01&to=2026-12-01"
	for _, path := range []string{list, "/api/shifts/1"} {
		for who, want := range map[*client]int{c.as(boss): 200, c.as(helper): 200, c.as(cashOnly): 200, c.as(seesOnly): 200, c.as(neither): 403, c.as(accountant): 403, c.as(0): 401, {}: 401} {
			status, body := c.send(t, who, "GET", path, "")
			if status != want {
				t.Errorf("PAY-03/S22 %d asks %s: %d %.200s, want %d", who.who.Staff, path, status, body, want)
			}
			sees := who.who.Staff == boss || who.who.Staff == seesOnly
			for part, isThere := range map[string]bool{"98765": sees, "ทอนเงินผิด": sees && path != list, `"shown"`: sees && path != list, `"cash"`: sees, `"unsure"`: sees, `"outside"`: sees && path == list} {
				if strings.Contains(body, part) != isThere {
					t.Errorf("PAY-03/S20 PAY-03/S37 %d asks %s, and %s is there: %t", who.who.Staff, path, part, !isThere)
				}
			}
		}
	}
	if _, body := c.send(t, c.as(boss), "GET", list, ""); strings.Count(body, `"beganAt"`) != 1 {
		t.Errorf("PAY-03/S22 shifts of other shops: %s", body)
	}
	// Each shop has one that can be closed and one that cannot.
	if _, err := owner.Exec(t.Context(), `insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, kind, happened_at, amount) select n, n, 'x', gen_random_uuid(), gen_random_uuid(), 1 + s, 'open', '2026-01-01Z'::timestamptz + s * interval '1 day', 98765 from generate_series(1, 3) n, generate_series(1, 2) s`); err != nil {
		t.Fatal(err)
	}
	const canClose, cannot = `"kind":"shift.not_closed"`, `"kind":"shift.passed"`
	for who, want := range map[int64][2]int{boss: {1, 1}, helper: {1, 0}, cashOnly: {1, 1}, seesOnly: {0, 0}, neither: {0, 0}, accountant: {0, 0}} {
		status, body := c.send(t, c.as(who), "GET", "/api/pending", "")
		if got := [2]int{strings.Count(body, canClose), strings.Count(body, cannot)}; status != 200 || got != want || strings.Count(body, `"/sale/shifts?shift=`) != want[0]+want[1] || strings.Contains(body, "98765") {
			t.Errorf("PAY-03/S118 PAY-03/S119 the pending work of %d: %d %s", who, status, body)
		}
		if _, passed, isThere := strings.Cut(body, cannot); isThere && strings.Contains(passed, "นับ") {
			t.Errorf("PAY-03/S117 it tells to count: %s", passed)
		}
	}
	// Events 4 to 6 opened the shift that cannot be closed in shops 1 to 3. 10 to 12 are kept for people there.
	if _, err := owner.Exec(t.Context(), "insert into sale.shift_event (shop_id, device_id, content, why) select n, n, 'x', 'unreadable' from generate_series(1, 3) n"); err != nil {
		t.Fatal(err)
	}
	pending := func(who int64) string { _, body := c.send(t, c.as(who), "GET", "/api/pending", ""); return body }
	opened := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC) // more than a year ago from 2027 on, and then the address has an end
	if body := pending(cashOnly); !strings.Contains(body, `"openAt":"/sale/shifts?closed=false`+strings.ReplaceAll(sale.DaysFrom(opened, time.Now()), "&", `\u0026`)+`"`) {
		t.Errorf("PAY-03/S131 where the kind opens: %s", body)
	}
	const kept, why = `"kind":"shift.kept"`, "ขาด 98765"
	if !strings.Contains(pending(cashOnly), kept) || strings.Contains(pending(helper), kept) || strings.Contains(pending(seesOnly), kept) {
		t.Error("PAY-03/S124 not everybody who manages the cash hears of what is kept, or somebody else does")
	}
	for _, one := range []struct {
		who      *client
		id, want int
		scenario string
	}{
		{c.as(helper), 4, 403, "S128 no right"}, {c.as(seesOnly), 4, 403, "S128 only sees"}, {c.as(0), 4, 401, "S128 locked"},
		{c.as(cashOnly), 5, 404, "S128 of another legal entity"}, {c.as(cashOnly), 6, 404, "S128 of another shop"}, {c.as(cashOnly), 11, 404, "S128 kept elsewhere"}, {c.as(cashOnly), 12, 404, "S128 kept in another shop"}, {c.as(cashOnly), 999, 404, "S128 nothing"},
		{c.as(cashOnly), 7, 409, "S126 can be closed"}, {c.as(cashOnly), 4, 204, "S122"}, {c.as(boss), 4, 409, "S127 somebody else"}, {c.as(cashOnly), 10, 204, "S124"},
	} {
		if status, body := c.send(t, one.who, "POST", fmt.Sprintf("/api/shifts/%d/acknowledgement", one.id), `{"reason":"`+why+`"}`); status != one.want {
			t.Errorf("PAY-03/%s: %d %s, want %d", one.scenario, status, body, one.want)
		}
	}
	if body := pending(cashOnly); strings.Contains(body, kept) || strings.Contains(body, cannot) || !strings.Contains(body, canClose) {
		t.Errorf("PAY-03/S122 PAY-03/S124 it still waits: %s", body)
	}
	for who, sees := range map[int64]bool{boss: true, seesOnly: true, cashOnly: false, helper: false} {
		if _, body := c.send(t, c.as(who), "GET", "/api/shifts/4", ""); !strings.Contains(body, `"byId":5`) || strings.Contains(body, why) != sees {
			t.Errorf("PAY-03/S122 %d sees who acknowledged it, and why: %s", who, body)
		}
	}
	for id := 2; id <= 3; id++ {
		if status, body := c.send(t, c.as(boss), "GET", fmt.Sprintf("/api/shifts/%d", id), ""); status != 404 {
			t.Errorf("PAY-03/S22 shift %d of another shop: %d %s", id, status, body)
		}
	}

	// Each shop has one that was cut, longer ago than it gives to count.
	if _, err := owner.Exec(t.Context(), `truncate sale.shift_event cascade; insert into cash.cutoff_plan (shop_id, mode, count_minutes, updated_by) select n, 'cut', 30, 1 from generate_series(1, 3) n;
		insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, kind, happened_at, amount) select n, n, 'x', gen_random_uuid(), ('00000000-0000-4000-8000-00000000000' || n)::uuid, 1, 'open', '2026-12-01Z', 98765 from generate_series(1, 3) n;
		insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, kind, happened_at, cut_at) select n, n, 'x', gen_random_uuid(), ('00000000-0000-4000-8000-00000000000' || n)::uuid, 2, 'cut', '2026-12-01T11:00Z', '2026-12-01T11:00Z' from generate_series(1, 3) n`); err != nil {
		t.Fatal(err)
	}
	for who, want := range map[int64]int{boss: 1, helper: 1, cashOnly: 1, seesOnly: 0, neither: 0, accountant: 0} {
		body := pending(who)
		if strings.Count(body, `"openAt":"/sale/shifts?shift=`) != want || strings.Count(body, `"kind":"shift.`) != want || strings.Count(body, `"isUrgent":true,"items":[{"detail":"รอนับเงินหลังตัดยอด 1 รอบ"`) != want || strings.Contains(body, "98765") {
			t.Errorf("PAY-08/S106 PAY-08/S109 PAY-08/S110 the pending work of %d: %s", who, body)
		}
	}
}
