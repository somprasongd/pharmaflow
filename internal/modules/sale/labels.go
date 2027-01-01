package sale

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/label"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// What was printed for a bill, for who may open the bill (test/scenarios/LBL-04.md, from S15 on).

const personSeen = "label.person_seen"

func (h handlers) GetBillLabels(ctx context.Context, r saleapi.GetBillLabelsRequestObject) (saleapi.GetBillLabelsResponseObject, error) {
	if err := maySeeBills(ctx); err != nil {
		return nil, err
	}
	out, err := h.s.labels(ctx, viewerOf(ctx), r.Id)
	if err != nil {
		return nil, err
	}
	return saleapi.GetBillLabels200JSONResponse(out), nil
}

func (h handlers) GetKeptLabels(ctx context.Context, r saleapi.GetKeptLabelsRequestObject) (saleapi.GetKeptLabelsResponseObject, error) {
	out, err := h.s.keptLabels(ctx, viewerOf(ctx), r.Params.Ref)
	if err != nil {
		return nil, err
	}
	return saleapi.GetKeptLabels200JSONResponse(out), nil
}

// printedFor is what labels are of: the number that the device gave the bill, and what the trace says that somebody looked at.
type printedFor struct {
	event pgtype.UUID
	bill  int64 // 0: it is none yet
	row   audit.Row
}

func (s *Service) labels(ctx context.Context, who viewer, bill int64) (saleapi.BillLabels, error) {
	return s.printsOf(ctx, who, func(ctx context.Context, r db.Reader) (printedFor, error) {
		if _, _, err := who.find(ctx, r, bill); err != nil {
			return printedFor{}, err
		}
		event, err := saledb.New(r).EventOfBill(ctx, saledb.EventOfBillParams{Shop: who.Shop, Sale: bill})
		return printedFor{event, bill, audit.Row{Table: "sale.sale", ID: bill}}, err
	})
}

// keptLabels is labels for what is in the queue and is no bill.
func (s *Service) keptLabels(ctx context.Context, who viewer, ref string) (saleapi.BillLabels, error) {
	saw, isRef := readRef(ref)
	if !isRef {
		return saleapi.BillLabels{}, errNoEntry
	}
	return s.printsOf(ctx, who, func(ctx context.Context, r db.Reader) (printedFor, error) {
		kept, err := saledb.New(r).KeptOfEntry(ctx, saledb.KeptOfEntryParams{Shop: who.Shop, Entry: saw.entry, Seller: who.asks().OnlyOf})
		if db.NoRow(err) {
			err = errNoEntry
		}
		return printedFor{kept.EventID, 0, audit.Row{Table: "sale.sale_sent", ID: kept.ID}}, err
	})
}

// printsOf reads what was printed for a bill. Nothing else gives a name of label_print_person, and whoever gets one is in the trace first.
func (s *Service) printsOf(ctx context.Context, who viewer, find func(context.Context, db.Reader) (printedFor, error)) (out saleapi.BillLabels, err error) {
	isNamed, of := false, printedFor{}
	err = s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) (err error) {
		if of, err = find(ctx, r); err != nil {
			return err
		}
		q := saledb.New(r)
		prints, err := q.LabelPrintsOf(ctx, saledb.LabelPrintsOfParams{Shop: who.Shop, Bill: of.event})
		if err != nil {
			return err
		}
		printed, err := q.PrintedLabelsOf(ctx, saledb.PrintedLabelsOfParams{Shop: who.Shop, Bill: of.event})
		if err != nil {
			return err
		}
		devices, err := org.DeviceNames(ctx, r)
		if err != nil {
			return err
		}
		inUse := map[int64]label.InUse{}
		if len(prints) > 0 {
			its, err := q.BillOfLabels(ctx, saledb.BillOfLabelsParams{Shop: who.Shop, Bill: of.event})
			if err != nil {
				return err
			}
			hasOther := hasTwoContents(its) // now, as something else may have come since the print
			for i, p := range prints {
				if hasOther && !slices.Contains(p.Checks, BillOther) {
					prints[i].Checks = append(p.Checks, BillOther)
				}
			}
			if !hasOther { // or a line may be of another product
				if inUse, err = label.Now(ctx, r, s.products, productsOf(printed)); err != nil {
					return err
				}
			}
		}
		out.Prints = make([]saleapi.LabelPrint, len(prints))
		names := map[*int64]**string{}
		for i, p := range prints {
			out.Prints[i] = saleapi.LabelPrint{BillEventId: p.BillEventID.String(), PrintedAt: when(p.PrintedAt), ReceivedAt: p.CreatedAt.Time, DeviceId: p.DeviceID, DeviceName: devices[p.DeviceID], StaffId: p.StaffID, IsBeforeSale: p.IsBeforeSale, Checks: p.Checks, ShopName: p.ShopName, ShopAddress: p.ShopAddress,
				ShopPhone: p.ShopPhone, Day: p.PrintedDay, Pharmacist: p.Pharmacist, IsPersonRemoved: p.HasPerson && !p.IsPersonHere, IsPersonHidden: p.IsPersonHere && !who.seesPeople, Labels: []saleapi.PrintedLabel{}, Now: []saleapi.LabelNow{}}
			one := &out.Prints[i]
			names[one.StaffId] = &one.StaffName
			if p.IsPersonHere && who.seesPeople {
				one.Person, isNamed = &saleapi.LabelPerson{Name: p.Name, Years: p.Years, Months: p.Months}, true
			}
			for _, l := range printed {
				if l.Print != p.ID {
					continue
				}
				edited := make([]saleapi.LabelLineField, len(l.Edited))
				for k, field := range l.Edited {
					edited[k] = saleapi.LabelLineField(field)
				}
				one.Labels = append(one.Labels, saleapi.PrintedLabel{Line: l.Line, Copies: l.Copies, IsReprint: l.IsReprint, Drug: l.Drug, Generic: l.Generic, Strength: l.Strength, Quantity: l.Quantity, UsedFor: l.UsedFor, Dose: l.Dose, Frequency: l.Frequency,
					Meal: l.Meal, Warning: l.Warning, Edited: edited, Code: l.LabelCode, Release: l.LabelRelease, IsChecked: l.IsChecked})
				one.Now = append(one.Now, nowOf(*one, l, inUse))
			}
		}
		if err := nameEach(ctx, r, names); err != nil {
			return err
		}
		returns, err := q.BillReturns(ctx, saledb.BillReturnsParams{Shop: who.Shop, Sale: of.bill})
		if err != nil {
			return err
		}
		out.IsVoid = slices.ContainsFunc(returns, func(b saledb.BillReturnsRow) bool { return b.IsVoid })
		came, err := q.BillReturnLines(ctx, saledb.BillReturnLinesParams{Shop: who.Shop, Sale: of.bill})
		out.ReturnedLines = make([]int32, len(came))
		for i, c := range came {
			out.ReturnedLines[i] = c.Position
		}
		slices.Sort(out.ReturnedLines)
		out.ReturnedLines = slices.Compact(out.ReturnedLines)
		return err
	})
	if err != nil || !isNamed {
		return out, err
	}
	err = s.db.Write(ctx, who.Actor, func(ctx context.Context, tx *db.Tx) error {
		return audit.Event(ctx, tx, personSeen, "", of.row)
	})
	if err != nil {
		return saleapi.BillLabels{}, err
	}
	return out, nil
}

func productsOf(printed []saledb.PrintedLabelsOfRow) (ids []int64) {
	for _, l := range printed {
		if l.ProductID != nil && l.LabelCode != nil {
			ids = append(ids, *l.ProductID)
		}
	}
	return ids
}

// nowOf compares a label that was printed with what the shop uses now, but for the fields that somebody wrote over. An age that whoever asks may not see is not in p, and counts as not known.
func nowOf(p saleapi.LabelPrint, l saledb.PrintedLabelsOfRow, inUse map[int64]label.InUse) saleapi.LabelNow {
	if l.LabelCode == nil || l.ProductID == nil {
		return saleapi.LabelNowUnknown
	}
	its, isSold := inUse[*l.ProductID]
	words, isThere := its.Texts[*l.LabelCode]
	if !isSold {
		return saleapi.LabelNowUnknown
	} else if !isThere {
		return saleapi.LabelGone
	} else if its.IsToChooseAgain { // then nothing that was chosen is used, as on the page to sell on
		return saleapi.LabelToChoose
	} else if whom := cmp.Or(p.Person, &saleapi.LabelPerson{}); its.IsOtherChosen(*l.LabelCode, whom.Years, whom.Months) {
		return saleapi.LabelNotChosen
	}
	for field, was := range map[string]*string{"used_for": l.UsedFor, "dose": l.Dose, "frequency": l.Frequency, "meal": l.Meal, "warning": l.Warning} {
		if !slices.Contains(l.Edited, field) && strings.TrimSpace(*cmp.Or(was, new(""))) != words[field] {
			return saleapi.LabelReworded
		}
	}
	return saleapi.LabelSame
}
