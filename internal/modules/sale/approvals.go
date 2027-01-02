package sale

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"math"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// What people approved with their PIN, compared with what was sold (docs/adr/0031-approval-proof-and-lost-devices.md, and row 9 of
// 0040-block-warn-or-review-later.md). The PIN is not in the bill: it came to org as an event of the device, for the hash of what was approved.
// packages/rules/src/gates/seal.ts does the same on the terminal, which sees answers and warnings too.

// The gates that somebody can approve (docs/design/02-flows-rules.md section 1).
const (
	ofControlled  = 4
	ofAllergy     = 6
	ofInteraction = 7
	ofWarfarin    = 8 // what the person said who takes it. Every other warning of the gate is only told
	ofDiscount    = 15
)

const (
	mostApprovals   = 10             // of a bill. Each asks the database who somebody was
	longestApproved = 24 * time.Hour // before the sale. No document says how long: over it only people look at the bill
)

// rightFor is what somebody needs to approve a gate. Another gate cannot be approved.
var rightFor = map[int]org.Right{ofControlled: org.Dispense, ofAllergy: org.OverrideSafety, ofInteraction: org.OverrideSafety, ofWarfarin: org.Dispense, ofDiscount: org.ExceedDiscount}

// byPIN are the reasons that can come or go with what the server found out about a PIN, or with whether it has it.
var byPIN = []string{ApprovalMissing, ApprovalPINWrong, ApprovalPINUnknown, ApprovalInPause, ApprovalOther, ApprovalTimeWrong, ApproverNoRight, ApproverChanged, GiverNoRight, GiverUnproven, overCeiling} // the last two only of a bill from before sale.sale_review

// approved is what Approval.Content says: the bill as it was then. It has no answer, no name and no reason of anybody, and a field that
// is not here makes all of it unreadable.
type approved struct {
	BillEvent string         `json:"billEvent"`
	Staff     int64          `json:"staff"`  // who approved, as in the Approval
	Gates     []int          `json:"gates"`  // at least those of the Approval
	Seller    *int64         `json:"seller"` // then. Somebody else may have sold it
	Lines     []approvedLine `json:"lines"`
	Discount  *Discount      `json:"discount"`
	Total     *int64         `json:"total"`

	Prescribed *Prescribed `json:"prescribed,omitzero"` // as in the bill, of the lines here. Nil: it had no prescription then, or the device cannot say
}

type approvedLine struct {
	Product    int64  `json:"product"`
	Unit       int64  `json:"unit"`
	Factor     int32  `json:"factor"`
	Qty        int32  `json:"qty"`
	Override   *int64 `json:"override"`
	OverrideBy *int64 `json:"overrideBy"`
	NewProduct string `json:"newProduct,omitzero"` // as in Line
}

func idOf(text string) (id pgtype.UUID) {
	_ = id.Scan(text) // else it is not Valid
	return id
}

// says reads text, and whether it has every name of into, once, and nothing else.
func says(text []byte, into any) bool {
	if json.Unmarshal(text, into) != nil || !hasEachOnce(json.NewDecoder(bytes.NewReader(text))) {
		return false
	}
	again, _ := json.Marshal(into)
	return reflect.DeepEqual(tree(text), tree(again))
}

// hasEachOnce reads the next value, which has to be right, and whether no object in it has a name twice: of those only the last is ever seen.
func hasEachOnce(d *json.Decoder) bool {
	start, _ := d.Token()
	if start != json.Delim('{') && start != json.Delim('[') {
		return true
	}
	names, isOnce := map[json.Token]bool{}, true
	for d.More() {
		if start == json.Delim('{') {
			name, _ := d.Token()
			isOnce, names[name] = isOnce && !names[name], true
		}
		isOnce = hasEachOnce(d) && isOnce
	}
	_, _ = d.Token()
	return isOnce
}

// areGates: each can be approved, and is there once.
func areGates(gates []int) bool {
	for i, gate := range gates {
		if rightFor[gate] == "" || slices.Contains(gates[:i], gate) {
			return false
		}
	}
	return len(gates) > 0
}

// read gives what was approved. Not right: some of it cannot be read, or is more than there can be.
func (a Approval) read() (of approved, isRight bool) {
	isRight = a.Staff != nil && idOf(a.Event).Valid && areGates(a.Gates) && says([]byte(a.Content), &of) && idOf(of.BillEvent).Valid && areGates(of.Gates)
	if p := of.Prescribed; p != nil {
		isRight = isRight && hex64.MatchString(p.Seal) && areLines(p.Lines) && int(slices.Max(p.Lines)) <= len(of.Lines)
	}
	return of, isRight
}

// tidy writes the approvals of a bill anew with only what an Approval holds, what it says of the gates, of goods in date and of its prescription with only what a Checked, an InDate and a Prescribed hold, and of customers only their keys, before
// anything of the bill is kept: what somebody answered must never be (docs/adr/0039-ask-history-while-selling.md). Of one that cannot be read the
// content goes, and it has ApprovalUnreadable, GatesUnreadable, InDateUnreadable, PrescriptionOther or CustomerUnreadable. So does that of a ClassProof (tidyProofs).
func tidy(body []byte) []byte {
	var bill map[string]json.RawMessage
	if json.Unmarshal(body, &bill) != nil || bill == nil {
		return body
	}
	hasProof, customers := false, map[string][]json.RawMessage{}
	said, checked, inDate, prescribed, d := []json.RawMessage{}, []json.RawMessage{}, []json.RawMessage{}, []json.RawMessage{}, json.NewDecoder(bytes.NewReader(body))
	_, _ = d.Token()
	for d.More() { // and not over bill, which has only the last of a name
		var its json.RawMessage
		name, _ := d.Token()
		_ = d.Decode(&its)                 // all of body was read above
		switch text, _ := name.(string); { // as json.Unmarshal finds them
		case strings.EqualFold(text, "approvals"):
			said = append(said, its)
			delete(bill, text)
		case strings.EqualFold(text, "checked"):
			checked = append(checked, its)
			delete(bill, text)
		case strings.EqualFold(text, "inDate"):
			inDate = append(inDate, its)
			delete(bill, text)
		case strings.EqualFold(text, "prescribed"):
			prescribed = append(prescribed, its)
			delete(bill, text)
		case strings.EqualFold(text, "customer"):
			customers["customer"] = append(customers["customer"], its)
			delete(bill, text)
		case strings.EqualFold(text, "buyerCustomer"):
			customers["buyerCustomer"] = append(customers["buyerCustomer"], its)
			delete(bill, text)
		case strings.EqualFold(text, "newProducts"):
			tidied, isOther := tidyProofs(its)
			bill[text], hasProof = tidied, hasProof || isOther
		}
	}
	if len(said)+len(checked)+len(inDate)+len(prescribed)+len(customers) == 0 && !hasProof {
		return body
	}
	if len(checked) > 0 {
		bill["checked"], _ = json.Marshal(readChecked(checked))
	}
	if len(inDate) > 0 {
		var its struct{ Lines []json.RawMessage }
		_ = json.Unmarshal(body, &its) // then it has none, and nothing can be said of them
		bill["inDate"], _ = json.Marshal(readInDate(inDate, len(its.Lines)))
	}
	if len(prescribed) > 0 {
		bill["prescribed"], _ = json.Marshal(readPrescribed(prescribed))
	}
	for name, its := range customers {
		bill[name], _ = json.Marshal(readCustomer(its))
	}
	if len(said) > 0 && (string(said[0]) != "null" || len(said) > 1) {
		bill["approvals"], _ = json.Marshal(tidyApprovals(said)) // of numbers and texts, which cannot fail
	}
	out, _ := json.Marshal(bill)
	return out
}

func tidyApprovals(said []json.RawMessage) []Approval {
	var each []json.RawMessage
	all := []Approval{}
	if len(said) > 1 || json.Unmarshal(said[0], &each) != nil || len(each) > mostApprovals {
		each, all = nil, []Approval{{}}
	}
	for _, text := range each {
		var a Approval
		isWhole := says(text, &a)
		if _, isRight := a.read(); !isWhole || !isRight {
			a.Content = ""
		}
		if !areGates(a.Gates) {
			a.Gates = nil
		}
		if !idOf(a.Event).Valid {
			a.Event = ""
		}
		all = append(all, a)
	}
	return all
}

// ofApprovals says why the approvals of b do not hold. isApproved: somebody who might approved its discounts and prices, however large. products:
// what each line was, as in ofGates. ApprovalUnreadable is not here, as said has it.
func ofApprovals(ctx context.Context, r db.Reader, event pgtype.UUID, at time.Time, b Bill, products []*catalog.ToPrice, others []int64) (all []ask, isApproved bool, err error) {
	if len(b.Approvals) == 0 {
		return nil, false, nil
	}
	add := func(is bool, why string) { all = addTo(all, is, 0, why) }
	events := make([]string, len(b.Approvals))
	for i, a := range b.Approvals {
		events[i] = idOf(a.Event).String()
	}
	came, err := org.Approvals(ctx, r, r.Actor().Device, events)
	if err != nil {
		return nil, false, err
	}
	for i, a := range b.Approvals {
		of, isRight := a.read()
		if !isRight {
			continue
		}
		it, isThere := came[events[i]]
		if !isThere {
			add(true, ApprovalMissing)
			continue
		}
		if it.InPause { // nothing else, as then nobody may learn from a bill what became of the PIN
			add(true, ApprovalInPause)
			continue
		}
		hash, isUnchecked := sha256.Sum256([]byte(a.Content)), it.PIN == org.PINWaiting || it.PIN == org.PINUnknown
		isOfThis := bytes.Equal(hash[:], it.ContentHash) && it.Staff == *a.Staff && of.Staff == *a.Staff && idOf(of.BillEvent) == event
		isInTime := !it.At.After(at.Add(fastClock)) && !it.At.Before(at.Add(-longestApproved))
		add(isUnchecked, ApprovalPINUnknown)
		add(!isUnchecked && it.PIN != org.PINRight, ApprovalPINWrong)
		add(!isOfThis, ApprovalOther)
		add(!isInTime, ApprovalTimeWrong)
		people, err := org.PeopleAt(ctx, r, it.At, []int64{it.Staff})
		if err != nil {
			return nil, false, err
		}
		who := people[it.Staff]
		if slices.Contains(others, it.Staff) {
			who = org.Was{} // not whom the bill means
		}
		add(who.Standing == org.NobodyKnows, ApproverChanged)
		for _, gate := range a.Gates {
			// One PIN may be for a drug and a discount, and hold for one of them only. The bill then names that one.
			may, holds := who.May(rightFor[gate]), slices.Contains(of.Gates, gate) && of.holds(gate, b, products)
			add(!may && who.Standing != org.NobodyKnows, ApproverNoRight)
			add(!holds, ApprovalOther)
			isApproved = isApproved || gate == ofDiscount && may && holds && isOfThis && isInTime && it.PIN == org.PINRight
		}
	}
	return all, isApproved, nil
}

// holds: what was approved for a gate is still so in the bill as it was sold. Who sold it does not matter: a discount and a price are what
// somebody approved, and whoever goes on with the bill needs no new PIN.
func (of approved) holds(gate int, b Bill, products []*catalog.ToPrice) bool {
	if gate == ofDiscount {
		lines := make([]approvedLine, len(b.Lines))
		for i, l := range b.Lines {
			lines[i] = approvedLine{l.Product, l.Unit, l.Factor, l.Qty, l.Override, l.OverrideBy, l.NewProduct}
		}
		return reflect.DeepEqual([]any{of.Lines, of.Discount, of.Total}, []any{lines, b.Discount, b.Total})
	}
	if of.Prescribed.sealed() != b.Prescribed.sealed() {
		return false // another prescription than somebody saw, or one that nobody did
	}
	type product struct {
		id  int64
		new string
		// Its lines can change places, and then the prescription may be for another product than somebody saw it for.
		isPrescribed bool
	}
	left := map[product]int64{} // of each product, in its base unit
	for i, l := range of.Lines {
		its := inBase(l.Qty, l.Factor)
		if its == nil {
			return false // an amount that cannot be is none that somebody approved
		}
		left[product{l.Product, l.NewProduct, of.Prescribed.covers(i + 1)}] += int64(*its)
	}
	for i, l := range b.Lines {
		if isPlain(products[i]) {
			continue
		}
		its, one := inBase(l.Qty, l.Factor), product{l.Product, l.NewProduct, b.Prescribed.covers(i + 1)}
		if its == nil || left[one] < int64(*its) {
			return false
		}
		left[one] -= int64(*its)
	}
	return true
}

// inBase is how many of the base unit that is. Nil: it cannot be right.
func inBase(qty, factor int32) *int32 {
	if base := int64(qty) * int64(factor); qty > 0 && base > 0 && base <= math.MaxInt32 {
		return new(int32(base))
	}
	return nil
}

// ofNobody says which lines a pharmacist had to approve and none did. Only of a bill that says who approved, if only that nobody did: a
// device with an older program has no way to say it.
func ofNobody(b Bill, seller org.Was, products []*catalog.ToPrice) (all []ask) {
	if b.Approvals == nil || seller.Standing != org.Worked || seller.May(org.Dispense) || b.mayBeHandedOver() {
		return nil
	}
	for i, u := range products {
		all = addTo(all, u != nil && isControlled(*u), i+1, NeedsPharmacist)
	}
	return all
}

// mayBeHandedOver is whether it says that somebody approved gate 4, or something of who approved that nobody can read.
func (b Bill) mayBeHandedOver() bool {
	return slices.ContainsFunc(b.Approvals, func(a Approval) bool {
		_, isRight := a.read()
		return !isRight || slices.Contains(a.Gates, ofControlled)
	})
}

// isOfPharmacist: who sold it may hand over drugs, and the bill says that nobody else did.
func (b Bill) isOfPharmacist(seller org.Was) bool {
	return b.Approvals != nil && seller.Standing == org.Worked && seller.May(org.Dispense) && !b.mayBeHandedOver()
}

// pharmacistsOf gives who had to be on duty for b: whoever approved more than a discount, and who sold when they needed nobody for gate 4. A device with an older program
// cannot say that somebody else did. Not others, whom the bill does not mean: another reason says so.
func pharmacistsOf(b Bill, seller org.Was, others []int64) (all []int64) {
	for _, a := range b.Approvals {
		if _, isRight := a.read(); isRight && slices.ContainsFunc(a.Gates, func(gate int) bool { return gate != ofDiscount }) {
			all = append(all, *a.Staff)
		}
	}
	if b.isOfPharmacist(seller) {
		all = append(all, *b.Seller)
	}
	all = slices.DeleteFunc(all, func(one int64) bool { return slices.Contains(others, one) })
	slices.Sort(all)
	return slices.Compact(all)
}

// told counts what the device hears of. Of a bill with an approval nothing that hangs on a PIN is in it, whatever became of that: the device
// hears of a PIN only from org. For the same reason nothing is in it of a line whose class somebody proved with one. Nor is it ever told that somebody looks at who sold, or at who was on duty.
func (did Recorded) told() (n int) {
	for _, c := range did.Checks {
		if !slices.Contains(bySeller, c.Why) && !slices.Contains(byDuty, c.Why) && (!did.hasApproval || !slices.Contains(byPIN, c.Why)) && !slices.Contains(did.byClassPIN, c.Line) {
			n++
		}
	}
	return n
}
