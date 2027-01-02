package sale

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// The prescription of a bill (test/scenarios/POS-07.md, from S51 on). A device sends it next to the bill, in prescription, and it names a patient: it is taken out before anything
// reads or keeps the bill, and stays in sale.sale_prescription. No device sends one yet. What the server makes of it is in prescribed.go.

const (
	mostPrescription  = 32 << 10 // bytes
	mostPrescriptions = 10       // of a bill that are not the same
)

var (
	// prescriptionNames are those of its fields that a bill never has, and its own, which is the first.
	prescriptionNames = []string{"prescription", "patientName", "patientYears", "patientMonths", "patientAddress", "prescriberName", "prescriberProfession", "prescriberPlace", "prescriptionNo", "salt"}
	prescriptionField = fieldOf(prescriptionNames)
	professions       = []string{"physician", "dentist", "veterinarian"} // as the database has them
)

// prescription is one that came. Without Lines it could not be read, and has nothing. Nil in it: not known.
type prescription struct {
	Lines          []int32 `json:"lines"` // of the bill, from 1, that it is for
	PatientName    *string `json:"patientName"`
	PatientYears   *int32  `json:"patientYears"`
	PatientMonths  *int32  `json:"patientMonths"`
	PatientAddress *string `json:"patientAddress"`
	PrescriberName *string `json:"prescriberName"`
	Profession     *string `json:"prescriberProfession"`
	Place          *string `json:"prescriberPlace"`
	No             *string `json:"prescriptionNo"`
	Salt           *string `json:"salt,omitzero"` // what its seal was made with. Nil: it came without one, so nobody can tell whether it is the one of the bill
}

// fieldOf finds where one of names is a field in what is no JSON, or in a text that has JSON in it, also when its letters are written as \u0070.
func fieldOf(names []string) *regexp.Regexp {
	all := make([]string, len(names))
	for i, name := range names {
		for _, letter := range name {
			all[i] += fmt.Sprintf(`(?:%c|\\+u00(?:%02x|%02x))`, letter, strings.ToLower(string(letter))[0], strings.ToUpper(string(letter))[0])
		}
	}
	return regexp.MustCompile(`(?i)"(?:` + strings.Join(all, "|") + `)\\*"\s*:`)
}

// takePrescription gives a body without the prescription, wherever it is in it, and what that says. Nil: there was none. Of a body that is no JSON only what is before it is left, as nobody can tell where it ends.
func takePrescription(body []byte) (bill []byte, p *prescription) {
	if !json.Valid(body) {
		if at := prescriptionField.FindIndex(body); at != nil {
			return body[:at[0]], &prescription{}
		}
		return body, nil
	}
	t := taker{from: body, d: json.NewDecoder(bytes.NewReader(body))}
	t.d.UseNumber()
	t.value(true)
	switch {
	case !t.isTaken:
		return body, nil
	case t.isMisplaced || len(t.said) > 1:
		p = &prescription{}
	case len(t.said) == 1 && string(t.said[0]) != "null":
		p = readPrescription(t.said[0])
	}
	return t.out.Bytes(), p
}

// taker copies JSON, which has to be right, value by value and as it is written, without the prescription.
type taker struct {
	from                 []byte
	d                    *json.Decoder
	out                  bytes.Buffer
	said                 []json.RawMessage // in the place where it belongs
	isTaken, isMisplaced bool
}

// token gives the next one, and how it is written.
func (t *taker) token() (json.Token, []byte) {
	start := t.d.InputOffset()
	token, _ := t.d.Token()
	return token, bytes.TrimLeft(t.from[start:t.d.InputOffset()], " \t\r\n,:")
}

func (t *taker) value(isBill bool) {
	token, written := t.token()
	if text, isText := token.(string); isText {
		if at := prescriptionField.FindStringIndex(text); at != nil {
			t.isTaken, t.isMisplaced = true, true
			written, _ = json.Marshal(text[:at[0]])
		}
	}
	t.out.Write(written)
	if token != json.Delim('{') && token != json.Delim('[') {
		return
	}
	for n := 0; t.d.More(); {
		var name []byte
		if token == json.Delim('{') {
			var its json.Token
			its, name = t.token()
			if i := slices.IndexFunc(prescriptionNames, func(one string) bool { return strings.EqualFold(one, its.(string)) }); i >= 0 {
				var said json.RawMessage
				_ = t.d.Decode(&said)
				if t.isTaken = true; isBill && i == 0 {
					t.said = append(t.said, said)
				} else {
					t.isMisplaced = true
				}
				continue
			}
			name = append(slices.Clone(name), ':')
		}
		if n++; n > 1 {
			t.out.WriteByte(',')
		}
		t.out.Write(name)
		t.value(false)
	}
	_, written = t.token()
	t.out.Write(written)
}

// readPrescription leaves nothing of what it says when some of it is not right.
func readPrescription(said json.RawMessage) *prescription {
	var p prescription
	isRight := len(said) <= mostPrescription && says(said, &p) && areLines(p.Lines) && (p.Salt == nil || hex64.MatchString(*p.Salt))
	for _, one := range []struct {
		text **string
		most int
	}{{&p.PatientName, 200}, {&p.PatientAddress, 500}, {&p.PrescriberName, 200}, {&p.Profession, 200}, {&p.Place, 500}, {&p.No, 100}} { // the database has the same limits
		if *one.text = text(*one.text); *one.text != nil && strings.TrimSpace(**one.text) == "" {
			*one.text = nil
		}
		isRight = isRight && (*one.text == nil || utf8.RuneCountInString(**one.text) <= one.most)
	}
	slices.Sort(p.Lines)
	isRight = isRight && (p.Profession == nil || slices.Contains(professions, *p.Profession))
	isRight = isRight && (p.PatientYears == nil || *p.PatientYears >= 0 && *p.PatientYears <= 150) && (p.PatientMonths == nil || *p.PatientMonths >= 0 && *p.PatientMonths <= 11)
	if !isRight {
		return &prescription{}
	}
	return &p
}

// hash is what tells p from the others of its bill.
func (p prescription) hash() []byte {
	content, _ := json.Marshal(p) // of numbers and texts, which cannot fail
	sum := sha256.Sum256(content)
	return sum[:]
}

// canKeep gives what is left of p when its bill has too many already: one that nobody can read. No gate may go by what cannot be shown later. The caller holds the lock of the device.
func canKeep(ctx context.Context, tx *db.Tx, event pgtype.UUID, p *prescription) (*prescription, error) {
	if p == nil {
		return nil, nil
	}
	isFull, err := saledb.New(tx).IsFullOfPrescriptions(ctx, saledb.IsFullOfPrescriptionsParams{Most: mostPrescriptions, ContentHash: p.hash(), Shop: tx.Actor().Shop, Bill: event})
	if isFull {
		p = &prescription{}
	}
	return p, err
}

// keepPrescription writes what came with a bill, or with what is none yet. The caller holds the lock of the device. seller is as the bill says, and nobody when that is one of others.
func keepPrescription(ctx context.Context, tx *db.Tx, event pgtype.UUID, p *prescription, seller *int64, others []int64, isNew bool) error {
	if p == nil || !event.Valid { // without an event nobody could find it, and no device of ours sends that
		return nil
	}
	p, err := canKeep(ctx, tx, event, p)
	if err != nil {
		return err
	}
	if seller != nil && slices.Contains(others, *seller) {
		seller = nil
	}
	return saledb.New(tx).AddPrescription(ctx, saledb.AddPrescriptionParams{
		Bill: event, Staff: seller, ContentHash: p.hash(), Lines: p.Lines, PatientName: p.PatientName, PatientYears: p.PatientYears, PatientMonths: p.PatientMonths, PatientAddress: p.PatientAddress,
		PrescriberName: p.PrescriberName, PrescriberProfession: p.Profession, PrescriberPlace: p.Place, PrescriptionNo: p.No, SealSalt: p.Salt, IsNew: isNew, Shop: tx.Actor().Shop,
	})
}
