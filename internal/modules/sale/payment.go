package sale

import (
	"math/big"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
)

const (
	inCash        = "cash"
	mostPayments  = 10
	longestOfPaid = 100 // letters of a channel or a reference. The database has the same limit
	wholeBaht     = 100 // satang. Less than this can be rounded off
)

// methods are the ways to pay. The database has the same ones.
var methods = []string{inCash, "promptpay", "transfer", "card", "other"}

// paid is how a bill was paid. One from before there were Payments has only cash.
func (b Bill) paid() []Payment {
	if b.Payments == nil && b.Cash != nil {
		return []Payment{{Method: new(inCash), Amount: b.Cash.Amount, Tendered: b.Cash.Tendered, Change: b.Cash.Change}}
	}
	return b.Payments
}

// sum is what all payments make, which may be too much for an int64. Nil: the bill does not say.
func (b Bill) sum() *big.Int {
	sum, all := new(big.Int), b.paid()
	for _, p := range all {
		if p.Amount == nil {
			return nil
		}
		sum.Add(sum, big.NewInt(*p.Amount))
	}
	if len(all) == 0 {
		return nil
	}
	return sum
}

func (b Bill) isSeller(one int64) bool { return b.Seller != nil && *b.Seller == one }

func (p Payment) isCash() bool { return p.Method != nil && *p.Method == inCash }

// confirmer is who saw that the money came in. Nobody has to for cash, so whom a bill names there did not.
func (p Payment) confirmer() *int64 {
	if p.isCash() {
		return nil
	}
	return p.ConfirmedBy
}

// row is what the columns hold: null for what cannot be right.
func (p Payment) row(bill int64) saledb.AddPaymentParams {
	row := saledb.AddPaymentParams{Sale: bill, Channel: shortText(p.Channel), Reference: shortText(p.Reference), ConfirmedBy: p.confirmer()}
	if p.Method != nil && slices.Contains(methods, *p.Method) {
		row.Method = p.Method
	}
	if amount(p.Amount) >= 0 {
		row.Amount = p.Amount
	}
	if p.isCash() {
		row.Tendered, row.Change = p.Tendered, p.Change
	}
	return row
}

func shortText(s *string) *string {
	if s = text(s); s == nil || utf8.RuneCountInString(*s) > longestOfPaid {
		return nil
	}
	return s
}

// isWrong: it cannot be a payment, whoever saw it and whatever the bill comes to.
func (p Payment) isWrong() bool {
	row := p.row(0)
	return row.Method == nil || row.Channel == nil || strings.TrimSpace(*row.Channel) == "" || p.Reference != nil && row.Reference == nil ||
		amount(p.Amount) < 0 || p.isCash() && p.ConfirmedBy != nil || !p.isCash() && (p.Amount != nil && *p.Amount == 0 || p.Tendered != nil || p.Change != nil)
}

// ofPayments is what the bill says itself about how it was paid. NotPaid is not here.
func ofPayments(b Bill) (all []ask) {
	add := func(is bool, why string) { all = addTo(all, is, 0, why) }
	paid, sum, rounded := b.paid(), b.sum(), amount(b.Rounding)
	if sum != nil && b.Total != nil {
		add(sum.Cmp(new(big.Int).Add(big.NewInt(*b.Total), big.NewInt(rounded))) != 0, PaidOther)
	}
	add(len(b.Payments) > mostPayments || b.Payments != nil && b.Cash != nil || slices.ContainsFunc(b.Payments, Payment.isWrong), PaymentWrong)
	hasCash := slices.ContainsFunc(paid, func(p Payment) bool { return p.isCash() && (p.Amount == nil || *p.Amount > 0) })
	add(rounded > 0 || rounded <= -wholeBaht || rounded != 0 && (!hasCash || b.Total != nil && *b.Total <= -rounded), RoundingWrong)
	for _, p := range paid {
		add(!p.isCash() && p.confirmer() == nil, ConfirmerUnknown)
		if p.isCash() && p.Amount != nil {
			isUnknown := p.Tendered == nil || p.Change == nil
			add(isUnknown, ChangeUnknown)
			add(!isUnknown && (*p.Tendered < 0 || *p.Change < 0 || *p.Tendered-*p.Change != *p.Amount), ChangeOther)
		}
	}
	return all
}
