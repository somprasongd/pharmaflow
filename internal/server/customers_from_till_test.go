package server_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

func TestCustomersFromADevice(t *testing.T) {
	text := logged(t)
	d := dbtest.New(t)
	token := strings.Repeat("a", 43)
	if err := dbtest.Exec(t, d.Owner, `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a');
		insert into org.shop (legal_entity_id, name) values (1, 'one'); insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'); insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('`+token+`'));
		create function public.fail() returns trigger language plpgsql as $$ begin raise exception '% %', new.name, new.phone; end $$;
		create trigger fail before insert on customer.customer for each row when (new.name like '%-Customer') execute function public.fail()`); err != nil {
		t.Fatal(err)
	}
	app := server.New("1.2.3", d.App, fstest.MapFS{}, nil)
	one := func(n int, name, phone string) string {
		return fmt.Sprintf(`"{\"key\":\"00000000-0000-4000-8000-00000000000%d\",\"name\":\"%s\",\"phone\":\"%s\",\"staffId\":1,\"at\":\"2026-12-31T10:15:00+07:00\"}"`, n, name, phone)
	}
	is := func(what, token string, status int, want string, all ...string) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, "http://shop.test/api/customers/from-till", strings.NewReader(`{"customers":[`+strings.Join(all, ",")+`]}`))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Cookie", "__Host-pharmaflow="+token)
		got, _, answer := send(t, app, req)
		if got != status || !strings.Contains(answer, want) || strings.Contains(answer, madeUp[1]) || strings.Contains(answer, "0800000000") {
			t.Errorf("%s: %d %s", what, got, answer)
		}
	}
	const files = "select count(*)::text from customer.customer"
	good := one(1, madeUp[1], madeUp[5])
	is("CUS-02/S44 nobody", "", 401, `"code":"signed_out"`, good)
	is("CUS-02/S44 locked", token, 200, `{"results":["ok"]}`, good)
	// The third one fails in the database, which says all of it.
	is("CUS-02/S42", token, 200, `{"results":["ok","other","failed","refused","refused"]}`, good, one(1, madeUp[0], madeUp[5]), one(2, madeUp[2], madeUp[5]), one(3, madeUp[1], madeUp[5]+"x"), `"`+madeUp[1]+`"`)
	is("CUS-02/S40 nothing", token, 200, `{"results":[]}`)
	is("CUS-02/S40 more than 50", token, 422, `"code":"invalid"`, strings.Split(strings.Repeat(good+"\n", 51), "\n")[:51]...)
	if err := dbtest.Exec(t, d.Owner, "update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'x' where id = 1; update org.device_session set ended_at = now(), ended_by = 1 where device_id = 1"); err != nil {
		t.Fatal(err)
	}
	is("CUS-02/S44 revoked", token, 401, `"code":"device_revoked"`, one(4, madeUp[1], madeUp[5]))
	if n := dbtest.Rows(t, d.Owner, files); n != "1" {
		t.Errorf("CUS-02/S44 %s files, want 1", n)
	}
	all := text()
	has(t, all, "a customer of a till could not be kept")
	private(t, all)
	if strings.Contains(all, "0800000000") {
		t.Error("CUS-02/S42 the phone is in the log")
	}
}
