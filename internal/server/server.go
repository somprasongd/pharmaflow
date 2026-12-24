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
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

type problem struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// New builds the HTTP server. web holds the built web app; without index.html only the API works.
func New(version string, pool *pgxpool.Pool, web fs.FS) *fiber.App {
	fiberlog.SetOutput(log.Library())
	app := fiber.New(fiber.Config{AppName: "PharmaFlow", ErrorHandler: onError})
	app.Use(numbered, caught)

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
	for _, r := range app.GetRoutes() {
		log.Routes(r.Path)
	}
	return app
}

const requestID = "X-Request-Id"

// numbered gives every request the number that its lines in the log carry. A number that the caller
// sends is ignored: it could hold anything.
func numbered(c fiber.Ctx) error {
	c.SetContext(log.WithRequest(c.Context()))
	c.Set(requestID, log.RequestID(c.Context()))
	return c.Next()
}

// caught turns a panic into an error. The recover package of Fiber would lose where it happened, and
// with its stack trace on it prints the value, which can hold a customer.
func caught(c fiber.Ctx) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = log.Caught(r)
		}
	}()
	return c.Next()
}

// onError logs the cause and tells the caller only what they can act on.
func onError(c fiber.Ctx, err error) error {
	if e, ok := errors.AsType[*fiber.Error](err); ok && e.Code < http.StatusInternalServerError {
		return c.Status(e.Code).JSON(problem{"bad_request", "คำขอไม่ถูกต้อง"})
	}
	log.Error(c.Context(), "request failed", log.Route(c.Method(), c.Route().Path), log.Err(err))
	return c.Status(http.StatusInternalServerError).JSON(problem{"internal", "ระบบขัดข้อง ลองใหม่อีกครั้ง"})
}
