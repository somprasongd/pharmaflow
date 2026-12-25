// Package server is the only place that knows every module: it wires their APIs, background
// jobs and sync receivers together and serves the web app.
package server

import (
	"errors"
	"io/fs"
	"net/http"

	"github.com/gofiber/fiber/v3"
	fiberlog "github.com/gofiber/fiber/v3/log"
	"github.com/gofiber/fiber/v3/middleware/static"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/ops"
	"github.com/somprasongd/pharmaflow/internal/platform/jobs"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

type problem struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// New builds the HTTP server. web holds the built web app; without index.html only the API works.
func New(version string, pool *pgxpool.Pool, web fs.FS) *fiber.App {
	fiberlog.SetOutput(log.Library())
	var f failures
	app := fiber.New(fiber.Config{AppName: "PharmaFlow", ErrorHandler: f.onError})
	app.Use(numbered, f.caught)

	ops.New(version, pool).Register(app)

	app.All("/api/*", func(c fiber.Ctx) error {
		return c.Status(http.StatusNotFound).JSON(problem{"not_found", "ไม่พบรายการที่เรียก"})
	})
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
//
// No module has one yet.
func Jobs(*pgxpool.Pool) []jobs.Work { return nil }

const requestID = "X-Request-Id"

// numbered gives every request the number that its lines in the log carry. A number that the caller
// sends is ignored: it could hold anything.
func numbered(c fiber.Ctx) error {
	c.SetContext(log.WithRequest(c.Context()))
	c.Set(requestID, log.RequestID(c.Context()))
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

// onError tells the caller only what they can act on.
func (f *failures) onError(c fiber.Ctx, err error) error {
	switch code := statusOf(err); {
	case code == 0:
		return f.failed(c, log.Err(err))
	case code < http.StatusInternalServerError:
		return c.Status(code).JSON(problem{"bad_request", "คำขอไม่ถูกต้อง"})
	default:
		return f.failed(c, log.Status(code), log.Err(err))
	}
}

func (f *failures) failed(c fiber.Ctx, values ...log.Attr) error {
	values = append([]log.Attr{f.routes.Route(c.Method(), c.Route().Path)}, values...)
	log.Error(c.Context(), "request failed", values...)
	return c.Status(http.StatusInternalServerError).JSON(problem{"internal", "ระบบขัดข้อง ลองใหม่อีกครั้ง"})
}

// statusOf is the status that Fiber gave an error, or 0. Nothing catches a panic here, and an error with
// a bug of its own must not stop the server.
func statusOf(err error) (code int) {
	defer func() {
		if recover() != nil {
			code = 0
		}
	}()
	if e, ok := errors.AsType[*fiber.Error](err); ok {
		code = e.Code
	}
	return code
}
