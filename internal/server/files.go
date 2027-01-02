package server

import (
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// mayOpen has the rights that open a kind of file, any one of them. Nobody opens a kind that is not here: who may see it
// is decided with what it belongs to. That job also asks whether this person may see the row that refers to the file.
var mayOpen = map[files.Kind][]org.Right{
	// None: everybody who unlocked a device of the shop. It is on what the shop prints for its customers.
	files.Logo: {},
	// Health data that is not a purchase: docs/design/03-screens-permissions.md section 3. The owner has the second one, and
	// every opening leaves an entry. It belongs to a bill, and get asks the module of the bills whether they may open that.
	files.Prescription: {org.ViewHealth, org.OpenHealth},
	// Who sees the topics with their answers. Each file belongs to one, and the shelf gives only those of the shop.
	files.Answer: {org.ManageShop},
	// None: who may see the products of the shop, and that is everybody who unlocked a device of the group. One that waits
	// until somebody takes it is not for everybody, so get asks the module of the products too.
	files.ProductPicture: {},
}

var (
	errFilesBusy = problem.New(problem.Unavailable, "files_busy", "มีคนเปิดหรือส่งไฟล์พร้อมกันหลายไฟล์ รอสักครู่แล้วลองใหม่")
	errNoStorage = problem.New(problem.Unavailable, "files_unavailable", "ที่เก็บรูปและไฟล์ใช้ไม่ได้ตอนนี้ ลองใหม่อีกครั้ง ถ้ายังไม่ได้ให้แจ้งผู้ดูแลเครื่องเซิร์ฟเวอร์")
)

// sending is how long a file may take to reach the browser, so that a slow one does not keep a place for ever.
const sending = time.Minute

// fileAPI serves the files of every module, in one place. The contract asks only that somebody unlocked the device, so
// that who has no right for a kind gets the same answer as for a file that is not there.
type fileAPI struct {
	shelf   *files.Shelf
	goods   *catalog.Service
	sales   *sale.Service
	sending time.Duration
}

func (f fileAPI) Register(r fiber.Router) { r.Get("/api/files/:kind/:id", f.get) }

func (f fileAPI) get(c fiber.Ctx) error {
	who, kind := org.CallerOf(c.Context()), files.Kind(c.Params("kind"))
	id, err := strconv.ParseInt(c.Params("id"), 10, 64)
	rights, known := mayOpen[kind]
	if err != nil || !known || len(rights) > 0 && !slices.ContainsFunc(rights, who.May) {
		return errNotFound
	}
	if kind == files.ProductPicture {
		if may, err := f.goods.MayOpenPicture(c.Context(), who, id); err != nil {
			return err
		} else if !may {
			return errNotFound
		}
	}
	if kind == files.Prescription {
		if may, err := f.sales.SeePicture(c.Context(), who.Actor, id); err != nil {
			return err
		} else if !may {
			return errNotFound
		}
	}
	file, err := f.shelf.Open(c.Context(), who.Actor, kind, id)
	if errors.Is(err, files.ErrNone) {
		return errNotFound
	}
	if err != nil {
		return err // onError knows the other two that a caller can act on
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
	// A till compares it with that of its sale set: after a restore the same number may be the picture of another product.
	c.Set("PharmaFlow-Epoch", file.Epoch)
	return c.SendStream(file, file.Len()) // closes it after the last byte, or when the browser is gone. notKept says no-store
}
