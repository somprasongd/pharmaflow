package server

import (
	"bytes"
	"errors"
	"io"
	"strconv"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var errUploadSlow = problem.New(problem.Unavailable, "upload_slow", "ได้รับไฟล์ไม่ครบในเวลาที่กำหนด ดูว่าเครือข่ายใช้ได้แล้วส่งใหม่")

// uploadAPI takes the files of the modules: the logo of a shop, the letters with answers and the pictures of products. It is
// not in those modules, because the generated code there holds a whole request in memory before anybody looks at it.
type uploadAPI struct {
	staff *org.Service
	goods *catalog.Service
	shelf *files.Shelf
	// limit is how long a file may take to arrive. It holds one of the places of files.MostStored or files.MostPicturesStored meanwhile.
	limit time.Duration
}

func (l uploadAPI) Register(r fiber.Router) {
	r.Post("/api/shop/logo/change", func(c fiber.Ctx) error { return l.receive(c, l.logo) })
	r.Post("/api/unconfirmed/answer/attach", func(c fiber.Ctx) error { return l.receive(c, l.letter) })
	r.Post("/api/products/:id/picture/change", func(c fiber.Ctx) error { return l.receive(c, l.picture) })
}

func (l uploadAPI) receive(c fiber.Ctx, take func(c fiber.Ctx, file io.Reader) error) error {
	if err := c.RequestCtx().SetReadDeadline(time.Now().Add(l.limit)); err != nil {
		return err
	}
	var file io.Reader = bytes.NewReader(nil)
	if body := c.Request().BodyStream(); body != nil {
		file = arriving{body}
	}
	err := take(c, file)
	if err != nil {
		readRest(c)
		return err
	}
	return c.SendStatus(fiber.StatusNoContent)
}

func (l uploadAPI) logo(c fiber.Ctx, picture io.Reader) error {
	seen, err := strconv.ParseInt(c.Query("replaces"), 10, 64)
	if err != nil {
		return errMalformed
	}
	return l.staff.ChangeLogo(c.Context(), org.CallerOf(c.Context()).Actor, l.shelf, seen, picture)
}

func (l uploadAPI) letter(c fiber.Ctx, file io.Reader) error {
	to := org.Attachment{Reason: c.Query("reason")}
	var err, second error
	to.Answer, err = strconv.ParseInt(c.Query("answer"), 10, 64)
	to.After, second = strconv.ParseInt(c.Query("after"), 10, 64)
	if err != nil || second != nil {
		return errMalformed
	}
	return l.staff.AttachToAnswer(c.Context(), org.CallerOf(c.Context()).Actor, l.shelf, to, file)
}

func (l uploadAPI) picture(c fiber.Ctx, picture io.Reader) error {
	id, err := strconv.ParseInt(c.Params("id"), 10, 64)
	seen, second := strconv.ParseInt(c.Query("replaces"), 10, 64)
	if err != nil || second != nil {
		return errMalformed
	}
	return l.goods.ChangePicture(c.Context(), org.CallerOf(c.Context()).Actor, l.shelf, id, seen, picture)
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
