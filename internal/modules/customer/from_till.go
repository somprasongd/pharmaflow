package customer

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerapi"
	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// The customers that somebody added on a till, which keeps them until the server has them (test/scenarios/CUS-02.md, from S40 on).

const (
	customerFromTill        = "customer.added_on_till"
	customerFromTillNoRight = "customer.added_on_till_without_right" // also when nobody knows who it was

	longestFromTill = 4000 // bytes
)

// fromTill is CustomersFromTill.customers in openapi.yaml, which says what each field is.
type fromTill struct {
	Key   uuid.UUID `json:"key"`
	Name  string    `json:"name"`
	Phone *string   `json:"phone"`
	Staff *int64    `json:"staffId"`
	At    string    `json:"at"`
}

// addFromTill says for each what became of it. Each has its own transaction, so one that fails takes nothing from the others. Of who only the shop and the
// device count: nobody has to stand there.
func (s *Service) addFromTill(ctx context.Context, who db.Actor, texts []string) ([]customerapi.CustomerFromTillResult, error) {
	who = db.Actor{Shop: who.Shop, Device: who.Device, Job: "customers-from-till"}
	all := make([]customerapi.CustomerFromTillResult, len(texts))
	for i, said := range texts {
		err := s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) (err error) {
			all[i], err = addOneFromTill(ctx, tx, said)
			return err
		})
		if _, isBusy := errors.AsType[*db.Unavailable](err); err != nil && (isBusy || ctx.Err() != nil) {
			return nil, err
		} else if err != nil {
			log.Error(ctx, "a customer of a till could not be kept", log.Err(err))
			all[i] = customerapi.CustomerFailed
		}
	}
	return all, nil
}

func addOneFromTill(ctx context.Context, tx *db.Tx, said string) (customerapi.CustomerFromTillResult, error) {
	var in fromTill
	if len(said) > longestFromTill || json.Unmarshal([]byte(said), &in) != nil || in.Key == uuid.Nil {
		return customerapi.CustomerRefused, nil
	}
	name, phone, err := clean(in.Name, in.Phone)
	if err != nil { // only that something is wrong with them
		return customerapi.CustomerRefused, nil
	}
	action, add := customerFromTillNoRight, customerdb.AddCustomerParams{Key: pgtype.UUID{Bytes: in.Key, Valid: true}, Name: name, Phone: phone, Device: tx.Actor().Device}
	if at, err := time.Parse(time.RFC3339, in.At); err == nil {
		add.SaidAt = pgtype.Timestamptz{Time: at, Valid: true}
	}
	if in.Staff != nil {
		here, err := org.NamesHere(ctx, tx, []int64{*in.Staff})
		if err != nil {
			return "", err
		}
		if _, known := here[*in.Staff]; known {
			add.SaidBy = in.Staff
		}
		now, err := org.PeopleAt(ctx, tx, time.Now(), []int64{*in.Staff})
		if err != nil {
			return "", err
		} else if now[*in.Staff].May(org.ViewCustomers) {
			action = customerFromTill
		}
	}
	if err := audit.Do(ctx, tx, action, ""); err != nil {
		return "", err
	}
	q := customerdb.New(tx)
	if _, err := q.AddCustomer(ctx, add); !db.NoRow(err) {
		return customerapi.CustomerKept, err
	}
	there, err := q.ReadCustomer(ctx, add.Key)
	if err != nil {
		return "", err
	} else if isLike(there, name, phone) {
		return customerapi.CustomerKept, nil
	}
	// Somebody may have changed the file since it came the first time, and that stays.
	first, err := q.ReadFirst(ctx, there.ID)
	if err == nil && isLike(customerdb.ReadCustomerRow{Name: first.Name, Phone: first.Phone}, name, phone) {
		return customerapi.CustomerKept, nil
	} else if err != nil && !db.NoRow(err) {
		return "", err
	}
	return customerapi.CustomerOther, nil
}
