package server

import (
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/modules/cash"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/customer"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/label"
	"github.com/somprasongd/pharmaflow/internal/modules/ops"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase"
	"github.com/somprasongd/pharmaflow/internal/modules/report"
	"github.com/somprasongd/pharmaflow/internal/modules/sale"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// Made-up people. boss owns shop 1, helper is an assistant there, and gone is closed.
const (
	boss, helper, gone = 1, 2, 3
	people             = `insert into org.organization (name) values ('group');
	insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b');
	insert into org.shop (legal_entity_id, name) values (1, 'one'), (2, 'two');
	insert into org.staff (organization_id, name, active) values (1, 'สมมติ เจ้าของ', true), (1, 'สมมติ ผู้ช่วย', true), (1, 'สมมติ ลาออก', false), (1, 'สมมติ บริษัทอื่น', true);
	insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (1, 2, 'assistant'), (1, 3, 'owner'), (2, 4, 'owner')`
)

// goods stands for a module with costs, which there is none of yet.
type goods struct{ calls int }

const goodsSpec = `
paths:
  /api/test-cost: { get: { x-permission: view-cost } }
  /api/test-goods/{id}: { get: { x-permission: sell } }
  /api/test-goods/costs: { get: { x-permission: view-cost } }
  /api/test-open: { get: { x-permission: public } }
`

func (g *goods) Register(r fiber.Router) {
	answer := func(c fiber.Ctx) error {
		g.calls++
		out := struct {
			Name string `json:"name"`
			Cost *int64 `json:"cost,omitempty"`
		}{Name: "สินค้าสมมติ"}
		if cost := int64(1250); org.CallerOf(c.Context()).May(org.ViewCost) {
			out.Cost = &cost
		}
		return c.JSON(out)
	}
	for _, path := range []string{"/api/test-cost", "/api/test-goods/costs", "/api/test-goods/:id", "/api/test-open"} {
		r.Get(path, answer)
	}
}

type client struct {
	app *fiber.App
	who org.Session // a device that is signed in; none when Shop is 0
	key string      // the Idempotency-Key, when it is not empty
}

// What the pending work says does not depend on how busy this machine is. The limits are tested in catalog and report.
var inAShop = comparing

func init() { comparing = time.Minute }

func start(t *testing.T, spec []byte, modules ...module) (*client, *pgxpool.Pool) {
	t.Helper()
	d := dbtest.New(t)
	if _, err := d.Owner.Exec(t.Context(), people); err != nil {
		t.Fatal(err)
	}
	staff := org.New(db.New(d.App))
	if modules == nil {
		modules = []module{staff, ops.New("1.2.3", d.App), cash.New(db.New(d.App)), catalog.New(db.New(d.App), drugref.New(), stock.HasMoved).Merging(stock.HadLot), label.New(db.New(d.App), catalog.New(db.New(d.App), drugref.New(), stock.HasMoved), drugref.New()), report.New(db.New(d.App), pending...).Waiting(time.Minute, time.Minute), stock.New(db.New(d.App)).Telling(sale.ReturnsOf).Tracing(purchase.KeptFrom).Naming(sale.BillsOf).Undoing(sale.CameBack).Numbering(purchase.ReceiptsOf), purchase.New(db.New(d.App), stock.New(db.New(d.App)).Undoing(sale.CameBack)), customer.New(db.New(d.App)), sale.New(db.New(d.App), stock.New(db.New(d.App)), catalog.New(db.New(d.App), drugref.New(), stock.HasMoved).Merging(stock.HadLot))}
	}
	c := &client{}
	c.app = build(spec, fstest.MapFS{}, func(fiber.Ctx) (org.Session, bool, error) { return c.who, c.who.Shop > 0, nil }, staff, modules...)
	return c, d.Owner
}

// as is a request from shop 1. Nobody has unlocked the device when staff is 0.
func (c *client) as(staff int64) *client { return in(1, staff) }

func in(shop, staff int64) *client {
	return &client{who: org.Session{Actor: db.Actor{Shop: shop, Staff: staff}}}
}

func nobody(fiber.Ctx) (org.Session, bool, error) { return org.Session{}, false, nil }

func (c *client) send(t *testing.T, target *client, method, path, body string) (int, string) {
	t.Helper()
	return c.sendAs(t, target, method, path, "application/json", body)
}

func (c *client) sendAs(t *testing.T, target *client, method, path, kind, body string) (int, string) {
	t.Helper()
	c.who = target.who
	req, err := http.NewRequestWithContext(t.Context(), method, "http://shop.test"+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if kind != "" {
		req.Header.Set("Content-Type", kind)
	}
	if target.key != "" {
		req.Header.Set("Idempotency-Key", target.key)
	}
	res, err := c.app.Test(req, fiber.TestConfig{Timeout: time.Minute, FailOnTimeout: true})
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	text, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(text)
}

func TestNobodyIsSignedIn(t *testing.T) {
	d := dbtest.New(t)
	if _, err := d.Owner.Exec(t.Context(), people); err != nil {
		t.Fatal(err)
	}
	all, err := operations(api.Spec)
	if err != nil {
		t.Fatal(err)
	}
	closed, owner := start(t, api.Spec)
	// An assistant has these rights. Without them there is no operation with a right that this one may use.
	if _, err := owner.Exec(t.Context(), "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 2, 'receive-goods', false), (1, 2, 'sell', false), (1, 2, 'view-customers', false)"); err != nil {
		t.Fatal(err)
	}
	for _, o := range all {
		path := regexp.MustCompile(`:\w+`).ReplaceAllString(o.path, "1")
		real := &client{app: New("1.2.3", d.App, fstest.MapFS{}, nil)} // as the program runs it
		status, body := real.send(t, real, o.method, path, "{}")
		if o.permission == public {
			if status == http.StatusUnauthorized {
				t.Errorf("SYS-02/S8 %s %s is public: %d", o.method, path, status)
			}
			continue
		}
		if status != http.StatusUnauthorized || !strings.Contains(body, `"code":"signed_out"`) || !strings.Contains(body, `"requestId":"`) {
			t.Errorf("SYS-02/S8 %s %s: %d %s", o.method, path, status, body)
		}
		status, body = closed.send(t, closed.as(0), o.method, path, "{}")
		if locked := strings.Contains(body, `"code":"locked"`); locked == (o.permission == device) || locked && status != http.StatusUnauthorized {
			t.Errorf("SYS-03/S10 %s %s on a locked device: %d %s", o.method, path, status, body)
		}
		if o.permission == device {
			continue
		}
		if status, _ := closed.send(t, closed.as(gone), o.method, path, "{}"); status != http.StatusUnauthorized {
			t.Errorf("SYS-02/S8 %s %s for somebody who is closed: %d", o.method, path, status)
		}
		if o.permission == person {
			continue
		}
		if status, _ := closed.send(t, closed.as(helper), o.method, path, "{}"); status != http.StatusForbidden {
			t.Errorf("SYS-02/S9 %s %s for an assistant: %d", o.method, path, status)
		}
	}
}

// Signing in may know who it was and still say no, as for a locked screen. The name alone opens nothing.
func TestKnownButNotSignedIn(t *testing.T) {
	d := dbtest.New(t)
	if _, err := d.Owner.Exec(t.Context(), people); err != nil {
		t.Fatal(err)
	}
	staff := org.New(db.New(d.App))
	locked := &client{app: build(api.Spec, fstest.MapFS{}, func(fiber.Ctx) (org.Session, bool, error) { return in(1, boss).who, false, nil }, staff, staff)}
	if status, body := locked.send(t, locked, "GET", "/api/staff", ""); status != http.StatusUnauthorized {
		t.Errorf("SYS-02/S8 known, and not signed in: %d %s", status, body)
	}
}

func TestCostStaysOnTheServer(t *testing.T) {
	g := &goods{}
	c, _ := start(t, []byte(goodsSpec), g)
	if status, body := c.send(t, c.as(helper), "GET", "/api/test-cost", ""); status != http.StatusForbidden || g.calls != 0 || strings.Contains(body, "1250") {
		t.Errorf("SYS-02/S9 refused: %d %s, module called %d times", status, body, g.calls)
	}
	if status, body := c.send(t, c.as(boss), "GET", "/api/test-cost", ""); status != http.StatusOK || !strings.Contains(body, `"cost":1250`) {
		t.Errorf("SYS-02/S9 the owner: %d %s", status, body)
	}
	if status, body := c.send(t, c.as(helper), "GET", "/api/test-goods/1", ""); status != http.StatusOK || strings.Contains(body, "cost") || strings.Contains(body, "1250") {
		t.Errorf("SYS-02/S9 the field: %d %s", status, body)
	}
	if status, body := c.send(t, c.as(boss), "GET", "/api/test-goods/1", ""); status != http.StatusOK || !strings.Contains(body, `"cost":1250`) {
		t.Errorf("SYS-02/S9 the field for the owner: %d %s", status, body)
	}
	if status, body := c.send(t, c, "GET", "/api/test-open", ""); status != http.StatusOK || strings.Contains(body, "cost") {
		t.Errorf("SYS-02/S8 public: %d %s", status, body)
	}
}

func TestOtherShopIsNotFound(t *testing.T) {
	c, _ := start(t, api.Spec)
	number := regexp.MustCompile(`"requestId":"[^"]*"`)
	answer := func(shop int64, method, path string) string {
		status, body := c.send(t, in(shop, boss), method, path, `{"version":1}`)
		return http.StatusText(status) + number.ReplaceAllString(body, "")
	}
	if there, not := answer(2, "GET", "/api/staff"), answer(9, "GET", "/api/staff"); there != not || !strings.HasPrefix(there, "Not Found") {
		t.Errorf("SYS-02/S10 a shop of others: %s, no shop: %s", there, not)
	}
	if there, not := answer(1, "POST", "/api/staff/4/deactivate"), answer(1, "POST", "/api/staff/99/deactivate"); there != not || !strings.HasPrefix(there, "Not Found") {
		t.Errorf("SYS-02/S10 a person of others: %s, nobody: %s", there, not)
	}
}

func TestEveryOperationIsChecked(t *testing.T) {
	for spec, want := range map[string]string{
		"paths: { /api/x: { get: { } } }":                                   `GET /api/x: x-permission is ""`,
		"paths: { /api/x: { post: { x-permission: veiw-cost } } }":          `POST /api/x: x-permission is "veiw-cost"`,
		"paths: { /api/x: { get: { x-permission: Device } } }":              `GET /api/x: x-permission is "Device"`,
		"paths: { /api/x: { query: { summary: x } } }":                      `QUERY /api/x`,
		"paths: { /other: { get: { x-permission: public } } }":              "/other: a path starts with /api",
		"paths: { /api/x: { get: { x-permission: [public, view-cost] } } }": "cannot unmarshal",
		"paths: [": "openapi.yaml",
	} {
		if _, err := operations([]byte(spec)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("SYS-02/S11 SYS-03/S30 %s: %v", spec, err)
		}
		func() {
			defer func() {
				if recover() == nil {
					t.Errorf("SYS-02/S11 SYS-03/S30 the server starts with %s", spec)
				}
			}()
			build([]byte(spec), fstest.MapFS{}, nobody, nil)
		}()
	}

	g := &goods{}
	c, _ := start(t, []byte(goodsSpec), g)
	// The assistant may read goods, not costs. No way to write the address reaches the module.
	for _, method := range []string{"GET", "HEAD", "POST", "PUT", "OPTIONS"} {
		for _, path := range []string{
			"/api/test-cost", "/API/TEST-COST", "/api/test-cost/", "/api/%74est-cost", "//api/test-cost", "/api//test-cost",
			"/api/./test-cost", "/api/test-goods/../test-cost", "/api/test-cost?x=1", "/api/test-goods/costs", "/Api/Test-Goods/Costs/", "/api/test-goods/cost%73",
		} {
			status, body := c.send(t, c.as(helper), method, path, "")
			if g.calls != 0 || status == http.StatusOK && strings.Contains(body, "cost") {
				t.Errorf("SYS-02/S11 %s %s: %d %s, module called %d times", method, path, status, body, g.calls)
			}
			g.calls = 0
		}
	}
	func() {
		defer func() {
			if err, ok := recover().(error); !ok || !strings.Contains(err.Error(), "GET /api/test-cost is not there") {
				t.Errorf("SYS-02/S11 a module serves what is not in openapi.yaml: %v", err)
			}
		}()
		build([]byte(strings.Replace(goodsSpec, "test-cost:", "test-price:", 1)), fstest.MapFS{}, nobody, nil, &goods{})
	}()

	// Each operation of the contract has a module behind its check.
	d := dbtest.New(t)
	all, err := operations(api.Spec)
	if err != nil {
		t.Fatal(err)
	}
	for _, o := range all {
		n := 0
		for _, r := range New("1.2.3", d.App, fstest.MapFS{}, nil).GetRoutes() {
			if r.Method == o.method && r.Path == o.path {
				n++
			}
		}
		if n != 2 {
			t.Errorf("SYS-02/S11 %s %s: %d routes, want its check and its module", o.method, o.path, n)
		}
	}
}

func TestStaffThroughHTTP(t *testing.T) {
	c, _ := start(t, api.Spec)
	const person = `{"name":"สมมติ ใหม่","licenseNo":null,"salesScope":"all","roles":[{"role":"assistant","validUntil":null}],"changes":[]}`
	for _, s := range []struct {
		scenario, method, path, body string
		status                       int
		want                         string
	}{
		{"SYS-02/S12", "POST", "/api/staff", person, 201, `{"id":5}`},
		{"SYS-02/S12", "POST", "/api/staff", person, 422, `"fields":[{"field":"name","message":"`},
		{"SYS-02/S12", "POST", "/api/staff", `{"name":`, 400, `"code":"bad_request"`},
		{"SYS-02/S12", "POST", "/api/staff", ``, 400, `"code":"bad_request"`},
		{"SYS-02/S12", "POST", "/api/staff/x/change", `{"version":1,"person":` + person + `}`, 400, `"code":"bad_request"`},
		{"SYS-02/S13", "POST", "/api/staff/5/change", `{"version":1,"person":` + strings.Replace(person, "ใหม่", "แก้แล้ว", 1) + `}`, 204, ""},
		{"SYS-02/S13", "POST", "/api/staff/5/change", `{"version":1,"person":` + person + `}`, 409, `"code":"changed"`},
		{"SYS-02/S14", "POST", "/api/staff/1/deactivate", `{"version":1}`, 403, `"code":"own_rights"`},
		{"SYS-02/S18", "POST", "/api/staff/5/deactivate", `{"version":2}`, 204, ""},
		{"SYS-02/S18", "POST", "/api/staff/5/reactivate", `{"version":3}`, 204, ""},
	} {
		if status, body := c.send(t, c.as(boss), s.method, s.path, s.body); status != s.status || !strings.Contains(body, s.want) {
			t.Errorf("%s %s %s: %d %s", s.scenario, s.path, s.body, status, body)
		}
	}
	_, body := c.send(t, c.as(boss), "GET", "/api/staff", "")
	var list []map[string]any
	if err := json.Unmarshal([]byte(body), &list); err != nil || len(list) != 4 {
		t.Fatalf("SYS-02/S12 %v %s", err, body)
	}
	if !strings.Contains(body, `{"id":5,"isYou":false,"now":{"active":true,"isElsewhere":false,"person":`+strings.Replace(`{"changes":[],"licenseNo":null,"name":"สมมติ ใหม่","roles":[{"role":"assistant","validUntil":null}],"salesScope":"all"}`, "ใหม่", "แก้แล้ว", 1)+`},"version":4}`) {
		t.Errorf("SYS-02/S12 an unknown number is null: %s", body)
	}
	if _, body := c.send(t, c.as(boss), "GET", "/api/rights", ""); !strings.Contains(body, `{"id":"dispense-controlled","licensed":true,"name":"ส่งมอบยาอันตราย/ควบคุมพิเศษ","roles":["pharmacist"]}`) {
		t.Errorf("SYS-02/S1 the list for the screen: %s", body)
	}
}
