// Package server is the only place that knows every module: it wires their APIs, background
// jobs and sync receivers together and serves the web app.
package server

import (
	"context"
	"errors"
	"io/fs"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/gofiber/fiber/v3"
	fiberlog "github.com/gofiber/fiber/v3/log"
	"github.com/gofiber/fiber/v3/middleware/compress"
	"github.com/gofiber/fiber/v3/middleware/static"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/valyala/fasthttp"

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
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/jobs"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// answer is Problem in openapi.yaml.
type answer struct {
	Code      string       `json:"code"`
	Message   string       `json:"message"`
	RequestID string       `json:"requestId,omitempty"`
	Fields    []wrongField `json:"fields,omitempty"`
	Wait      int64        `json:"retryAfterSeconds,omitempty"`
}

type wrongField struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// module is the API of one module.
type module interface{ Register(fiber.Router) }

// New builds the HTTP server. web holds the built web app; without index.html only the API works. Pictures and PDFs are in
// store.
func New(version string, pool *pgxpool.Pool, web fs.FS, store *files.Store) *fiber.App {
	at := db.New(pool)
	staff := org.New(at)
	shelf, goods, products := files.NewShelf(at, store), stock.New(at).Telling(sale.ReturnsOf).Tracing(purchase.KeptFrom).Naming(sale.BillsOf).Undoing(sale.CameBack).Numbering(purchase.ReceiptsOf), catalog.New(at, drugref.New(), stock.HasMoved).Telling(label.DrugChanged).Merging(stock.HadLot)
	sales := sale.New(at, goods, products)
	return build(api.Spec, web, staff.SignedIn, staff, staff, ops.New(version, pool), cash.New(at), products, label.New(at, products, drugref.New()), report.New(at, pending...), goods, purchase.New(at, goods), customer.New(at).Counting(sales.CountCustomerBills), sales, fileAPI{shelf, products, sales, sending}, uploadAPI{staff, products, sales, shelf, sending})
}

// mostBytes is the size of a request that is not a file. JSON takes far more memory than its text, and the machine of a shop is small.
const mostBytes = 1 << 20

// build puts the server together: staff says what a caller may do, and modules serve the contract. It panics
// when the contract is wrong: that is a mistake in the program, which every test of the server finds.
func build(spec []byte, web fs.FS, who signIn, staff *org.Service, modules ...module) *fiber.App {
	all, err := operations(spec)
	if err != nil {
		panic(err)
	}
	fiberlog.SetOutput(log.Library())
	var f failures
	app := fiber.New(fiber.Config{AppName: "PharmaFlow", ErrorHandler: f.onError, BodyLimit: mostBytes, StreamRequestBody: true}) // read by onlyJSON, or by who takes a file
	app.Use(numbered, func(c fiber.Ctx) error { onlyFromHere(c.Set); return c.Next() }, f.caught)
	// Fiber answers an unknown method before all of these.
	serve := app.Server().Handler
	app.Server().Handler = func(c *fasthttp.RequestCtx) { onlyFromHere(c.Response.Header.Set); serve(c) }

	if err := unlisted(all, modules); err != nil {
		panic(err)
	}
	app.Use("/api", notKept)
	page := pageOf(web)
	app.Use("/api", page.tell)
	guard(app, all, page.compare(who), staff)
	// Megabytes for a big shop, over the Wi-Fi of a till. Of the request it repeats only numbers, so its size tells nobody a secret.
	app.Use("/api", compress.New(compress.Config{Level: compress.LevelBestSpeed, Next: func(c fiber.Ctx) bool { return !strings.HasPrefix(c.Path(), "/api/sale-set") }}))
	for _, m := range modules {
		m.Register(app)
	}
	// In the contract, but no module serves it.
	app.All("/api/*", func(fiber.Ctx) error { return errNotFound })
	// Browsers keep the page with web/src/sw.ts. Nothing on the way may keep them from the next version.
	fresh := func(c fiber.Ctx) error { c.Set(fiber.HeaderCacheControl, "no-cache"); return c.Next() }
	app.Get("/", fresh)
	app.Get("/sw.js", fresh, worker(web))
	app.Use(static.New("", static.Config{FS: web}))
	// A page from before an upgrade may ask for a file that is gone. It must not get a page instead.
	app.Get("/assets/*", func(c fiber.Ctx) error { return c.SendStatus(http.StatusNotFound) })
	// Pages are routed in the browser, so every other address gets the same file.
	app.Get("/*", func(c fiber.Ctx) error {
		page, err := fs.ReadFile(web, "index.html")
		if err != nil {
			return c.Status(http.StatusNotFound).SendString("ยังไม่ได้สร้างหน้าเว็บ ให้รัน make build หรือ make dev")
		}
		c.Set(fiber.HeaderCacheControl, "no-cache")
		return c.Type("html", "utf-8").Send(page)
	})
	var patterns []string
	for _, r := range app.GetRoutes() {
		patterns = append(patterns, r.Path)
	}
	f.routes = log.NewRoutes(patterns...)
	return app
}

// Jobs is every kind of job and what does it, one line each:
//
//	{Kind: sale.Sold, Do: law.OnSold}
func Jobs(pool *pgxpool.Pool, store *files.Store) []jobs.Work {
	shelf := files.NewShelf(db.New(pool), store)
	return []jobs.Work{
		{Kind: "file.check", Every: time.Hour, Limit: time.Hour, Do: func(ctx context.Context, _ db.Actor, _ int64) error { return shelf.Compare(ctx) }},
		{Kind: "org.old_pin_keys", Every: 24 * time.Hour, Do: func(ctx context.Context, _ db.Actor, _ int64) error { return org.New(db.New(pool)).ForgetPINKeys(ctx) }},
		{Kind: "org.waiting_pins", Every: 2 * time.Minute, Do: func(ctx context.Context, _ db.Actor, _ int64) error {
			return org.New(db.New(pool)).CheckWaitingPINs(ctx)
		}},
	}
}

const requestID = "X-Request-Id"

// numbered gives every request the number that its lines in the log carry. A number that the caller
// sends is ignored: it could hold anything.
func numbered(c fiber.Ctx) error {
	c.SetContext(log.WithRequest(c.Context()))
	c.Set(requestID, log.RequestID(c.Context()))
	return c.Next()
}

// notKept keeps answers out of the disk of a till that several people use: they hold names and licence numbers.
func notKept(c fiber.Ctx) error {
	c.Set(fiber.HeaderCacheControl, "no-store")
	return c.Next()
}

// failures answers what went wrong and logs the cause.
type failures struct{ routes log.Routes }

// caught answers a panic. It is always our mistake, whatever the value is. The recover package of Fiber
// would lose where it happened, and with its stack trace on it prints the value, which can hold a
// customer.
func (f *failures) caught(c fiber.Ctx) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = f.failed(c, log.Err(log.Caught(r)))
		}
	}()
	return c.Next()
}

var errNotFound = problem.New(problem.NotFound, "not_found", "ไม่พบรายการที่เรียก")

// The only place that knows which status a problem has.
var statuses = map[problem.Kind]int{
	problem.SignedOut:   http.StatusUnauthorized,
	problem.Forbidden:   http.StatusForbidden,
	problem.NotFound:    http.StatusNotFound,
	problem.Conflict:    http.StatusConflict,
	problem.Invalid:     http.StatusUnprocessableEntity,
	problem.Unavailable: http.StatusServiceUnavailable,
	problem.NotJSON:     http.StatusUnsupportedMediaType,
	problem.TooMany:     http.StatusTooManyRequests,
}

func say(c fiber.Ctx, status int, a answer) error {
	a.RequestID = log.RequestID(c.Context())
	return c.Status(status).JSON(a)
}

// onError tells the caller only what they can act on.
func (f *failures) onError(c fiber.Ctx, err error) error {
	p := problemOf(err)
	switch { // before the database: an error of the storage may have passed through a transaction
	case is(err, files.ErrBusy):
		p = errFilesBusy
	case is(err, files.ErrUnavailable):
		f.log(c, log.Err(err))
		p = errNoStorage
	}
	if p != nil && statuses[p.Kind] != 0 {
		a := answer{Code: p.Code, Message: p.Message, Wait: int64(math.Ceil(p.Wait.Seconds()))}
		for _, w := range p.Fields {
			a.Fields = append(a.Fields, wrongField{w.Name, w.Message})
		}
		return say(c, statuses[p.Kind], a)
	}
	if find[*db.Unavailable](err) != nil {
		f.log(c, log.Err(err))
		return say(c, http.StatusServiceUnavailable, answer{Code: "database_unavailable", Message: "ฐานข้อมูลไม่ตอบหรือไม่ว่าง ลองใหม่อีกครั้ง"})
	}
	switch code := statusOf(err); {
	case code == 0:
		return f.failed(c, log.Err(err))
	case code < http.StatusInternalServerError:
		return say(c, code, answer{Code: "bad_request", Message: "คำขอไม่ถูกต้อง"})
	default:
		return f.failed(c, log.Status(code), log.Err(err))
	}
}

func (f *failures) log(c fiber.Ctx, values ...log.Attr) {
	values = append([]log.Attr{f.routes.Route(c.Method(), c.Route().Path)}, values...)
	log.Error(c.Context(), "request failed", values...)
}

func (f *failures) failed(c fiber.Ctx, values ...log.Attr) error {
	f.log(c, values...)
	return say(c, http.StatusInternalServerError, answer{Code: "internal", Message: "ระบบขัดข้อง ลองใหม่อีกครั้ง"})
}

// statusOf is the status that Fiber gave an error, or 0.
func statusOf(err error) int {
	if e := find[*fiber.Error](err); e != nil {
		return e.Code
	}
	return 0
}

func problemOf(err error) *problem.Problem { return find[*problem.Problem](err) }

// is is errors.Is with the care of find.
func is(err, target error) (yes bool) {
	defer func() { _ = recover() }()
	return errors.Is(err, target)
}

// find looks for an error of type T, or gives nil. Nothing catches a panic here, and an error with a bug of
// its own must not stop the server.
func find[T error](err error) (found T) {
	defer func() {
		if recover() != nil {
			found = *new(T)
		}
	}()
	found, _ = errors.AsType[T](err)
	return found
}
