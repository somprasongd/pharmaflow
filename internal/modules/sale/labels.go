package sale

import (
	"context"
	"slices"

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

// labels reads what was printed for a bill. Nothing else gives a name of label_print_person, and whoever gets one is in the trace first.
func (s *Service) labels(ctx context.Context, who viewer, bill int64) (out saleapi.BillLabels, err error) {
	isNamed := false
	err = s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) error {
		if _, _, err := who.find(ctx, r, bill); err != nil {
			return err
		}
		q := saledb.New(r)
		prints, err := q.LabelPrintsOf(ctx, saledb.LabelPrintsOfParams{Shop: who.Shop, Sale: bill})
		if err != nil {
			return err
		}
		printed, err := q.PrintedLabelsOf(ctx, saledb.PrintedLabelsOfParams{Shop: who.Shop, Sale: bill})
		if err != nil {
			return err
		}
		devices, err := org.DeviceNames(ctx, r)
		if err != nil {
			return err
		}
		if len(prints) > 0 {
			its, err := q.BillOfLabels(ctx, saledb.BillOfLabelsParams{Shop: who.Shop, Bill: prints[0].BillEventID})
			if err != nil {
				return err
			}
			hasOther := hasTwoContents(its) // now, as something else may have come since the print
			for i, p := range prints {
				if hasOther && !slices.Contains(p.Checks, BillOther) {
					prints[i].Checks = append(p.Checks, BillOther)
				}
			}
		}
		out.Prints = make([]saleapi.LabelPrint, len(prints))
		names := map[*int64]**string{}
		for i, p := range prints {
			out.Prints[i] = saleapi.LabelPrint{PrintedAt: when(p.PrintedAt), ReceivedAt: p.CreatedAt.Time, DeviceId: p.DeviceID, DeviceName: devices[p.DeviceID], StaffId: p.StaffID, IsBeforeSale: p.IsBeforeSale, Checks: p.Checks, ShopName: p.ShopName, ShopAddress: p.ShopAddress,
				ShopPhone: p.ShopPhone, Day: p.PrintedDay, Pharmacist: p.Pharmacist, IsPersonRemoved: p.HasPerson && !p.IsPersonHere, IsPersonHidden: p.IsPersonHere && !who.seesPeople, Labels: []saleapi.PrintedLabel{}}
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
			}
		}
		if err := nameEach(ctx, r, names); err != nil {
			return err
		}
		returns, err := q.BillReturns(ctx, saledb.BillReturnsParams{Shop: who.Shop, Sale: bill})
		if err != nil {
			return err
		}
		out.IsVoid = slices.ContainsFunc(returns, func(b saledb.BillReturnsRow) bool { return b.IsVoid })
		came, err := q.BillReturnLines(ctx, saledb.BillReturnLinesParams{Shop: who.Shop, Sale: bill})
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
		return audit.Event(ctx, tx, personSeen, "", audit.Row{Table: "sale.sale", ID: bill})
	})
	if err != nil {
		return saleapi.BillLabels{}, err
	}
	return out, nil
}
