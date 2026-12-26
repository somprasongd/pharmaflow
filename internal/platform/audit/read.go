package audit

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/platform/audit/internal/auditdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// List is what a reader may show: tables with their columns, and actions. A save with anything else is left out whole
// (docs/design/12-api-design.md section 9).
type List struct {
	Tables  map[string][]string
	Actions []string
}

// Question narrows down which saves to read. Everything may be empty.
type Question struct {
	Since, Until *time.Time // from Since on, and before Until
	Staff        *int64
	Tables       []string // saves that changed one of these. nil: any
	Page         string   // from the answer before. "": the first page
}

// Save is everything of the shop that one transaction wrote.
type Save struct {
	At       time.Time
	Staff    int64 // 0: a system job
	Device   int64 // 0: not known
	Entries  []Entry
	MoreRows int64 // entries that are not here, because there are too many
}

// Entry is about one row, or about none when Table is "".
type Entry struct {
	Action, Reason string // Reason "": none
	Change         string // insert, update, delete or event
	Row
	Before, After Values   // what was kept. Also columns that are not in the List: leave those out
	Other         []string // the other columns that an update changed
}

// Values are columns with their values as text. nil: there was none.
type Values map[string]*string

// UnmarshalJSON keeps a number as it was written.
func (v *Values) UnmarshalJSON(text []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(text, &raw); err != nil {
		return err
	}
	*v = Values{}
	for column, one := range raw {
		plain := string(one)
		if one[0] == '"' {
			if err := json.Unmarshal(one, &plain); err != nil {
				return err
			}
		}
		if (*v)[column] = &plain; string(one) == "null" {
			(*v)[column] = nil
		}
	}
	return nil
}

// ErrPage refuses a Question whose Page did not come from an answer.
var ErrPage = errors.New("audit: there is no such page")

const savesOnPage = 30

// Where a page ended: the time of its last save, which the page shows anyway, and how many saves of exactly that time
// were shown. It says nothing about what the page left out.
var pages = regexp.MustCompile(`^([0-9]{1,17})-([0-9]{1,6})$`)

// OfShop reads one page of what was saved in the shop of the transaction, the last first, and where the next page
// begins, "" when there is none. It does not know who may read it: the caller checks that in the same transaction.
func OfShop(ctx context.Context, r db.Reader, show List, q Question) (all []Save, next string, err error) {
	shown, err := json.Marshal(show.Tables)
	if err != nil {
		return nil, "", err
	}
	ask := auditdb.OfShopParams{Shown: shown, Actions: show.Actions, Since: stamp(q.Since), Until: stamp(q.Until), Tables: q.Tables, Saves: savesOnPage + 1}
	if q.Staff != nil {
		ask.Staff = pgtype.Int8{Int64: *q.Staff, Valid: true}
	}
	var end time.Time
	if q.Page != "" {
		at := pages.FindStringSubmatch(q.Page)
		if at == nil {
			return nil, "", ErrPage
		}
		micro, _ := strconv.ParseInt(at[1], 10, 64) // the pattern lets through only what fits
		skip, _ := strconv.ParseInt(at[2], 10, 32)
		end, ask.Skip = time.UnixMicro(micro), int32(skip)
		ask.BeforeOrAt = stamp(&end)
	}
	rows, err := auditdb.New(r).OfShop(ctx, ask)
	if err != nil {
		return nil, "", err
	}
	for _, row := range rows {
		if row.Nr > savesOnPage {
			last, same := all[savesOnPage-1].At, 0
			for _, one := range all {
				if one.At.Equal(last) {
					same++
				}
			}
			if last.Equal(end) {
				same += int(ask.Skip)
			}
			return all, fmt.Sprintf("%d-%d", last.UnixMicro(), same), nil
		}
		if int(row.Nr) > len(all) {
			all = append(all, Save{At: row.SavedAt.Time, Staff: row.StaffID, Device: row.DeviceID, MoreRows: row.OfRows})
		}
		e := Entry{Action: row.Action, Reason: row.Reason, Change: row.Change, Row: Row{row.Entity, row.EntityID}, Other: row.OtherColumns}
		if err := errors.Join(json.Unmarshal(row.Before, &e.Before), json.Unmarshal(row.After, &e.After)); err != nil {
			return nil, "", err
		}
		save := &all[len(all)-1]
		save.Entries = append(save.Entries, e)
		save.MoreRows--
	}
	return all, "", nil
}

func stamp(t *time.Time) pgtype.Timestamptz {
	if t == nil {
		return pgtype.Timestamptz{}
	}
	return pgtype.Timestamptz{Time: *t, Valid: true}
}
