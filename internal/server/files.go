package server

import (
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// mayOpen has the rights that open a kind of file, any one of them. Nobody opens a kind that is not here: who may see it
// is decided with what it belongs to. That job also asks whether this person may see the row that refers to the file.
var mayOpen = map[files.Kind][]org.Right{
	// The documents do not say it, so only who looks after the shop. Printing receipts will need more.
	files.Logo: {org.ManageShop},
	// Health data that is not a purchase: docs/design/03-screens-permissions.md section 3. The owner has the second one, and
	// every opening leaves an entry. A prescription belongs to a bill, which is not there yet: it will ask for that too.
	files.Prescription: {org.ViewHealth, org.OpenHealth},
}

var (
	errFilesBusy = problem.New(problem.Unavailable, "files_busy", "มีคนเปิดไฟล์พร้อมกันหลายไฟล์ รอสักครู่แล้วลองใหม่")
	errNoStorage = problem.New(problem.Unavailable, "files_unavailable", "ที่เก็บรูปและไฟล์ใช้ไม่ได้ตอนนี้ ลองใหม่อีกครั้ง ถ้ายังไม่ได้ให้แจ้งผู้ดูแลเครื่องเซิร์ฟเวอร์")
)

// sending is how long a file may take to reach the browser, so that a slow one does not keep a place for ever.
const sending = time.Minute

// fileAPI serves the files of every module, in one place. The contract asks only that somebody unlocked the device, so
// that who has no right for a kind gets the same answer as for a file that is not there.
type fileAPI struct {
	shelf   *files.Shelf
	sending time.Duration
}

func (f fileAPI) Register(r fiber.Router) { r.Get("/api/files/:kind/:id", f.get) }

func (f fileAPI) get(c fiber.Ctx) error {
	who, kind := org.CallerOf(c.Context()), files.Kind(c.Params("kind"))
	id, err := strconv.ParseInt(c.Params("id"), 10, 64)
	if err != nil || !slices.ContainsFunc(mayOpen[kind], who.May) {
		return errNotFound
	}
	file, err := f.shelf.Open(c.Context(), who.Actor, kind, id)
	switch {
	case errors.Is(err, files.ErrNone):
		return errNotFound
	case errors.Is(err, files.ErrBusy):
		return errFilesBusy
	case errors.Is(err, files.ErrUnavailable):
		log.Error(c.Context(), "a file could not be opened", log.Err(err))
		return errNoStorage
	case err != nil:
		return err
	}
	if err := c.RequestCtx().SetWriteDeadline(time.Now().Add(f.sending)); err != nil {
		_ = file.Close()
		return err
	}
	_, ending, _ := strings.Cut(file.MIME, "/")
	c.Set(fiber.HeaderContentType, file.MIME)
	c.Set(fiber.HeaderXContentTypeOptions, "nosniff")
	c.Set(fiber.HeaderContentDisposition, fmt.Sprintf(`inline; filename="file-%d.%s"`, id, ending))
	// Opened as a page of its own, it runs no script, loads nothing and has no part in our address.
	c.Set(fiber.HeaderContentSecurityPolicy, "default-src 'none'; sandbox; frame-ancestors 'none'")
	c.Set("Cross-Origin-Resource-Policy", "same-origin")
	return c.SendStream(file, file.Len()) // closes it after the last byte, or when the browser is gone. notKept says no-store
}
