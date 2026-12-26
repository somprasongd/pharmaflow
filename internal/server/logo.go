package server

import (
	"bytes"
	"errors"
	"io"
	"strconv"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var errUploadSlow = problem.New(problem.Unavailable, "upload_slow", "ได้รับไฟล์ไม่ครบในเวลาที่กำหนด ดูว่าเครือข่ายใช้ได้แล้วส่งใหม่")

// logoAPI takes the logo of a shop. It is not in the module org, because the generated code there holds a whole request in
// memory before anybody looks at it.
type logoAPI struct {
	staff *org.Service
	shelf *files.Shelf
	// limit is how long the picture may take to arrive. It holds one of the places of files.MostStored meanwhile.
	limit time.Duration
}

func (l logoAPI) Register(r fiber.Router) { r.Post("/api/shop/logo/change", l.change) }

func (l logoAPI) change(c fiber.Ctx) error {
	if err := c.RequestCtx().SetReadDeadline(time.Now().Add(l.limit)); err != nil {
		return err
	}
	err := l.take(c)
	if err != nil {
		readRest(c)
		return err
	}
	return c.SendStatus(fiber.StatusNoContent)
}

func (l logoAPI) take(c fiber.Ctx) error {
	seen, err := strconv.ParseInt(c.Query("replaces"), 10, 64)
	if err != nil {
		return errMalformed
	}
	var picture io.Reader = bytes.NewReader(nil)
	if body := c.Request().BodyStream(); body != nil {
		picture = arriving{body}
	}
	return l.staff.ChangeLogo(c.Context(), org.CallerOf(c.Context()).Actor, l.shelf, seen, picture)
}

// readRest throws away what is left of a refused file, no more than the size of a whole one and only until the read
// deadline. A browser that is still sending when the line closes shows that there is no connection, and not our answer.
func readRest(c fiber.Ctx) {
	if body := c.Request().BodyStream(); body != nil {
		_, _ = io.Copy(io.Discard, io.LimitReader(body, files.MaxSize))
	}
}

// arriving is a file on its way from the browser. That it stops is not our mistake, and sent again it may arrive.
type arriving struct{ from io.Reader }

func (a arriving) Read(p []byte) (int, error) {
	n, err := a.from.Read(p)
	if err != nil && !errors.Is(err, io.EOF) {
		err = errUploadSlow
	}
	return n, err
}
