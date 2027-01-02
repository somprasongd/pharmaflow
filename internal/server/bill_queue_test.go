package server

import (
	"io/fs"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

func TestBillQueueThroughHTTP(t *testing.T) {
	dbtest.Alone(t, "it reads the log of the program")
	dir := t.TempDir()
	done := log.Open(dir)
	t.Cleanup(done)
	c, owner := start(t, api.Spec)
	const noCosts, own, noRefund, noReport, path, reason = 5, 6, 7, 8, "/api/bill-queue", "สมมติ เหตุผลที่พิมพ์"
	if _, err := owner.Exec(t.Context(), `insert into org.staff (organization_id, name, sales_scope) values (1, 'สมมติ ไม่เห็นทุน', 'all'), (1, 'สมมติ เห็นบิลตัวเอง', 'own'), (1, 'สมมติ คืนเงินไม่ได้', 'all'), (1, 'สมมติ ไม่เห็นรายงาน', 'all');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'owner'), (1, 6, 'owner'), (1, 7, 'owner'), (1, 8, 'owner');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 5, 'view-cost', false), (1, 7, 'refund', false), (1, 8, 'view-sales-report', false), (1, 2, 'view-cost', true);
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1);
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id) select 1, 1, gen_random_uuid(), 1, '{}', 'MADE-UP-' || n, n + 4 from generate_series(1, 2) n;
		insert into sale.sale_check (shop_id, sale_id, why) values (1, 1, 'below_cost'), (1, 2, 'total_other')`); err != nil {
		t.Fatal(err)
	}
	for who, one := range map[*client]struct {
		status int
		want   string // the numbers of the bills
	}{
		c.as(boss): {200, "MADE-UP-2 MADE-UP-1"}, c.as(noCosts): {200, "MADE-UP-2"}, c.as(own): {200, "MADE-UP-2"}, in(2, 4): {200, ""},
		c.as(noRefund): {403, ""}, c.as(helper): {403, ""}, c.as(0): {401, ""}, {}: {401, ""},
	} {
		status, body := c.send(t, who, "GET", path, "")
		got := []string{}
		for _, no := range []string{"MADE-UP-2", "MADE-UP-1"} {
			if strings.Contains(body, no) {
				got = append(got, no)
			}
		}
		if status != one.status || strings.Join(got, " ") != one.want || one.want == "MADE-UP-2" && strings.Contains(body, "below") {
			t.Errorf("BIL-01/S49 BIL-01/S50 %+v: %d %s, want %d %s", who.who.Actor, status, body, one.status, one.want)
		}
	}
	if status, body := c.send(t, c.as(boss), "GET", path+"?page=x", ""); status != http.StatusUnprocessableEntity {
		t.Errorf("BIL-01/S47 %d %s", status, body)
	}
	waits := func(staff int64) bool {
		t.Helper()
		_, body := c.send(t, c.as(staff), "GET", "/api/pending", "")
		return strings.Contains(body, `"kind":"bill.to_check","openAt":"/sale/bill-queue"`)
	}
	if !waits(boss) || !waits(noCosts) || waits(own) || waits(noRefund) || waits(helper) {
		t.Error("BIL-01/S59 only who may close an entry has it as work")
	}
	ref := func(staff int64) string {
		t.Helper()
		_, body := c.send(t, c.as(staff), "GET", path, "")
		_, after, _ := strings.Cut(body, `"ref":"`)
		its, _, _ := strings.Cut(after, `"`)
		return its
	}
	total, cost := ref(noCosts), strings.Replace(ref(noCosts), ".2.1", ".1.1", 1) // the second has the event of another bill
	for _, one := range []struct {
		who    *client
		body   string
		status int
		want   string
	}{
		{c.as(0), total, 401, "locked"}, {c.as(helper), total, 403, "forbidden"}, {c.as(noRefund), total, 403, "forbidden"}, {c.as(own), total, 403, "own_bills_only"},
		{in(2, 4), total, 404, "not_found"}, {c.as(noCosts), cost, 409, "entry_changed"}, {c.as(noCosts), total, 200, `"by":"สมมติ ไม่เห็นทุน","isByParty":null`}, {c.as(boss), total, 409, "โดย สมมติ ไม่เห็นทุน"},
	} {
		if status, body := c.send(t, one.who, "POST", path+"/close", `{"ref":"`+one.body+`","reason":"สมมติ"}`); status != one.status || !strings.Contains(body, one.want) {
			t.Errorf("BIL-01/S52 BIL-01/S54 %+v closes %s: %d %s, want %d %s", one.who.who.Actor, one.body, status, body, one.status, one.want)
		}
	}
	if !waits(boss) || waits(noCosts) {
		t.Error("BIL-01/S59 what is left is about costs")
	}
	if _, body := c.send(t, c.as(boss), "GET", path, ""); strings.Contains(body, "MADE-UP-2") || !strings.Contains(body, "MADE-UP-1") {
		t.Errorf("BIL-01/S51 what is left: %s", body)
	}

	if status, body := c.send(t, c.as(boss), "POST", path+"/close", `{"ref":"`+ref(boss)+`","reason":"`+reason+`"}`); status != 200 {
		t.Errorf("BIL-01/S51 %d %s", status, body)
	}
	for who, one := range map[*client]struct {
		status int
		want   string
	}{
		c.as(boss): {200, reason}, c.as(noRefund): {200, reason}, in(2, 4): {200, `{"closings":[]}`}, c.as(noCosts): {403, `"code":"forbidden"`}, c.as(noReport): {403, `"code":"forbidden"`},
		c.as(own): {403, `"code":"own_bills_only"`}, c.as(helper): {403, `"code":"forbidden"`}, c.as(0): {401, `"code":"locked"`}, {}: {401, `"code":"signed_out"`},
	} {
		if status, body := c.send(t, who, "GET", path+"/closed", ""); status != one.status || !strings.Contains(body, one.want) || one.want != reason && (strings.Contains(body, reason) || strings.Contains(body, "MADE-UP")) {
			t.Errorf("BIL-01/S334 %+v: %d %s, want %d %s", who.who.Actor, status, body, one.status, one.want)
		}
	}
	if status, body := c.send(t, c.as(boss), "GET", path+"/closed?party=maybe", ""); status != http.StatusUnprocessableEntity {
		t.Errorf("BIL-01/S332 %d %s", status, body)
	}
	if _, err := owner.Exec(t.Context(), "alter table sale.queue_closing rename to made_up"); err != nil {
		t.Fatal(err)
	}
	if status, body := c.send(t, c.as(boss), "GET", path+"/closed", ""); status != http.StatusInternalServerError {
		t.Errorf("BIL-01/S336 without its table: %d %s", status, body)
	}
	done()
	names, _ := fs.Glob(os.DirFS(dir), "*")
	for _, name := range names {
		if text, err := fs.ReadFile(os.DirFS(dir), name); err != nil || strings.Contains(string(text), reason) || !strings.Contains(string(text), path+"/closed") {
			t.Errorf("BIL-01/S336 the log: %s %v", text, err)
		}
	}
	if len(names) == 0 {
		t.Error("BIL-01/S336 nothing was written")
	}
}
