package app

import (
	"crypto/ecdh"
	"crypto/rand"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/store"
)

func seal(t *testing.T, k *ecdh.PrivateKey, b bill, staff int, pin string) *approval {
	e, err := ecdh.P256().GenerateKey(rand.Reader)
	must(t, err)
	sh, err := e.ECDH(k.PublicKey())
	must(t, err)
	g, err := sealKey(sh)
	must(t, err)
	iv := make([]byte, 12)
	rand.Read(iv)
	return &approval{staff, b64.EncodeToString(g.Seal(append(e.PublicKey().Bytes(), iv...), iv, []byte(pin), []byte(billText(b))))}
}

func TestApproval(t *testing.T) {
	a, _ := newApp(t, store.SQLite)
	d, db := mkDevice(t, a, "A"), a.db.Load()
	must(t, a.setPIN(ctx, 1, "111111", time.Now().Add(-time.Hour)))
	must(t, a.setPIN(ctx, 1, "222222", time.Now()))
	must(t, a.setPIN(ctx, 2, "333333", time.Now()))
	k, err := approvalKey(ctx, db)
	must(t, err)
	stranger, _ := ecdh.P256().GenerateKey(rand.Reader)
	rx := func(no string) bill {
		b := mkBill(no, 6, 1)
		b.Lines[0].ProductID, b.Lines[0].Price, b.Total = 5, 500, 500
		return b
	}
	first := rx("R-1")
	first.Approval = seal(t, k, first, 1, "222222")
	cases := map[string]func(b *bill){
		"ok":        func(b *bill) { b.Approval = seal(t, k, *b, 1, "222222") },
		"old-pin":   func(b *bill) { b.Approval = seal(t, k, *b, 1, "111111") },
		"wrong-pin": func(b *bill) { b.Approval = seal(t, k, *b, 1, "333333") }, // somebody else's PIN
		"missing":   func(b *bill) {},
		"forged":    func(b *bill) { b.Approval = first.Approval }, // copied from another bill
	}
	i := 1
	for want, f := range cases {
		i++
		b := rx("R-" + string(rune('0'+i)))
		f(&b)
		must(t, a.saveBill(ctx, d, b)) // never refused
		var got, review string
		must(t, db.QueryRow(ctx, "select approval,coalesce(needs_review,'') from sale where id=$1", b.ID).Scan(&got, &review))
		if got != want || (review == "") != (want == "ok") {
			t.Errorf("%s: %s %q", want, got, review)
		}
	}
	b := rx("R-9")
	b.Approval = seal(t, stranger, b, 1, "222222")
	if s, _ := checkApproval(ctx, db, b); s != "forged" {
		t.Error("other key:", s)
	}
	b = rx("R-10")
	b.Approval = seal(t, k, b, 1, "222222")
	b.Lines[0].Qty, b.Total = 100, 50000 // changed after the approval
	if s, _ := checkApproval(ctx, db, b); s != "forged" {
		t.Error("changed bill:", s)
	}
}
