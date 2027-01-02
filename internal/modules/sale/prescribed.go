package sale

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
)

// Whether the prescription that came next to a bill is the one that the bill says, and what gates 5 and 10 make of it (test/scenarios/POS-07.md, from S60 on).
// The bill has only the seal. test/cases/prescription-seal.json holds for the terminal and for this.

// hex64 is a seal, and a salt too.
var hex64 = regexp.MustCompile(`^[0-9a-f]{64}$`)

// seal is that of p in the bill with this event. Each part has its length before it, so that no letter can go from one to the next, and what is not known
// has the largest length there is. What goes in is what sale.sale_prescription keeps, but for the lines: their numbers change with the bill, which says them itself.
func (p prescription) seal(event pgtype.UUID) string {
	hash := sha256.New()
	add := func(part *string) {
		if part == nil {
			hash.Write([]byte{0xff, 0xff, 0xff, 0xff})
			return
		}
		hash.Write(binary.BigEndian.AppendUint32(nil, uint32(len(*part)))) // #nosec G115 -- all of a prescription is at most mostPrescription
		hash.Write([]byte(*part))
	}
	number := func(n *int32) *string {
		if n == nil {
			return nil
		}
		return new(fmt.Sprint(*n))
	}
	for _, part := range []*string{p.Salt, new(event.String()), new("prescription"),
		p.PatientName, number(p.PatientYears), number(p.PatientMonths), p.PatientAddress, p.PrescriberName, p.Profession, p.Place, p.No} {
		add(part)
	}
	for _, one := range p.Pictures { // without any the seal is as before there were pictures
		add(&one)
	}
	return hex.EncodeToString(hash.Sum(nil))
}

// readPrescribed reads what a bill says of its prescription, each time that it says it. Of what is not all right nothing is left, as in readChecked.
func readPrescribed(said []json.RawMessage) (p Prescribed) {
	if len(said) != 1 || !says(said[0], &p) || !hex64.MatchString(p.Seal) || !areLines(p.Lines) {
		return Prescribed{}
	}
	return p
}

// areLines: some, and each once.
func areLines(lines []int32) bool {
	sorted := slices.Sorted(slices.Values(lines))
	return len(sorted) > 0 && len(sorted) <= mostParts && sorted[0] > 0 && len(slices.Compact(sorted)) == len(lines)
}

// sealed is the seal that p says. Empty: it says none, or nobody can read it.
func (p *Prescribed) sealed() string {
	if p == nil {
		return ""
	}
	return p.Seal
}

// covers says whether p is for a line, from 1.
func (p *Prescribed) covers(line int) bool {
	return p != nil && slices.Contains(p.Lines, int32(line)) // #nosec G115 -- a bill has at most mostParts, and so has what somebody approved of one
}

// paper is what the gates go by.
type paper struct {
	why    string      // of the whole bill: PrescriptionMissing, PrescriptionOther or nothing
	of     *Prescribed // the lines of which NoPrescription would be wrong or said twice: there is a prescription, or why says what became of it
	isGood bool        // the lines have one that came, is of this bill and says who prescribed
	isSeen bool        // and a pharmacist saw that one: see seenBy
}

// ofPaper compares both. Nothing of it hangs on what the products are or on when the bill was sold, so it holds for every bill.
func ofPaper(b Bill, event pgtype.UUID, p *prescription) (of paper) {
	if b.Prescribed == nil {
		if p != nil {
			of.why = PrescriptionOther
		}
		return of
	}
	of.of = b.Prescribed
	switch {
	case p == nil && len(b.Prescribed.Lines) > 0:
		of.why = PrescriptionMissing
	case p == nil || !p.isOf(b, event):
		of.why = PrescriptionOther
	case p.PrescriberName == nil || p.Profession == nil: // then it is none (docs/design/02-flows-rules.md section 1)
		of.of = nil
	default:
		of.isGood = true
	}
	return of
}

// isOf says whether p is the one that b was sold with: its seal and the lines that it is for are those in the bill.
func (p prescription) isOf(b Bill, event pgtype.UUID) bool {
	if b.Prescribed == nil || len(b.Prescribed.Lines) == 0 || p.Salt == nil {
		return false
	}
	lines := slices.Sorted(slices.Values(b.Prescribed.Lines))
	return slices.Equal(lines, p.Lines) && int(lines[len(lines)-1]) <= len(b.Lines) && p.seal(event) == b.Prescribed.Seal
}

// seenBy says whether a pharmacist saw the prescription: in what was approved for gate 4, or as who sold. Whether the PIN was right, or who gave it might, is not asked here:
// that has reasons of its own, and the number of reasons would tell the device what became of the PIN (see told).
func (of paper) seenBy(b Bill, event pgtype.UUID, seller org.Was, products []*catalog.ToPrice) bool {
	return of.isGood && (b.isOfPharmacist(seller) || slices.ContainsFunc(b.Approvals, func(a Approval) bool {
		its, isRight := a.read()
		return isRight && slices.Contains(a.Gates, ofControlled) && slices.Contains(its.Gates, ofControlled) && its.Staff == *a.Staff && idOf(its.BillEvent) == event && its.holds(ofControlled, b, products)
	}))
}

// has: nothing is left to look at of the gate in a line, from 1.
func (of paper) has(gate, line int) bool {
	return (gate == 5 || gate == 10 && of.isSeen) && of.of.covers(line)
}
