package customer

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// What the answers look like once a customer can agree. internal/server has what they are until then.
func TestOpenHealthWithConsent(t *testing.T) {
	s, owner := ill(t)
	withConsent := func(ctx context.Context, tx *db.Tx, key pgtype.UUID, about ...org.Right) (Health, error) {
		return healthOf(ctx, tx, key, agreed, about)
	}
	asks := func(who db.Actor, n int, about string) string {
		t.Helper()
		app := fiber.New()
		app.Use(func(c fiber.Ctx) error {
			c.SetContext(org.WithCaller(c.Context(), org.Caller{Session: org.Session{Actor: who}}))
			return c.Next()
		})
		customerapi.RegisterHandlers(app, customerapi.NewStrictHandler(handlers{s, withConsent}, nil))
		res, err := app.Test(httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/customers/"+key(n).String()+"/health"+about, nil), fiber.TestConfig{Timeout: time.Minute})
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = res.Body.Close() }()
		body, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(string(body))
	}
	says(t, owner, 1, "allergy", true, "03-01", "ยาสมมติ ก")
	says(t, owner, 1, "medicine", true, "03-01", "ยาสมมติ ข")
	says(t, owner, 1, "made_up", false, "03-01")
	change(t, owner, `insert into customer.customer_allergy (legal_entity_id, customer_id, ingredient_id, drug_group, created_by, created_shop_id) select 1, 1, id, 'allergy_made_up', 4, 1 from drugref.ingredient where code = 'ING-99999'`)
	said := `{"at":"` + time.Date(2026, 3, 1, 5, 0, 0, 0, time.UTC).Local().Format(time.RFC3339) + `","isConfirmed":false,"shopId":1,"staffName":"สมมติ เภสัชกร 1"}`
	allergies := `"allergies":{"answer":{"is":"yes","isConflict":false,"said":` + said + `},"drugs":[{"group":"allergy_made_up","ingredient":{"code":"ING-99999","name":"made up"},"said":null,"text":null},{"group":null,"ingredient":null,"said":` + said + `,"text":"ยาสมมติ ก"}],"use":"usable"}`
	health := `"health":{"conditions":[{"answer":{"is":"none","isConflict":false,"said":` + said + `},"topic":"made_up"}],"medicine":{"is":"yes","isConflict":false,"said":` + said + `},"medicines":[{"group":null,"ingredient":null,"said":` + said + `,"text":"ยาสมมติ ข"}],"use":"usable"}`
	const noRight = `"health":{"conditions":null,"medicine":null,"medicines":null,"use":"no_right"}`
	equal(t, "CUS-01/S38 both", asks(pharmacist, 1, "?about=both"), "{"+allergies+","+health+"}")
	equal(t, "CUS-01/S38 only allergies", asks(pharmacist, 1, "?about=allergies"), "{"+allergies+"}")
	equal(t, "CUS-01/S38 only the rest", asks(pharmacist, 1, "?about=health"), "{"+health+"}")
	equal(t, "CUS-01/S38 nobody was asked", asks(pharmacist, 2, "?about=both"), `{"allergies":{"answer":{"is":"not_asked","isConflict":false,"said":null},"drugs":[],"use":"usable"},"health":{"conditions":[],"medicine":{"is":"not_asked","isConflict":false,"said":null},"medicines":[],"use":"usable"}}`)
	equal(t, "CUS-01/S39 an assistant", asks(branch, 1, "?about=both"), "{"+allergies+","+noRight+"}")
	for _, n := range []int{1, 2, 9} {
		equal(t, "CUS-01/S39 with something, with nothing, and no such file", asks(branch, n, "?about=health"), "{"+noRight+"}")
	}
	const looked = "select string_agg(customer_id || about || opened_by, ' ' order by id) from customer.health_access_log"
	const before = "1allergies4 1health4 1allergies4 1health4 2allergies4 2health4 1allergies2"
	equal(t, "CUS-01/S36 CUS-01/S38 who looked at what", rows(t, owner, looked), before)

	for what, one := range map[string]struct {
		who   db.Actor
		about customerapi.HealthAbout
		want  string
	}{
		"CUS-01/S38 nothing like that":                  {pharmacist, "x", "invalid"},
		"CUS-01/S42 who lost the right while it waited": {noCustomers, customerapi.AboutBoth, "forbidden"},
	} {
		_, err := s.openHealth(t.Context(), one.who, keyOf(1), one.about, withConsent)
		equal(t, what, word(err), one.want)
	}
	change(t, owner, "revoke select on drugref.ingredient from pharmaflow_app")
	out, err := s.openHealth(t.Context(), pharmacist, keyOf(1), customerapi.AboutBoth, withConsent)
	if err == nil || strings.Contains(err.Error(), "สมมติ") || strings.Contains(err.Error(), "made") || out != (customerapi.CustomerHealth{}) {
		t.Errorf("CUS-01/S42 it broke half way: %+v %v", out, err)
	}
	equal(t, "CUS-01/S36 nobody saw it", rows(t, owner, looked), before)
}
