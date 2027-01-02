package sale

import (
	"cmp"
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// What the prescription of a bill says, for who may see health data, and in prescription_fill.go what a pharmacist fills in of it (test/scenarios/POS-07.md, from S140 on). It is kept because the law asks for it, without a
// consent, so none of it may go to the file of a customer or to a warning (docs/design/04-legal.md section 6).

// paperSeen does not name what was looked at: an entry of the trace stays for ever.
const paperSeen = "bill.paper_seen"

var errNoPaper = problem.New(problem.NotFound, "not_found", "บิลนี้ไม่มีใบสั่งยา")

// sheet is the prescription of one bill.
type sheet struct {
	saledb.PrescribedBillsRow
	state saleapi.PrescriptionState // empty: the bill has none
	lines []int32                   // as the bill says
	its   prescription              // nothing, unless it is the one that the bill was sold with
	fills []saledb.SaleSalePrescriptionFill
}

// readSheets gives those of the bills that ask finds. Whoever shows more than how much is missing asks for the right first and leaves an entry in the trace.
func readSheets(ctx context.Context, r db.Reader, ask saledb.PrescribedBillsParams) ([]sheet, error) {
	if err := db.PlanEachTime(ctx, r); err != nil {
		return nil, err
	}
	q := saledb.New(r)
	ask.Shop, ask.Whys = r.Actor().Shop, []string{PrescriptionMissing, PrescriptionOther}
	bills, err := q.PrescribedBills(ctx, ask)
	if err != nil {
		return nil, err
	}
	events, ids := make([]pgtype.UUID, len(bills)), make([]int64, len(bills))
	for i, b := range bills {
		events[i], ids[i] = b.EventID, b.ID
	}
	rows, err := q.PrescriptionsOf(ctx, saledb.PrescriptionsOfParams{Shop: ask.Shop, Bills: events})
	if err != nil {
		return nil, err
	}
	came := map[pgtype.UUID][]prescription{}
	for _, c := range rows {
		came[c.BillEventID] = append(came[c.BillEventID], prescription{c.Lines, c.PatientName, c.PatientYears, c.PatientMonths, c.PatientAddress, c.PrescriberName, c.PrescriberProfession, c.PrescriberPlace, c.PrescriptionNo, c.SealSalt, false})
	}
	filled, err := q.PrescriptionFills(ctx, saledb.PrescriptionFillsParams{Shop: ask.Shop, Sales: ids})
	fills := map[int64][]saledb.SaleSalePrescriptionFill{}
	for _, f := range filled {
		fills[f.SaleID] = append(fills[f.SaleID], f)
	}
	all := make([]sheet, len(bills))
	for i, row := range bills {
		all[i] = sheet{PrescribedBillsRow: row, fills: fills[row.ID]}
		all[i].read(came[row.EventID])
	}
	return all, err
}

// read finds the one of those that came that the bill was sold with.
func (s *sheet) read(came []prescription) {
	var b Bill // the server wrote it, so it can be read
	_ = json.Unmarshal(s.Content, &b)
	if b.Prescribed != nil {
		s.lines = b.Prescribed.Lines
	}
	switch {
	case len(came) == 0 && b.Prescribed == nil:
		return
	case len(came) == 0 && len(s.lines) > 0: // else nobody can read what the bill says, as in ofPaper
		s.state = saleapi.PrescriptionNotArrived
	}
	for _, p := range came {
		if p.isOf(b, s.EventID) {
			s.state, s.its = saleapi.PrescriptionCame, p
		}
	}
	s.state = cmp.Or(s.state, saleapi.PrescriptionOther)
}

// sheetOf reads that of a bill that who may see, and errNoPaper when it has none. Of one in another shop it says the same as of no bill.
func (who viewer) sheetOf(ctx context.Context, r db.Reader, bill int64) (sheet, error) {
	its, err := readSheets(ctx, r, saledb.PrescribedBillsParams{Sale: &bill, OnlyOf: who.asks().OnlyOf, Since: everyDay[0]})
	if err != nil {
		return sheet{}, err
	} else if len(its) == 0 {
		return sheet{}, errNoBill
	} else if its[0].state == "" {
		return sheet{}, errNoPaper
	}
	return its[0], nil
}

// missing is what the register needs and nobody knows.
func (s sheet) missing() []saleapi.PrescriptionField { return lacks(s.now()) }

// lacks are the fields that f does not have. Years or months alone are an age (POS-07/S83).
func lacks(f paperFields) []saleapi.PrescriptionField {
	all := []saleapi.PrescriptionField{}
	for _, one := range []struct {
		name    saleapi.PrescriptionField
		isKnown bool
	}{
		{saleapi.PatientName, f.PatientName != nil}, {saleapi.PatientAge, f.PatientYears != nil || f.PatientMonths != nil}, {saleapi.PatientAddress, f.PatientAddress != nil},
		{saleapi.PrescriberName, f.PrescriberName != nil}, {saleapi.PrescriberPlace, f.PrescriberPlace != nil}, {saleapi.PrescriptionNo, f.PrescriptionNo != nil || f.HasNoNumber},
	} {
		if !one.isKnown {
			all = append(all, one.name)
		}
	}
	return all
}

func (h handlers) GetBillPrescription(ctx context.Context, r saleapi.GetBillPrescriptionRequestObject) (saleapi.GetBillPrescriptionResponseObject, error) {
	if err := maySeeBills(ctx); err != nil {
		return nil, err
	}
	out, err := h.s.seePaper(ctx, viewerOf(ctx), r.Id)
	if err != nil {
		return nil, err
	}
	return saleapi.GetBillPrescription200JSONResponse(out), nil
}

// seePaper is a command: it saves who looked, or nobody sees it.
func (s *Service) seePaper(ctx context.Context, who viewer, bill int64) (out saleapi.BillPrescription, err error) {
	err = s.db.Write(ctx, who.Actor, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockOneRight(ctx, tx, org.ViewHealth, org.OpenHealth); err != nil {
			return err
		}
		of, err := who.sheetOf(ctx, tx, bill)
		if err != nil {
			return err
		}
		out = saleapi.BillPrescription{State: of.state, Lines: append([]int32{}, of.lines...), IsVoid: of.IsVoid, PrescriberProfession: of.its.Profession, Fields: of.now(), Missing: of.missing(), Sold: of.its.fields()}
		if out.Fills, err = of.told(ctx, tx); err != nil {
			return err
		}
		return audit.Event(ctx, tx, paperSeen, "", audit.Row{Table: "sale.sale", ID: bill})
	})
	if err != nil {
		return saleapi.BillPrescription{}, err
	}
	return out, nil
}
