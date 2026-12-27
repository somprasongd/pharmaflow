// Package money counts in whole satang, never through a fraction.
package money

import "math/big"

// Most is the largest number that a terminal holds exactly: Number.MAX_SAFE_INTEGER. What is more has no answer there, and
// so it has none here.
const Most = 1<<53 - 1

// Part is a × b ÷ of rounded down, and the rest that is left of it, from 0 to of. Not ok: it is more than Most. None of the
// three is below 0, and of is not 0.
func Part(a, b, of int64) (part, rest int64, ok bool) {
	whole, left := new(big.Int).Mul(big.NewInt(a), big.NewInt(b)), new(big.Int)
	whole.QuoRem(whole, big.NewInt(of), left)
	if whole.CmpAbs(big.NewInt(Most)) > 0 {
		return 0, 0, false
	}
	return whole.Int64(), left.Int64(), true
}
