package sale

import (
	"io"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const arriving = time.Minute // how long a bill may take

var errSlow = problem.New(problem.Unavailable, "upload_slow", "ได้รับบิลไม่ครบในเวลาที่กำหนด ส่งใหม่ภายหลัง")

// Register adds this module's API to the server.
func (s *Service) Register(r fiber.Router) {
	saleapi.RegisterHandlers(r, saleapi.NewStrictHandler(handlers{s}, nil))
	r.Post("/api/bills", s.receive) // not generated: what is no JSON has to come in too
}

func (s *Service) receive(c fiber.Ctx) error {
	if err := c.RequestCtx().SetReadDeadline(time.Now().Add(arriving)); err != nil {
		return err
	}
	body := []byte{}
	if from := c.Request().BodyStream(); from != nil {
		var err error
		body, err = io.ReadAll(io.LimitReader(from, mostBody+1))
		if err != nil || len(body) < min(c.Request().Header.ContentLength(), mostBody+1) { // the library does not always say that the line was cut
			return errSlow
		}
		if len(body) > mostBody { // a browser that is still sending would not see the answer
			_, _ = io.Copy(io.Discard, io.LimitReader(from, 16*mostBody))
		}
	}
	out, err := s.Send(c.Context(), org.CallerOf(c.Context()).Actor, c.Query("event"), c.Query("series"), c.Query("seq"), SoldWith{c.Query("epoch"), c.Query("setAt")}, c.Query("clock"), body)
	if err != nil {
		return err
	}
	return c.JSON(out)
}
