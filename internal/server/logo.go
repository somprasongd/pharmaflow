package server

import (
	"bytes"
	"errors"
	"io"
	"strconv"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var errUploadSlow = problem.New(problem.Unavailable, "upload_slow", "ได้รับไฟล์ไม่ครบในเวลาที่กำหนด ดูว่าเครือข่ายใช้ได้แล้วส่งใหม่")

// uploadAPI takes the files of the modules: the logo of a shop, the letters with answers and the pictures of products and prescriptions. It is
// not in those modules, because the generated code there holds a whole request in memory before anybody looks at it.
type uploadAPI struct {
	staff *org.Service
	goods *catalog.Service
	sales *sale.Service
	shelf *files.Shelf
	// limit is how long a file may take to arrive. It holds one of the places of files.MostStored or files.MostPicturesStored meanwhile.
	limit time.Duration
}

func (l uploadAPI) Register(r fiber.Router) {
	r.Post("/api/shop/logo/change", func(c fiber.Ctx) error { return l.receive(c, l.logo) })
	r.Post("/api/unconfirmed/answer/attach", func(c fiber.Ctx) error { return l.receive(c, l.letter) })
	r.Post("/api/products/:id/picture/change", func(c fiber.Ctx) error { return l.receive(c, l.picture) })
	r.Post("/api/products/:id/picture/send", func(c fiber.Ctx) error { return l.receive(c, l.sentPicture) })
	r.Post("/api/prescription-pictures", func(c fiber.Ctx) error { return l.receive(c, l.ofPrescription) })
}

// receive answers with what take says, or with no content when that is nil.
func (l uploadAPI) receive(c fiber.Ctx, take func(c fiber.Ctx, file io.Reader) (answer any, err error)) error {
	if err := c.RequestCtx().SetReadDeadline(time.Now().Add(l.limit)); err != nil {
		return err
	}
	var file io.Reader = bytes.NewReader(nil)
	if body := c.Request().BodyStream(); body != nil {
		file = arriving{body}
	}
	answer, err := take(c, file)
	readRest(c) // also of a picture that was sent before: nobody looked at it again
	if err != nil {
		return err
	}
	if answer != nil {
		return c.JSON(answer)
	}
	return c.SendStatus(fiber.StatusNoContent)
}

func (l uploadAPI) logo(c fiber.Ctx, picture io.Reader) (any, error) {
	seen, err := strconv.ParseInt(c.Query("replaces"), 10, 64)
	if err != nil {
		return nil, errMalformed
	}
	return nil, l.staff.ChangeLogo(c.Context(), org.CallerOf(c.Context()).Actor, l.shelf, seen, picture)
}

func (l uploadAPI) letter(c fiber.Ctx, file io.Reader) (any, error) {
	to := org.Attachment{Reason: c.Query("reason")}
	var err, second error
	to.Answer, err = strconv.ParseInt(c.Query("answer"), 10, 64)
	to.After, second = strconv.ParseInt(c.Query("after"), 10, 64)
	if err != nil || second != nil {
		return nil, errMalformed
	}
	return nil, l.staff.AttachToAnswer(c.Context(), org.CallerOf(c.Context()).Actor, l.shelf, to, file)
}

func (l uploadAPI) picture(c fiber.Ctx, picture io.Reader) (any, error) {
	id, err := strconv.ParseInt(c.Params("id"), 10, 64)
	seen, second := strconv.ParseInt(c.Query("replaces"), 10, 64)
	version, third := strconv.ParseInt(c.Query("version"), 10, 32)
	if err != nil || second != nil || third != nil {
		return nil, errMalformed
	}
	return l.goods.ChangePicture(c.Context(), org.CallerOf(c.Context()).Actor, l.shelf, id, seen, int32(version), picture)
}

func (l uploadAPI) sentPicture(c fiber.Ctx, picture io.Reader) (any, error) {
	id, err := strconv.ParseInt(c.Params("id"), 10, 64)
	var event pgtype.UUID
	version, second := strconv.ParseInt(c.Query("version"), 10, 32)
	if err != nil || second != nil || event.Scan(c.Query("event")) != nil {
		return nil, errMalformed
	}
	return l.goods.SendPicture(c.Context(), org.CallerOf(c.Context()), l.shelf, id, event, int32(version), picture)
}

func (l uploadAPI) ofPrescription(c fiber.Ctx, picture io.Reader) (any, error) {
	var bill pgtype.UUID
	size := c.Request().Header.ContentLength()
	if bill.Scan(c.Query("event")) != nil || size < 0 { // its name holds its size, so that comes first
		return nil, errMalformed
	}
	return nil, l.sales.TakePicture(c.Context(), org.CallerOf(c.Context()).Actor, l.shelf, bill, c.Query("picture"), int64(size), picture)
}

// readRest throws away what is left of a file that was refused or not needed, no more than the size of a whole one and only until the read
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
