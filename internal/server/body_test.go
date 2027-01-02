package server

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io/fs"
	"maps"
	"net"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

func count(t *testing.T, owner *pgxpool.Pool, sql string) (n int) {
	t.Helper()
	if err := owner.QueryRow(t.Context(), sql).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestOnlyJSON(t *testing.T) {
	c, owner := start(t, api.Spec)
	const person = `{"name":"สมมติ ใหม่","licenseNo":null,"salesScope":"all","roles":[{"role":"owner","validUntil":null}],"changes":[]}`
	for _, r := range []struct{ kind, method, path, body string }{
		{"application/x-www-form-urlencoded", "POST", "/api/staff/2/deactivate", "version=1"},
		{"application/x-www-form-urlencoded", "POST", "/api/staff", "name=x&salesScope=all&roles[0][role]=owner"},
		{"multipart/form-data; boundary=x", "POST", "/api/staff/2/deactivate", "--x\r\nContent-Disposition: form-data; name=\"version\"\r\n\r\n1\r\n--x--\r\n"},
		{"application/xml", "POST", "/api/staff/2/deactivate", "<Seen><version>1</version></Seen>"},
		{"text/plain", "POST", "/api/staff", person},
		{"application/json-patch+json", "POST", "/api/staff", person},
		{"application/json, text/plain", "POST", "/api/staff", person},
		{"", "POST", "/api/staff", person},
		{"", "POST", "/api/staff/2/deactivate", ""},
		{"text/plain", "GET", "/api/staff", "x"},
		{"text/plain", "DELETE", "/api/nowhere", ""},
	} {
		for _, who := range []*client{c.as(boss), {}} { // the kind comes before who it is
			if status, body := c.sendAs(t, who, r.method, r.path, r.kind, r.body); status != http.StatusUnsupportedMediaType || !strings.Contains(body, `"code":"not_json"`) {
				t.Errorf("SYS-02/S26 %s %s as %q: %d %s", r.method, r.path, r.kind, status, body)
			}
		}
	}
	if n := count(t, owner, "select count(*) from org.staff where active"); n != 3 {
		t.Errorf("SYS-02/S26 %d people are active, want 3", n)
	}
	if status, body := c.sendAs(t, c.as(boss), "POST", "/api/staff", "Application/JSON; charset=utf-8", person); status != http.StatusCreated {
		t.Errorf("SYS-02/S26 JSON with its letters named: %d %s", status, body)
	}
	if status, _ := c.sendAs(t, c.as(boss), "GET", "/api/staff", "", ""); status != http.StatusOK {
		t.Errorf("SYS-02/S26 nothing is sent: %d", status)
	}
}

// sample is a body with every property that the contract describes.
func sample(s *schema) any {
	switch s.Type[0] {
	case "object":
		all := map[string]any{}
		for name, p := range s.Properties {
			all[name] = sample(p)
		}
		return all
	case "array":
		return []any{sample(s.Items)}
	case "integer", "number":
		return 1
	case "boolean":
		return true
	}
	return "x"
}

// holes are the places that must be there, and whether null may be.
func holes(s *schema, at []string, found map[string]bool) {
	for name, p := range s.Properties {
		here := append(slices.Clone(at), name)
		if slices.Contains(s.Required, name) {
			found[strings.Join(here, ".")] = slices.Contains(p.Type, "null")
		}
		holes(p, here, found)
	}
	if s.Items != nil {
		holes(s.Items, append(slices.Clone(at), "0"), found)
	}
}

// without changes one place in a sample.
func without(t *testing.T, s *schema, at string, how func(in map[string]any, name string)) string {
	t.Helper()
	body := sample(s)
	parts := strings.Split(at, ".")
	in := body
	for _, p := range parts[:len(parts)-1] {
		if list, ok := in.([]any); ok {
			in = list[0]
		} else {
			in = in.(map[string]any)[p]
		}
	}
	how(in.(map[string]any), parts[len(parts)-1])
	text, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	return string(text)
}

func TestNothingRequiredIsMissing(t *testing.T) {
	c, owner := start(t, api.Spec)
	if _, err := owner.Exec(t.Context(), "update org.staff set license_no = 'MADE-UP-1' where id = 1; insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'classify-drugs', true), (1, 1, 'edit-drug-register', true)"); err != nil { // an owner has all the others
		t.Fatal(err)
	}
	all, err := operations(api.Spec)
	if err != nil {
		t.Fatal(err)
	}
	tried := 0
	for _, o := range all {
		if o.body == nil {
			continue
		}
		path := strings.ReplaceAll(o.path, ":id", "2")
		found := map[string]bool{}
		holes(o.body, nil, found)
		refused := func(body string) string {
			status, text := c.send(t, c.as(boss), o.method, path, body)
			var a answer
			if err := json.Unmarshal([]byte(text), &a); err != nil && status != http.StatusNoContent {
				t.Fatalf("%v: %s", err, text)
			}
			names := []string{}
			for _, f := range a.Fields {
				if strings.Contains(f.Message, "ช่องนี้") { // the module has other words
					names = append(names, f.Field)
				}
			}
			return fmt.Sprintf("%d %v", status, names)
		}
		for at, mayBeNull := range found {
			if got := refused(without(t, o.body, at, func(in map[string]any, name string) { delete(in, name) })); got != fmt.Sprintf("422 [%s]", at) {
				t.Errorf("SYS-02/S27 %s %s without %s: %s", o.method, o.path, at, got)
			}
			if got := refused(without(t, o.body, at, func(in map[string]any, name string) { in[strings.ToUpper(name)] = in[name]; delete(in, name) })); got != fmt.Sprintf("422 [%s]", at) {
				t.Errorf("SYS-02/S27 %s %s with %s in capitals: %s", o.method, o.path, at, got)
			}
			got := refused(without(t, o.body, at, func(in map[string]any, name string) { in[name] = nil }))
			if (got == fmt.Sprintf("422 [%s]", at)) == mayBeNull {
				t.Errorf("SYS-02/S27 %s %s with null in %s: %s", o.method, o.path, at, got)
			}
			tried++
		}
	}
	if tried < 20 { // 9 of a person twice, 2 more with a change and one each to close and open
		t.Errorf("SYS-02/S27 tried %d places", tried)
	}
	// All of them at once, and nothing of it is saved.
	_, body := c.send(t, c.as(boss), "POST", "/api/staff/2/change", `{"version":1,"person":{"name":"สมมติ ผู้ช่วย","roles":[{"role":"assistant"}],"changes":null}}`)
	for _, want := range []string{"person.licenseNo", "person.salesScope", "person.roles.0.validUntil", "person.changes"} {
		if !strings.Contains(body, `"field":"`+want+`"`) {
			t.Errorf("SYS-02/S27 %s is not in %s", want, body)
		}
	}
	if n := count(t, owner, "select version from org.staff where id = 2"); n != 1 {
		t.Errorf("SYS-02/S27 saved %d times", n-1)
	}
	for _, body := range []string{`[]`, `null`, `"x"`, `{"version":"1"}`, `{"version":1} {}`, `{"version":[]}`, `{"version":1.5}`, `{"version":99999999999}`} {
		if status, text := c.send(t, c.as(boss), "POST", "/api/staff/2/deactivate", body); status != http.StatusBadRequest {
			t.Errorf("SYS-02/S27 %s has another form: %d %s", body, status, text)
		}
	}
	// The module gets what was checked, not a second name for it.
	status, body := c.send(t, c.as(boss), "POST", "/api/staff/2/change", `{"version":1,"person":{"name":"สมมติ ผู้ช่วย","licenseNo":null,"salesScope":"all","roles":[{"role":"assistant","validUntil":null}],"changes":[{"right":"sell","allowed":false}],"Changes":[]}}`)
	if n := count(t, owner, "select count(*) from org.staff_permission where staff_id = 2"); status != http.StatusNoContent || n != 1 {
		t.Errorf("SYS-02/S27 a second name: %d %s, %d changes saved", status, body, n)
	}
	// What is wrong with a value has the same kind of name.
	if _, body := c.send(t, c.as(boss), "POST", "/api/staff/2/change", `{"version":2,"person":{"name":"","licenseNo":null,"salesScope":"all","roles":[{"role":"assistant","validUntil":null}],"changes":[]}}`); !strings.Contains(body, `"field":"person.name"`) {
		t.Errorf("SYS-02/S27 the name of a field: %s", body)
	}
}

func TestSmallRequestGetsSmallAnswer(t *testing.T) {
	c, owner := start(t, api.Spec)
	form := func(roles, changes string) string {
		return `{"name":"สมมติ ใหม่","licenseNo":null,"salesScope":"all","roles":[` + roles + `],"changes":[` + changes + `]}`
	}
	many := func(one string, n int) string { return strings.TrimSuffix(strings.Repeat(one+",", n), ",") }
	const role, right = `{"role":"assistant","validUntil":null}`, `{"right":"x","allowed":true}`
	for name, r := range map[string]struct {
		body           string
		status, fields int
		more           bool
	}{
		"25 without anything":     {form(role, many("{}", 25)), 422, 50, false},
		"26 without anything":     {form(role, many("{}", 26)), 422, 50, true},
		"200 that are not known":  {form(role, many(right, 200)), 422, 50, true},
		"201 changes":             {form(role, many(right, 201)), 422, 1, false},
		"200000 empty roles":      {form(many("{}", 200_000), ""), 422, 1, false},
		"names that nobody knows": {`{"` + strings.Repeat("ก", 200_000) + `":1,` + many(`"x":{}`, 1000) + `}`, 422, 5, false},
		"100000 levels":           {strings.Repeat("[", 100_000) + strings.Repeat("]", 100_000), 400, 0, false},
	} {
		status, text := c.send(t, c.as(boss), "POST", "/api/staff", r.body)
		var a answer
		if err := json.Unmarshal([]byte(text), &a); err != nil {
			t.Fatalf("%v: %.200s", err, text)
		}
		if status != r.status || len(a.Fields) != r.fields || strings.Contains(a.Message, "มากกว่านี้") != r.more || len(text) > 10_000 {
			t.Errorf("SYS-02/S27 %s: %d with %d fields, %q, %d bytes", name, status, len(a.Fields), a.Message, len(text))
		}
	}
	// Fiber refuses more than one megabyte before the test can ask it without a network.
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = c.app.Listener(listener, fiber.ListenConfig{DisableStartupMessage: true}) }()
	var opened []net.Conn
	defer func() {
		for _, conn := range opened { // first, or the server waits for them
			_ = conn.Close()
		}
		_ = c.app.Shutdown()
	}()
	for size, want := range map[int]int{1 << 20: http.StatusCreated, 1<<20 + 1: http.StatusRequestEntityTooLarge} {
		text := form(role, "")
		if want == http.StatusCreated {
			text += strings.Repeat(" ", size-len(text))
		} else {
			text = strings.Repeat(" ", 8<<10) // the server answers when it has this and knows the size, and does not wait for the rest
		}
		conn, err := (&net.Dialer{}).DialContext(t.Context(), "tcp4", listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		opened = append(opened, conn)
		_ = conn.SetWriteDeadline(time.Now().Add(30 * time.Second)) // a server that reads nothing
		if _, err := fmt.Fprintf(conn, "POST /api/staff HTTP/1.1\r\nHost: shop.test\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n%s", size, text); err != nil {
			t.Fatal(err)
		}
		_ = conn.SetReadDeadline(time.Now().Add(30 * time.Second)) // a server that takes it would wait for the rest
		res, err := http.ReadResponse(bufio.NewReader(conn), nil)
		if err != nil {
			t.Fatalf("SYS-02/S27 %d bytes: %v", size, err)
		}
		_ = res.Body.Close()
		if res.StatusCode != want {
			t.Errorf("SYS-02/S27 %d bytes: %d, want %d", size, res.StatusCode, want)
		}
	}
	if n := count(t, owner, "select count(*) from org.staff"); n != 5 {
		t.Errorf("SYS-02/S27 %d people, want 5", n)
	}
}

func TestBodiesThatNothingCanCheck(t *testing.T) {
	const start = "paths: { /api/x: { post: { x-permission: public, requestBody: "
	for body, want := range map[string]string{
		"{ content: { application/json: { schema: { type: object } } } }":                                                                                            "a request body is required",
		"{ required: true, content: { text/plain: { schema: { type: string } } } }":                                                                                  "only application/json",
		"{ required: true, content: { application/json: { schema: { type: object } }, text/plain: { schema: { type: string } } } }":                                  "only application/json",
		"{ required: true, content: { application/json: { schema: { $ref: '#/components/schemas/Gone' } } } }":                                                       "there is no such schema",
		"{ required: true, content: { application/json: { schema: { $ref: '#/components/schemas/Me' } } } }":                                                         "only a name for itself",
		"{ required: true, content: { application/json: { schema: { type: object, properties: { a: { allOf: [] } } } } } }":                                          "a: a request body has a type everywhere",
		"{ required: true, content: { application/json: { schema: { type: object, properties: { a: { minLength: 1 } } } } } }":                                       "a: a request body has a type everywhere",
		"{ required: true, content: { application/json: { schema: { type: array, items: { type: string } } } } }":                                                    "has items and maxItems",
		"{ required: true, content: { application/json: { schema: { type: array, maxItems: 9 } } } }":                                                                "has items and maxItems",
		"{ required: true, content: { application/json: { schema: { type: object, additionalProperties: { type: string } } } } }":                                    "a request body has a type everywhere",
		"{ required: true, content: { application/json: { schema: { type: array, maxItems: 9, items: { type: object, required: [b], properties: { a: {} } } } } } }": "b is required and not described",
	} {
		if _, err := operations([]byte(start + body + " } } }\ncomponents: { schemas: { Me: { $ref: '#/components/schemas/Me' } } }")); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("SYS-02/S27 %s: %v", body, err)
		}
	}
	// A schema that holds itself is fine, and is checked all the way down.
	all, err := operations([]byte(start + "{ required: true, content: { application/json: { schema: { $ref: '#/components/schemas/Tree' } } } } } } }\n" +
		"components: { schemas: { Tree: { type: object, required: [id], properties: { id: { type: integer }, under: { type: array, maxItems: 9, items: { $ref: '#/components/schemas/Tree' } } } } } }"))
	if err != nil {
		t.Fatal(err)
	}
	var body any = map[string]any{"id": json.Number("1"), "under": []any{map[string]any{"id": json.Number("2"), "under": []any{map[string]any{}}}}}
	var missing []problem.Field
	if ok := all[0].body.missing(body, "", &missing); !ok || len(missing) != 1 || missing[0].Name != "under.0.under.0.id" {
		t.Errorf("SYS-02/S27 a tree: %v %v", missing, ok)
	}
	nine := func(one any) any { return map[string]any{"under": []any{one, one, one, one, one, one, one, one, one}} }
	if missing = nil; !all[0].body.missing(nine(nine(nine(map[string]any{}))), "", &missing) || len(missing) != problem.MostFields+1 {
		t.Errorf("SYS-02/S27 a wide tree: it collects %d fields", len(missing))
	}
	for range 5000 { // the name of the lowest field would hold every level
		body = map[string]any{"id": json.Number("1"), "under": []any{body}}
	}
	if missing = nil; all[0].body.missing(body, "", &missing) || len(missing) > 0 {
		t.Errorf("SYS-02/S27 a tree without end: %d fields", len(missing))
	}
}

func TestWhatIsOpen(t *testing.T) {
	all, err := operations(api.Spec)
	if err != nil {
		t.Fatal(err)
	}
	for permission, known := range map[string]map[string]string{public: open, device: onDevice, person: onPerson} {
		found := []string{}
		for _, o := range all {
			if o.permission == permission {
				found = append(found, o.method+" "+o.path)
			}
		}
		if slices.Sort(found); !slices.Equal(found, slices.Sorted(maps.Keys(known))) {
			t.Errorf("SYS-02/S28 SYS-03/S30 open with only %q: %v, and this test knows %v", permission, found, known)
		}
	}
}

type opens func(fiber.Router)

func (o opens) Register(r fiber.Router) { o(r) }

func TestFixedPathComesFirst(t *testing.T) {
	g := &goods{}
	c, owner := start(t, []byte(goodsSpec), g)
	if _, err := owner.Exec(t.Context(), "insert into org.staff (organization_id, name) values (1, 'สมมติ บัญชี'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'accountant')"); err != nil {
		t.Fatal(err)
	}
	const books = 5 // sees costs, and does not sell
	for path, want := range map[string][2]int{"/api/test-goods/costs": {200, 403}, "/API/Test-Goods/Costs/": {200, 403}, "/api/test-goods/1": {403, 200}} {
		for i, who := range []int64{books, helper} {
			if status, body := c.send(t, c.as(who), "GET", path, ""); status != want[i] {
				t.Errorf("SYS-02/S29 %s as %d: %d %s, want %d", path, who, status, body, want[i])
			}
		}
	}

	ok := func(c fiber.Ctx) error { return c.SendString("open") }
	for name, m := range map[string]struct {
		opens
		want string
	}{
		"the other order":             {func(r fiber.Router) { r.Get("/api/test-goods/:id", ok); r.Get("/api/test-goods/costs", ok) }, "GET /api/test-goods/costs: a module opens /api/test-goods/:id before it"},
		"Use":                         {func(r fiber.Router) { r.Use("/hidden", ok) }, "/hidden is not there"},
		"Use on /api":                 {func(r fiber.Router) { r.Use("/api", ok) }, "/api is not there"},
		"Use everywhere":              {func(r fiber.Router) { r.Use(ok) }, "/ is not there"},
		"Use on a path that is there": {func(r fiber.Router) { r.Use("/api/test-open", ok) }, "/api/test-open is not there"},
		"a group":                     {func(r fiber.Router) { r.Group("/hidden", ok) }, "/hidden is not there"},
		"another server":              {func(r fiber.Router) { a := fiber.New(); a.Get("/x", ok); r.Use("/hidden", a) }, "/hidden"},
	} {
		func() {
			defer func() {
				if err, _ := recover().(error); err == nil || !strings.Contains(err.Error(), m.want) {
					t.Errorf("SYS-02/S29 %s: %v", name, err)
				}
			}()
			build([]byte(goodsSpec), fstest.MapFS{}, nobody, nil, m)
		}()
	}
}

func TestDatabaseDoesNotAnswer(t *testing.T) {
	dbtest.Alone(t, "it reads the log of the program")
	dir := t.TempDir()
	closeLog := log.Open(dir)
	pool, err := pgxpool.New(t.Context(), "postgres://nobody@127.0.0.1:1/none?sslmode=disable&connect_timeout=2") // nothing listens there
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	staff := org.New(db.New(pool))
	c := &client{app: build(api.Spec, fstest.MapFS{}, func(fiber.Ctx) (org.Session, bool, error) { return in(1, boss).who, true, nil }, staff, staff)}
	if status, body := c.send(t, c, "GET", "/api/staff", ""); status != http.StatusServiceUnavailable || !strings.Contains(body, `"code":"database_unavailable"`) || !strings.Contains(body, `"requestId":"`) {
		t.Errorf("SYS-02/S30 %d %s", status, body)
	}
	closeLog()
	var written strings.Builder
	files, _ := fs.Glob(os.DirFS(dir), "*")
	for _, name := range files {
		text, err := fs.ReadFile(os.DirFS(dir), name)
		if err != nil {
			t.Fatal(err)
		}
		written.Write(text)
	}
	if !strings.Contains(written.String(), "GET /api/staff") || !strings.Contains(written.String(), "request failed") {
		t.Errorf("SYS-02/S30 the log: %s", written.String())
	}
}
