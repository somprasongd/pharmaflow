package sale

import (
	"cmp"
	"context"
	"encoding/json"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// What the prescription of a bill says, for who may see health data (test/scenarios/POS-07.md, from S140 on). It is kept because the law asks for it, without a
// consent, so none of it may go to the file of a customer or to a warning (docs/design/04-legal.md section 6).

// paperSeen does not name what was looked at: an entry of the trace stays for ever.
const paperSeen = "bill.paper_seen"

var errNoPaper = problem.New(problem.NotFound, "not_found", "บิลนี้ไม่มีใบสั่งยา")

// sheet is the prescription of one bill. The bill has one, or there is no sheet.
type sheet struct {
	state  saleapi.PrescriptionState
	isVoid bool
	lines  []int32      // as the bill says
	its    prescription // nothing, unless it is the one that the bill was sold with
}

// sheetOf reads that of a bill that who may see, and errNoPaper when it has none. Whoever shows more than how much is missing asks for the right first and leaves an entry in the trace.
func (who viewer) sheetOf(ctx context.Context, r db.Reader, bill int64) (s sheet, err error) {
	q := saledb.New(r)
	row, err := q.PrescribedBill(ctx, saledb.PrescribedBillParams{Shop: who.Shop, Sale: bill, OnlyOf: who.asks().OnlyOf})
	if db.NoRow(err) {
		return s, errNoBill
	} else if err != nil {
		return s, err
	}
	came, err := q.PrescriptionsOf(ctx, saledb.PrescriptionsOfParams{Shop: who.Shop, Bill: row.EventID})
	if err != nil {
		return s, err
	}
	var b Bill // the server wrote it, so it can be read
	_ = json.Unmarshal(row.Content, &b)
	if s.isVoid = row.IsVoid; b.Prescribed != nil {
		s.lines = b.Prescribed.Lines
	}
	switch {
	case len(came) == 0 && b.Prescribed == nil:
		return s, errNoPaper
	case len(came) == 0 && len(s.lines) > 0: // else nobody can read what the bill says, as in ofPaper
		s.state = saleapi.PrescriptionNotArrived
	}
	for _, c := range came {
		p := prescription{c.Lines, c.PatientName, c.PatientYears, c.PatientMonths, c.PatientAddress, c.PrescriberName, c.PrescriberProfession, c.PrescriberPlace, c.PrescriptionNo, c.SealSalt, false}
		if p.isOf(b, row.EventID) {
			s.state, s.its = saleapi.PrescriptionCame, p
		}
	}
	s.state = cmp.Or(s.state, saleapi.PrescriptionOther)
	return s, nil
}

// missing is what the register needs and nobody knows, and the profession: without it this is no prescription (docs/design/02-flows-rules.md section 1). Years or months alone are an age (POS-07/S83).
func (s sheet) missing() []saleapi.PrescriptionField {
	all := []saleapi.PrescriptionField{}
	for _, one := range []struct {
		name    saleapi.PrescriptionField
		isKnown bool
	}{
		{saleapi.PatientName, s.its.PatientName != nil}, {saleapi.PatientAge, s.its.PatientYears != nil || s.its.PatientMonths != nil}, {saleapi.PatientAddress, s.its.PatientAddress != nil},
		{saleapi.PrescriberName, s.its.PrescriberName != nil}, {saleapi.PrescriberProfession, s.its.Profession != nil}, {saleapi.PrescriberPlace, s.its.Place != nil}, {saleapi.PrescriptionNo, s.its.No != nil},
	} {
		if !one.isKnown {
			all = append(all, one.name)
		}
	}
	return all
}

func (h handlers) GetBillPrescription(ctx context.Context, r saleapi.GetBillPrescriptionRequestObject) (saleapi.GetBillPrescriptionResponseObject, error) {
	out, err := h.s.seePaper(ctx, org.CallerOf(ctx).Actor, r.Id)
	if err != nil {
		return nil, err
	}
	return saleapi.GetBillPrescription200JSONResponse(out), nil
}

// seePaper is a command: it saves who looked, or nobody sees it.
func (s *Service) seePaper(ctx context.Context, who db.Actor, bill int64) (out saleapi.BillPrescription, err error) {
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockOneRight(ctx, tx, org.ViewHealth, org.OpenHealth); err != nil {
			return err
		}
		everyone, err := org.Everyone(ctx, tx) // now that nobody can change what the caller may see
		if err != nil {
			return err
		}
		me := everyone[who.Staff]
		if !me.SeesBills() {
			return org.ErrForbidden
		}
		of, err := viewing(me).sheetOf(ctx, tx, bill)
		if err != nil {
			return err
		}
		out = saleapi.BillPrescription{State: of.state, Lines: append([]int32{}, of.lines...), IsVoid: of.isVoid, Missing: of.missing(), Fields: saleapi.PrescriptionFields{
			PatientName: of.its.PatientName, PatientYears: of.its.PatientYears, PatientMonths: of.its.PatientMonths, PatientAddress: of.its.PatientAddress, PrescriberName: of.its.PrescriberName, PrescriberProfession: of.its.Profession, PrescriberPlace: of.its.Place, PrescriptionNo: of.its.No}}
		return audit.Event(ctx, tx, paperSeen, "", audit.Row{Table: "sale.sale", ID: bill})
	})
	if err != nil {
		return saleapi.BillPrescription{}, err
	}
	return out, nil
}
