// Package audit keeps who did what (SYS-06). PostgreSQL itself writes an entry for each row that a
// command adds, changes or removes, from the row as it was and as it is. The command only says what it
// is doing. An entry is saved together with the change, and the server cannot change or remove it. OfShop is the only way
// to read some, and shows what its caller lists.
//
// A migration that creates a table puts the trigger platform.trace on it and names the columns whose
// values an entry may hold. Name none with a secret, the number of an ID card, or anything about the
// health, name or wages of a person: an entry stays for ever. Tests in this package check both, and that
// each column is either named or left out for a reason.
package audit

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/audit/internal/auditdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

var (
	ErrAction = errors.New("audit: an action is written in small letters, such as shop.renamed")
	ErrReason = errors.New("audit: the reason is blank or longer than 500 characters")
	ErrRow    = errors.New("audit: an event is about a table and the id of a row, or about none")
	ErrSaid   = errors.New("audit: this transaction already said what it does")
)

// KnownToLog lets the log tell why an entry was refused, by this package or by PostgreSQL. A migration that
// adds a raise to one of these functions adds it here, with the same text.
func KnownToLog() {
	log.Known(ErrAction, "audit: an action is written in small letters, such as shop.renamed")
	log.Known(ErrReason, "audit: the reason is blank or longer than 500 characters")
	log.Known(ErrRow, "audit: an event is about a table and the id of a row, or about none")
	log.Known(ErrSaid, "audit: this transaction already said what it does")
	log.KnownRaise("platform.add_entry", "an entry needs either a staff member or a system job")
	log.KnownRaise("platform.add_entry", "an action is written in small letters, such as shop.renamed")
	log.KnownRaise("platform.add_entry", "the reason is blank or longer than 500 characters")
	log.KnownRaise("platform.add_entry", "an entry needs a shop, legal entity or organization")
	log.KnownRaise("platform.add_entry", "an entry about a row needs its table and an id above 0")
	log.KnownRaise("platform.trace", "% on %: say what is done with audit.Do first")
	log.KnownRaise("platform.trace", "% is closed, not removed: its entries stay for ever")
	log.KnownRaise("platform.trace", "a row of % keeps its id and its shop")
	log.KnownRaise("platform.trace_event", "an event is about a table with its schema, written as it is, or about no row")
	log.KnownRaise("platform.add_file", "a file breaks a rule of its table")
}

// Reopened reports whether the account of pool may create temporary things in a database that was migrated.
// A copy and a restored backup have that right again, and it would open the functions that write entries
// (SYS-06/S11). db.Check then says db.ErrBehind, and db.Migrate takes the right away.
func Reopened(ctx context.Context, pool *pgxpool.Pool) (bool, error) {
	return auditdb.New(pool).MayCreateTemporary(ctx)
}

var actions = regexp.MustCompile(`^[a-z_]+(\.[a-z_]+)+$`)

// Do says what this transaction does, before its first change, for every row that it changes from then
// on. The one who opens the transaction calls it, and only once: a method that takes the Tx of another
// module does not, because its changes are part of what that person did. Reason is "" when there is none,
// so a command whose reason is required refuses that itself.
func Do(ctx context.Context, tx *db.Tx, action, reason string) error {
	if err := Check(action, reason); err != nil {
		return err
	}
	said, err := auditdb.New(tx).Say(ctx, auditdb.SayParams{Action: action, Reason: reason})
	if err == nil && said != 1 {
		err = ErrSaid
	}
	return err
}

// Row is one row of a table: Row{"org.shop", 1}.
type Row struct {
	Table string
	ID    int64
}

// Event writes down something that changes no row, such as a wrong PIN or an export. It has no values.
// About is Row{} when it is not about one row.
//
// It is lost when the transaction fails. A command that refuses, as for a wrong PIN, returns nil from the
// function in db.Write and gives its refusal after Write has saved the event. Its test looks for the event.
func Event(ctx context.Context, tx *db.Tx, action, reason string, about Row) error {
	if err := Check(action, reason); err != nil {
		return err
	}
	if about != (Row{}) && (about.Table == "" || about.ID <= 0) {
		return ErrRow
	}
	return auditdb.New(tx).AddEvent(ctx, auditdb.AddEventParams{Action: action, Reason: reason, Entity: about.Table, ID: about.ID})
}

// Check says whether Do and Event take this action and reason.
func Check(action, reason string) error {
	if !actions.MatchString(action) {
		return ErrAction
	}
	if reason != "" && strings.TrimSpace(reason) == "" || utf8.RuneCountInString(reason) > 500 {
		return ErrReason
	}
	return nil
}
