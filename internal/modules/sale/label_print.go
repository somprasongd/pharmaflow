package sale

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// The labels that were really printed, kept with their bill (docs/design/06-offline-printing.md section 3, test/scenarios/LBL-04.md).

const (
	longestPrint = 100_000 // bytes. It holds mostLabels of what fits on paper
	mostLabels   = 30      // of one print
	mostCopies   = 99

	labelsPrinted = "labels" // for lookAtStaff. No event of a shift has this kind
)

// BillOther is why the line of a label may be another one: something else came under the number of the bill too, and people have to look at it.
const BillOther = "bill_other"

// labelPrint is LabelPrints.prints in openapi.yaml, which says what each field is.
type labelPrint struct {
	PrintID     string         `json:"printId"`
	BillEventID string         `json:"billEventId"`
	At          string         `json:"at"`
	IsBefore    bool           `json:"isBeforeSale"`
	Staff       *int64         `json:"staffId"`
	Epoch       *string        `json:"epoch"`
	SetAt       *string        `json:"setAt"`
	ShopName    *string        `json:"shopName"`
	ShopAddress *string        `json:"shopAddress"`
	ShopPhone   *string        `json:"shopPhone"`
	Day         *string        `json:"day"`
	Pharmacist  *string        `json:"pharmacist"`
	Person      *labelPerson   `json:"person"`
	Labels      []printedLabel `json:"labels"`
}

type labelPerson struct {
	Name   *string `json:"name"`
	Years  *int32  `json:"years"`
	Months *int32  `json:"months"`
}

type printedLabel struct {
	Line      *int32   `json:"line"`
	Copies    int32    `json:"copies"`
	IsReprint bool     `json:"isReprint"`
	Drug      string   `json:"drug"`
	Generic   *string  `json:"generic"`
	Strength  *string  `json:"strength"`
	Quantity  *string  `json:"quantity"`
	UsedFor   *string  `json:"usedFor"`
	Dose      *string  `json:"dose"`
	Frequency *string  `json:"frequency"`
	Meal      *string  `json:"meal"`
	Warning   *string  `json:"warning"`
	Edited    []string `json:"edited"`
	Code      *string  `json:"code"`
	Release   *int32   `json:"release"`
	IsChecked *bool    `json:"isChecked"`
}

// onPaper is a text for its column. Null: there was nothing, so it was left to write by hand.
func onPaper(s *string) *string {
	if s = text(s); s == nil || strings.TrimSpace(*s) == "" {
		return nil
	}
	return s
}

// isWhole reports whether the numbers and names of p can be.
func (p *labelPrint) isWhole() bool {
	if p.Person != nil {
		p.Person.Name = onPaper(p.Person.Name)
		if y, m := p.Person.Years, p.Person.Months; y != nil && (*y < 0 || *y > 150) || m != nil && (*m < 0 || *m > 11) {
			return false
		} else if y == nil && m == nil && p.Person.Name == nil {
			p.Person = nil
		}
	}
	for _, l := range p.Labels {
		isOfNone := l.Code == nil
		if l.Line == nil && !p.IsBefore || l.Line != nil && *l.Line < 1 || l.Edited == nil || l.Copies < 1 || l.Copies > mostCopies || onPaper(&l.Drug) == nil || !isOfNone && onPaper(l.Code) == nil || isOfNone != (l.Release == nil) || isOfNone != (l.IsChecked == nil) ||
			slices.ContainsFunc(l.Edited, func(field string) bool {
				return !slices.Contains([]string{"used_for", "dose", "frequency", "meal", "warning"}, field)
			}) {
			return false
		}
	}
	return len(p.Labels) > 0 && len(p.Labels) <= mostLabels
}

// asLabelPrint reads what a device sent. Not read: it is no print, leaves a field out (one with nothing in it is null, so nobody takes what a device forgot for a blank), or says what this program does not know. now is when it came.
func asLabelPrint(said string, now time.Time) (p labelPrint, row saledb.AddLabelPrintParams, isRead bool) {
	if len(said) > longestPrint || json.Unmarshal([]byte(said), &p) != nil {
		return p, row, false
	}
	again, err := json.Marshal(p)
	all, isShort := tree([]byte(said)), true
	read := tree(again)
	compare(all, read, &isShort)
	if err != nil || !reflect.DeepEqual(all, read) || !isShort || !p.isWhole() || row.Print.Scan(p.PrintID) != nil || row.Bill.Scan(p.BillEventID) != nil {
		return p, row, false
	}
	delete(all.(map[string]any), "person") // an object, as p is
	plain, _ := json.Marshal(all)          // of what was read from JSON, which cannot fail
	hash := sha256.Sum256(plain)
	row.ContentHash, row.HasPerson, row.IsBeforeSale, row.Staff, row.Checks = hash[:], p.Person != nil, p.IsBefore, p.Staff, []string{}
	row.ShopName, row.ShopAddress, row.ShopPhone, row.PrintedDay, row.Pharmacist = onPaper(p.ShopName), onPaper(p.ShopAddress), onPaper(p.ShopPhone), onPaper(p.Day), onPaper(p.Pharmacist)
	at, isMoment := moment(time.RFC3339, p.At)
	row.PrintedAt = pgtype.Timestamptz{Time: at, Valid: isMoment}
	if !isMoment || at.After(now.Add(fastClock)) {
		row.Checks = append(row.Checks, TimeWrong)
	}
	return p, row, true
}

func (h handlers) SendLabelPrints(ctx context.Context, r saleapi.SendLabelPrintsRequestObject) (saleapi.SendLabelPrintsResponseObject, error) {
	all, err := h.s.takeLabelPrints(ctx, org.CallerOf(ctx).Actor, *cmp.Or(r.Body.Clock, new("")), r.Body.Prints)
	return saleapi.SendLabelPrints200JSONResponse{Results: all}, err
}

// takeLabelPrints keeps what the device of who printed, and says for each what became of it. Each has its own transaction, so one that fails
// takes nothing from the others. Of who only the shop and the device count: nobody has to stand there. A clock that is wrong refuses nothing.
func (s *Service) takeLabelPrints(ctx context.Context, who db.Actor, clock string, texts []string) ([]saleapi.LabelPrintResult, error) {
	who = db.Actor{Shop: who.Shop, Device: who.Device, Job: "label-prints"}
	whyClock := ""
	if at, isMoment := moment(time.RFC3339, clock); clock != "" && (!isMoment || time.Since(at).Abs() > fastClock) {
		whyClock = ClockOther
	}
	all := make([]saleapi.LabelPrintResult, len(texts))
	for i, said := range texts {
		err := s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) (err error) {
			all[i], err = takeLabelPrint(ctx, tx, said, whyClock, time.Now())
			return err
		})
		if _, isBusy := errors.AsType[*db.Unavailable](err); err != nil && (isBusy || ctx.Err() != nil) {
			return nil, err
		} else if err != nil {
			log.Error(ctx, "a print of labels could not be kept", log.Err(err))
			all[i] = saleapi.LabelsFailed
		}
	}
	return all, nil
}

func takeLabelPrint(ctx context.Context, tx *db.Tx, said, whyClock string, now time.Time) (saleapi.LabelPrintResult, error) {
	p, row, isRead := asLabelPrint(said, now)
	if !isRead {
		return saleapi.LabelsRefused, nil
	}
	q, shop := saledb.New(tx), tx.Actor().Shop
	bill, err := q.BillOfLabels(ctx, saledb.BillOfLabelsParams{Shop: shop, Bill: row.Bill})
	if err != nil {
		return "", err
	} else if !bill.IsRecorded && !bill.HasCome {
		return saleapi.LabelsNoBill, nil
	}
	hasOther := hasTwoContents(bill)
	if bill.IsRecorded && !hasOther && slices.ContainsFunc(p.Labels, func(l printedLabel) bool { return l.Line != nil && *l.Line > bill.Lines }) {
		return saleapi.LabelsRefused, nil
	}
	by := shiftEvent{Kind: labelsPrinted, Staff: p.Staff, Epoch: p.Epoch, SetAt: p.SetAt}
	why, whyBill := StaffNotHere, ""
	if hasOther {
		whyBill = BillOther
	}
	if isStranger, err := by.namesStranger(ctx, tx); err != nil {
		return "", err
	} else if isStranger {
		row.Staff = nil
	} else if why, err = lookAtStaff(ctx, tx, by, row.PrintedAt, now); err != nil {
		return "", err
	}
	row.Checks = append(row.Checks, slices.DeleteFunc([]string{why, whyClock, whyBill}, func(why string) bool { return why == "" })...)
	person := *cmp.Or(p.Person, &labelPerson{})
	id, err := q.AddLabelPrint(ctx, row)
	if db.NoRow(err) {
		isSame, err := q.IsSamePrint(ctx, saledb.IsSamePrintParams{Shop: shop, Print: row.Print, ContentHash: row.ContentHash, HasPerson: row.HasPerson, Name: person.Name, Years: person.Years, Months: person.Months})
		if err != nil || isSame {
			return saleapi.LabelsKept, err
		}
		return saleapi.LabelsOther, nil
	} else if err != nil {
		return "", err
	}
	for _, l := range p.Labels {
		if err := q.AddPrintedLabel(ctx, saledb.AddPrintedLabelParams{Print: id, Line: l.Line, Copies: l.Copies, IsReprint: l.IsReprint, Drug: *text(&l.Drug), Generic: onPaper(l.Generic), Strength: onPaper(l.Strength), Quantity: onPaper(l.Quantity),
			UsedFor: onPaper(l.UsedFor), Dose: onPaper(l.Dose), Frequency: onPaper(l.Frequency), Meal: onPaper(l.Meal), Warning: onPaper(l.Warning), Edited: l.Edited, Code: text(l.Code), Release: l.Release, IsChecked: l.IsChecked}); err != nil {
			return "", err
		}
	}
	if p.Person != nil {
		err = q.AddLabelPerson(ctx, saledb.AddLabelPersonParams{Print: id, Name: person.Name, Years: person.Years, Months: person.Months})
	}
	return saleapi.LabelsKept, err
}

// hasTwoContents reports whether more than one thing came under the number of a bill. One that failed and came again as the same bill is one thing.
func hasTwoContents(b saledb.BillOfLabelsRow) bool {
	if b.HasOther || !b.IsRecorded || b.Body == nil {
		return b.HasOther
	}
	again, why := understand(b.Body)
	if why != "" && why != UnknownFields {
		return true
	}
	content, _ := json.Marshal(again) // of numbers and texts, which cannot fail
	_, isOther, err := isOtherThanKept(b.Content, b.First, content)
	return err != nil || isOther || !isSame(b.First, b.Body, why)
}
