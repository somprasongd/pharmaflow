// Package audit writes down who did what (SYS-06). An entry is saved together with the change, or
// neither is, and nobody can change or remove it with the account of the server.
//
// A migration that lets the server write to a table also says that each change needs an entry, and
// which columns may show their values. Name no column that holds a secret, an ID card number, health
// data or wages: an entry stays for ever.
//
//	create constraint trigger traced after insert or update or delete on org.shop
//	  deferrable initially deferred for each row execute function platform.needs_trace('name', 'phone');
//
// PostgreSQL then refuses to save a changed row without an entry for that row. A test in this
// package fails when a migration forgets the trigger.
package audit

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"

	"github.com/somprasongd/pharmaflow/internal/platform/audit/internal/auditdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Scope says to whom the changed thing belongs, and so who may see the entry one day.
type Scope int

const (
	Shop         Scope = iota // prices, stock, bills: the shop of the transaction
	LegalEntity               // customers, labels: every shop of the same legal entity
	Organization              // products, staff: every shop of the group
)

// Entry is one thing that somebody did, for one row.
type Entry struct {
	Scope   Scope
	Action  string // what was done, in small letters: "shop.renamed"
	Entity  string // the table with its schema: "org.shop"
	ID      int64  // the id of the row, 0 when the action is not about one row
	Changes []Change
	Reason  string // the command refuses an empty one where the rules of the shop ask for a reason
}

// Change is one column. Before is nil for a new row and After is nil for a removed one.
type Change struct {
	Column        string
	Before, After any
}

// Write saves the entry in the transaction of the command. Who, where and when come from the
// transaction. Columns that did not change are left out.
func Write(ctx context.Context, tx *db.Tx, e Entry) error {
	before, after := map[string]json.RawMessage{}, map[string]json.RawMessage{}
	for _, c := range e.Changes {
		old, err := json.Marshal(c.Before)
		if err != nil {
			return fmt.Errorf("audit: %s.%s: %w", e.Entity, c.Column, err)
		}
		now, err := json.Marshal(c.After)
		if err != nil {
			return fmt.Errorf("audit: %s.%s: %w", e.Entity, c.Column, err)
		}
		if !bytes.Equal(old, now) {
			before[c.Column], after[c.Column] = old, now
		}
	}
	who := tx.Actor()
	add := auditdb.AddParams{
		OfEntity: e.Scope != Organization, OfShop: e.Scope == Shop,
		Staff: who.Staff, Job: who.Job, Device: who.Device,
		Action: e.Action, Entity: e.Entity, ID: e.ID, Reason: e.Reason,
	}
	if len(before) > 0 {
		var err error
		if add.Before, err = json.Marshal(before); err != nil {
			return fmt.Errorf("audit: %w", err)
		}
		if add.After, err = json.Marshal(after); err != nil {
			return fmt.Errorf("audit: %w", err)
		}
	}
	return auditdb.New(tx).Add(ctx, add)
}
