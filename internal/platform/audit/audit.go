// Package audit keeps who did what (SYS-06). PostgreSQL itself writes an entry for each row that a
// command adds, changes or removes, from the row as it was and as it is. The command only says what it
// is doing. An entry is saved together with the change, and the server cannot change, remove or read it.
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

	"github.com/somprasongd/pharmaflow/internal/platform/audit/internal/auditdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

var (
	ErrAction = errors.New("audit: an action is written in small letters, such as shop.renamed")
	ErrReason = errors.New("audit: the reason is blank or longer than 500 characters")
	ErrRow    = errors.New("audit: an event is about a table and the id of a row, or about none")
	ErrSaid   = errors.New("audit: this transaction already said what it does")
)

var actions = regexp.MustCompile(`^[a-z_]+(\.[a-z_]+)+$`)

// Do says what this transaction does, before its first change, for every row that it changes from then
// on. The one who opens the transaction calls it, and only once: a method that takes the Tx of another
// module does not, because its changes are part of what that person did. Reason is "" when there is none,
// so a command whose reason is required refuses that itself.
func Do(ctx context.Context, tx *db.Tx, action, reason string) error {
	if err := check(action, reason); err != nil {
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
	if err := check(action, reason); err != nil {
		return err
	}
	if about != (Row{}) && (about.Table == "" || about.ID <= 0) {
		return ErrRow
	}
	return auditdb.New(tx).AddEvent(ctx, auditdb.AddEventParams{Action: action, Reason: reason, Entity: about.Table, ID: about.ID})
}

func check(action, reason string) error {
	if !actions.MatchString(action) {
		return ErrAction
	}
	if reason != "" && strings.TrimSpace(reason) == "" || utf8.RuneCountInString(reason) > 500 {
		return ErrReason
	}
	return nil
}
