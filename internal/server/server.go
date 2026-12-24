// Package server is the only place that knows every module: it wires their APIs, background
// jobs and sync receivers together and serves the web app.
package server

import (
	"errors"
	"io/fs"
	"log/slog"
	"net/http"

	"github.com/gofiber/fiber/v3"
	"github.com/gofiber/fiber/v3/middleware/recover"
	"github.com/gofiber/fiber/v3/middleware/static"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/ops"
)

type problem struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// New builds the HTTP server. web holds the built web app; without index.html only the API works.
func New(version string, pool *pgxpool.Pool, web fs.FS) *fiber.App {
	app := fiber.New(fiber.Config{AppName: "PharmaFlow", ErrorHandler: onError})
	app.Use(recover.New())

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
	return app
}

// onError logs the cause and tells the caller only what they can act on.
func onError(c fiber.Ctx, err error) error {
	if e, ok := errors.AsType[*fiber.Error](err); ok && e.Code < http.StatusInternalServerError {
		return c.Status(e.Code).JSON(problem{"bad_request", "คำขอไม่ถูกต้อง"})
	}
	slog.ErrorContext(c, "request failed", "method", c.Method(), "route", c.Route().Path, "error", err)
	return c.Status(http.StatusInternalServerError).JSON(problem{"internal", "ระบบขัดข้อง ลองใหม่อีกครั้ง"})
}
