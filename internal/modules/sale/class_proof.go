package sale

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"reflect"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Who said the legal class of a new product gives their PIN for it, as for an approval of a bill (approvals.go): the PIN came to org as an event of the
// device, for the hash of a text that says what they saw. The same proof goes with every bill that sells the product.

// classText is what ClassProof.Content says: the product and its class as they are in the bill, and nothing else. It has no name of an approved and lacks
// billEvent, so neither text can be read as the other.
type classText struct {
	NewProduct string  `json:"newProduct"` // its ID
	Name       string  `json:"name"`
	Unit       string  `json:"unit"`
	Barcode    *string `json:"barcode"`
	Class      string  `json:"class"`
	By         *int64  `json:"by"`
	At         *string `json:"at"`
}

// isSealed: the proof can be read and says just what the bill says of p.
func (p NewProduct) isSealed() bool {
	if p.Drug == nil || p.Drug.Proof == nil || !idOf(p.Drug.Proof.Event).Valid || utf8.RuneCountInString(p.Drug.Proof.Content) > longestText {
		return false
	}
	var of classText
	return says([]byte(p.Drug.Proof.Content), &of) && reflect.DeepEqual(of, classText{p.ID, p.Name, p.Unit, p.Barcode, p.Drug.Class, p.Drug.By, p.Drug.At})
}

// isProven: who said the class, at that time, gave a PIN that is right for just that, on the device of r. Of one that came in a pause, that nobody could look
// at yet, or that did not come, nobody can tell, and what is found out later changes nothing, as with an approval.
func (p NewProduct) isProven(ctx context.Context, r db.Reader, at time.Time) (bool, error) {
	if p.Drug.By == nil || !p.isSealed() {
		return false, nil
	}
	event := idOf(p.Drug.Proof.Event).String()
	came, err := org.Approvals(ctx, r, r.Actor().Device, []string{event})
	it, isThere := came[event]
	hash := sha256.Sum256([]byte(p.Drug.Proof.Content))
	return isThere && !it.InPause && it.PIN == org.PINRight && it.Staff == *p.Drug.By && bytes.Equal(hash[:], it.ContentHash) && it.At.Sub(at).Abs() <= fastClock, err
}

// hasClass: somebody said the class of the product of a line, from 0.
func (b Bill) hasClass(line int) bool {
	p := b.newOf(line)
	return p != nil && p.Drug != nil
}

// linesByClassPIN are the lines, from 1, of a product with a ClassProof.
func (b Bill) linesByClassPIN() (all []int32) {
	for i := range b.Lines {
		if b.hasClass(i) && b.newOf(i).Drug.Proof != nil {
			all = append(all, int32(i+1))
		}
	}
	return all
}

// tidyProofs writes newProducts of a bill anew when any has a proof, or a name twice, which could hide one. Of a proof only what a ClassProof holds is
// left, and its content only when it isSealed. Where no product can be read nothing of a proof is left. isOther: it did.
func tidyProofs(said json.RawMessage) (out json.RawMessage, isOther bool) {
	var products []map[string]json.RawMessage
	if json.Unmarshal(said, &products) != nil { // no bill can be read with it
		return withoutProofs(said)
	}
	isOther = !hasEachOnce(json.NewDecoder(bytes.NewReader(said)))
	for _, p := range products {
		for name, drug := range p {
			var fields map[string]json.RawMessage
			if !strings.EqualFold(name, "drug") || json.Unmarshal(drug, &fields) != nil { // as json.Unmarshal finds it
				tidied, hadOne := withoutProofs(drug)
				p[name], isOther = tidied, isOther || hadOne
				continue
			}
			for field, text := range fields {
				if !strings.EqualFold(field, "proof") {
					continue
				}
				var proof ClassProof
				var its NewProduct
				isWhole := says(text, &proof)
				all, _ := json.Marshal(p)
				if _ = json.Unmarshal(all, &its); its.Drug != nil { // what is wrong in it leaves the rest
					its.Drug.Proof = &proof
				}
				if !isWhole || !its.isSealed() {
					proof.Content = ""
				}
				if !idOf(proof.Event).Valid {
					proof.Event = ""
				}
				fields[field], _ = json.Marshal(proof)
				p[name], _ = json.Marshal(fields)
				isOther = true
			}
		}
	}
	if isOther {
		out, _ = json.Marshal(products) // of what was read, which cannot fail
		return out, true
	}
	return said, false
}

// withoutProofs leaves out everything that is called a proof, however deep. hadOne: there was one, or else it is said as it was.
func withoutProofs(said json.RawMessage) (out json.RawMessage, hadOne bool) {
	var its any
	d := json.NewDecoder(bytes.NewReader(said))
	d.UseNumber()
	_ = d.Decode(&its) // tidy read it before
	var clear func(its any)
	clear = func(its any) {
		switch its := its.(type) {
		case []any:
			for _, each := range its {
				clear(each)
			}
		case map[string]any:
			for name, each := range its {
				if strings.EqualFold(name, "proof") {
					delete(its, name)
					hadOne = true
					continue
				}
				clear(each)
			}
		}
	}
	if clear(its); !hadOne && hasEachOnce(json.NewDecoder(bytes.NewReader(said))) {
		return said, false
	}
	out, _ = json.Marshal(its)
	return out, true
}
