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
)

// steps are what a shop can round cash down to, in satang. The database has the same ones, and packages/rules/src/price/round-cash.ts.
var steps = []int64{25, 50, 100}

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

// isRoundedTo: the bill is not rounded, or its cash is what roundCash of packages/rules gives when a shop rounds to step. When it does
// not say how much came in cash, only how much was rounded off counts. test/cases/cash-rounding.json holds for both.
func (b Bill) isRoundedTo(step int64) bool {
	rounded, cash, isKnown := amount(b.Rounding), new(big.Int), true
	if rounded == 0 {
		return true
	}
	hasCash := false
	for _, p := range b.paid() {
		if p.isCash() {
			cash.Add(cash, big.NewInt(amount(p.Amount)))
			hasCash, isKnown = true, isKnown && p.Amount != nil
		}
	}
	return hasCash && rounded < 0 && rounded > -step && (b.Total == nil || *b.Total > -rounded) &&
		(!isKnown || cash.Sign() > 0 && new(big.Int).Rem(cash, big.NewInt(step)).Sign() == 0)
}

// canBeRounded: some shop could have rounded it so.
func (b Bill) canBeRounded() bool { return slices.ContainsFunc(steps, b.isRoundedTo) }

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
	paid, sum := b.paid(), b.sum()
	if sum != nil && b.Total != nil {
		add(sum.Cmp(new(big.Int).Add(big.NewInt(*b.Total), big.NewInt(amount(b.Rounding)))) != 0, PaidOther)
	}
	add(len(b.Payments) > mostPayments || b.Payments != nil && b.Cash != nil || slices.ContainsFunc(b.Payments, Payment.isWrong), PaymentWrong)
	add(!b.canBeRounded(), RoundingWrong)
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
