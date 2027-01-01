package sale

import (
	"bytes"
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Why a pharmacist went past gate 6 or 7 (test/scenarios/BIL-01.md, from S264 on). A device sends it next to the bill, in reasons, and it is health
// data: it is taken out before anything reads or keeps the bill, and stays in sale.sale_reason, which only who has org.ViewHealth reads.

// reasonsSeen is when somebody read them. The trace has the bill, and nothing of what they say.
const reasonsSeen = "bill.reasons_seen"

const longestReason = 200 // letters. The database has the same limit

var (
	gatesWithReason = []int{ofAllergy, ofInteraction}
	readyReason     = regexp.MustCompile(`^[a-z][a-z0-9_]{0,49}$`)
)

// reason is one that came. Code: of one that is ready. Text: typed. Neither: it could not be read.
type reason struct {
	Event string  `json:"event"` // of the Approval
	Gates []int   `json:"gates"`
	Code  *string `json:"code"`
	Text  *string `json:"text"`
}

// takeReasons gives a body without the reasons, and what those say. What is no object is given back as it is.
func takeReasons(body []byte) (bill []byte, all []reason) {
	var fields map[string]json.RawMessage
	if json.Unmarshal(body, &fields) != nil || fields == nil {
		return body, nil
	}
	said, d := []json.RawMessage{}, json.NewDecoder(bytes.NewReader(body))
	_, _ = d.Token()
	for d.More() { // and not over fields, which has only the last of a name
		var its json.RawMessage
		name, _ := d.Token()
		_ = d.Decode(&its) // all of body was read above
		if text, _ := name.(string); strings.EqualFold(text, "reasons") {
			said = append(said, its)
			delete(fields, text)
		}
	}
	if len(said) == 0 {
		return body, nil
	}
	bill, _ = json.Marshal(fields)
	var each []json.RawMessage
	if len(said) > 1 || json.Unmarshal(said[0], &each) != nil || len(each) > mostApprovals {
		return bill, []reason{{}}
	}
	for _, text := range each {
		all = append(all, readReason(text))
	}
	return bill, all
}

// readReason leaves nothing of what it says when some of it is not right, but for which approval it is of.
func readReason(said json.RawMessage) (r reason) {
	isWhole := says(said, &r)
	if !idOf(r.Event).Valid {
		return reason{}
	}
	r.Text = text(r.Text)
	isTyped := r.Code == nil && r.Text != nil && strings.TrimSpace(*r.Text) != "" && utf8.RuneCountInString(*r.Text) <= longestReason
	isReady := r.Text == nil && r.Code != nil && readyReason.MatchString(*r.Code)
	if !isWhole || !isTyped && !isReady || !areGates(r.Gates) || slices.ContainsFunc(r.Gates, func(gate int) bool { return !slices.Contains(gatesWithReason, gate) }) {
		return reason{Event: r.Event}
	}
	return r
}

// keepReasons writes what came with a bill, or with what is none yet. Who approved is as the approvals say, and nobody when that is one of others.
func keepReasons(ctx context.Context, tx *db.Tx, event pgtype.UUID, all []reason, approvals []Approval, others []int64, isNew bool) error {
	if !event.Valid { // then nobody could find them, and no device of ours sends that
		return nil
	}
	for _, r := range all {
		row := saledb.AddReasonParams{Shop: tx.Actor().Shop, Bill: event, Pin: idOf(r.Event), Gates: []int32{}, Code: r.Code, Words: r.Text, IsNew: isNew}
		for _, gate := range []int32{ofAllergy, ofInteraction} {
			if slices.Contains(r.Gates, int(gate)) {
				row.Gates = append(row.Gates, gate)
			}
		}
		if i := slices.IndexFunc(approvals, func(a Approval) bool { return row.Pin.Valid && idOf(a.Event) == row.Pin }); i >= 0 && approvals[i].Staff != nil && !slices.Contains(others, *approvals[i].Staff) {
			row.Staff = approvals[i].Staff
		}
		if err := saledb.New(tx).AddReason(ctx, row); err != nil {
			return err
		}
	}
	return nil
}

// isPastHealth: the bill says that somebody went past one of gatesWithReason.
func (b Bill) isPastHealth() bool {
	return slices.ContainsFunc(b.Approvals, func(a Approval) bool {
		return slices.ContainsFunc(a.Gates, func(gate int) bool { return slices.Contains(gatesWithReason, gate) })
	})
}

// hasReasons is all that who may not see health data learns of them. Nil: there is nothing to say.
func hasReasons(ctx context.Context, r db.Reader, bill int64, isPast bool) (*bool, error) {
	has, err := saledb.New(r).HasReasons(ctx, saledb.HasReasonsParams{Shop: r.Actor().Shop, Sale: bill})
	if err != nil || !has && !isPast {
		return nil, err
	}
	return &has, nil
}

func (h handlers) GetGateReasons(ctx context.Context, r saleapi.GetGateReasonsRequestObject) (saleapi.GetGateReasonsResponseObject, error) {
	if err := maySeeBills(ctx); err != nil { // that they may see health data is in the contract
		return nil, err
	}
	out, err := h.s.reasonsOf(ctx, viewerOf(ctx), r.Id)
	if err != nil {
		return nil, err
	}
	return saleapi.GetGateReasons200JSONResponse(out), nil
}

// GetKeptGateReasons is for who sees the queue too: the contract names one right for a request.
func (h handlers) GetKeptGateReasons(ctx context.Context, r saleapi.GetKeptGateReasonsRequestObject) (saleapi.GetKeptGateReasonsResponseObject, error) {
	who := viewerOf(ctx)
	if !who.seesQueue {
		return nil, org.ErrForbidden
	}
	out, err := h.s.keptReasons(ctx, who, r.Params.Ref)
	if err != nil {
		return nil, err
	}
	return saleapi.GetKeptGateReasons200JSONResponse(out), nil
}

// reasonsOf is what was said of a bill.
func (s *Service) reasonsOf(ctx context.Context, who viewer, bill int64) (saleapi.GateReasons, error) {
	return s.readReasons(ctx, who, func(ctx context.Context, r db.Reader) (event pgtype.UUID, row audit.Row, err error) {
		if _, _, err := who.find(ctx, r, bill); err != nil {
			return event, row, err
		}
		event, err = saledb.New(r).EventOfBill(ctx, saledb.EventOfBillParams{Shop: who.Shop, Sale: bill})
		return event, audit.Row{Table: "sale.sale", ID: bill}, err
	})
}

// keptReasons is reasonsOf for what waits in the queue and is no bill.
func (s *Service) keptReasons(ctx context.Context, who viewer, ref string) (saleapi.GateReasons, error) {
	saw, isRef := readRef(ref)
	if !isRef {
		return saleapi.GateReasons{}, errNoEntry
	}
	return s.readReasons(ctx, who, func(ctx context.Context, r db.Reader) (pgtype.UUID, audit.Row, error) {
		kept, err := saledb.New(r).KeptOfEntry(ctx, saledb.KeptOfEntryParams{Shop: who.Shop, Entry: saw.entry, Seller: who.asks().OnlyOf})
		if db.NoRow(err) || err == nil && !kept.IsWaiting {
			err = errNoEntry
		}
		return kept.EventID, audit.Row{Table: "sale.sale_sent", ID: kept.ID}, err
	})
}

// readReasons is for who has org.ViewHealth. find: the number that the device gave the bill, and what the trace says that somebody looked at. Whoever gets a reason is in the trace first.
func (s *Service) readReasons(ctx context.Context, who viewer, find func(context.Context, db.Reader) (pgtype.UUID, audit.Row, error)) (saleapi.GateReasons, error) {
	out, of := saleapi.GateReasons{Reasons: []saleapi.GateReason{}}, audit.Row{}
	err := s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) error {
		event, row, err := find(ctx, r)
		if err != nil {
			return err
		}
		rows, err := saledb.New(r).ReasonsOf(ctx, saledb.ReasonsOfParams{Shop: who.Shop, Bill: event})
		if err != nil {
			return err
		}
		of, out.Reasons = row, make([]saleapi.GateReason, len(rows))
		names := map[*int64]**string{}
		for i, row := range rows {
			out.Reasons[i] = saleapi.GateReason{Gates: row.Gates, StaffId: row.StaffID, Code: row.Code, Text: row.Words, IsLate: row.IsLate}
			names[row.StaffID] = &out.Reasons[i].StaffName
		}
		return nameEach(ctx, r, names)
	})
	if err != nil || len(out.Reasons) == 0 {
		return out, err
	}
	err = s.db.Write(ctx, who.Actor, func(ctx context.Context, tx *db.Tx) error {
		return audit.Event(ctx, tx, reasonsSeen, "", of)
	})
	if err != nil {
		return saleapi.GateReasons{}, err
	}
	return out, nil
}
