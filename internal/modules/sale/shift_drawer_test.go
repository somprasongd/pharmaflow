package sale

import (
	"fmt"
	"math/rand/v2"
	"slices"
	"testing"
)

// A device that says all that it has to, and a drawer that has what it should, or 70 less from some time on. What the server makes of it is that or nothing, whatever the order.
// A shift that somebody closed before the outcome of a return was known is over by that return, as PAY-03/S150 has it. Nobody says what is in the drawer at first while its money is there (BIL-03/S54).
func TestADrawerThatLacksNothing(t *testing.T) {
	known := 0
	for seed := range 10 {
		s, r, isStolen, isGone := setupCuts(t, setupReturns(t)), rand.New(rand.NewPCG(uint64(seed), 1)), seed >= 7, false
		seq, drawer, shift, isOpen, isKnown, waits, unknown, over, story := 0, 50000, 0, false, false, []int{}, []int{}, map[int][]int{}, ""
		does := func(kind, more string) {
			story += fmt.Sprintf(" %d:%s", shift, kind)
			s.goes(t, ofShift(shift, seq, kind, more))
		}
		counts := func(isClosing bool) {
			more, ids := fmt.Sprintf(`,"amountSatang":%d`, drawer), []string{}
			for _, n := range unknown {
				ids = append(ids, event(n))
			}
			named := `,"unknownReturns":` + body(ids)
			switch {
			case len(waits) > 0:
				story += fmt.Sprintf(" %d:settle:%t", shift, isClosing)
				s.goes(t, settles(shift, seq, drawer, fmt.Sprintf(`,"isClosing":%t`, isClosing)+named, waits...))
			case isClosing:
				does("close", more)
				over[shift] = slices.Clone(unknown)
			default:
				does("count", more+map[bool]string{false: named}[isKnown])
			}
			isOpen, isKnown, waits = !isClosing, true, nil
		}
		given := []int{}
		off := func() (sum int64) {
			page := s.shiftsFor(t, true, ofAugust).Shifts
			for i, one := range page {
				if one.Cash.DifferenceSatang != nil {
					its := *one.Cash.DifferenceSatang
					for _, n := range over[len(page)-i] {
						its -= 1000 * oneIf(slices.Contains(given, n))
					}
					if sum, known = sum+its, known+1; its != 0 && !isStolen {
						t.Fatalf("PAY-08/S70 seed %d:%s: shift %d is off by %d", seed, story, len(page)-i, its)
					}
				}
			}
			return sum
		}
		for seq = 1; seq < 45 || isOpen || len(unknown) > 0; seq++ {
			for len(unknown) > 0 && (r.IntN(5) == 0 || !isOpen && isStolen || seq > 44) {
				n := unknown[0]
				if unknown = unknown[1:]; r.IntN(3) == 0 {
					s.goes(t, ofShift(shift, n, "unused", ""))
					continue
				}
				back := giving(byte(n), 1)
				back.event = n
				s.comesBack(t, back)
				drawer, given, story = drawer-1000, append(given, n), story+fmt.Sprint(" given:", n)
			}
			switch what := r.IntN(10); {
			case !isOpen && seq < 45:
				shift, isOpen, isKnown = shift+1, true, len(unknown) == 0 && (isStolen || r.IntN(2) == 0)
				does("open", map[bool]string{true: fmt.Sprintf(`,"amountSatang":%d`, drawer)}[isKnown])
			case what > 7 || seq > 44:
				counts(seq > 44 || r.IntN(2) == 0)
				if off(); isStolen && seq > 44 && off() != -70 {
					t.Errorf("PAY-08/S70 seed %d:%s: 70 are gone, and it says %d", seed, story, off())
				}
			case what < 3:
				s.goes(t, forCash(seq, 1200))
				drawer += 1200
			case what < 6:
				unknown, story = append(unknown, seq), story+fmt.Sprint(" return:", seq)
			default:
				s.goes(t, cut(shift, shift+1, seq))
				waits, shift, isKnown, story = append(waits, shift), shift+1, false, story+" cut"
			}
			if isStolen && isOpen && !isGone && seq > 19 {
				drawer, isGone = drawer-70, true
			}
		}
	}
	if known < 200 {
		t.Errorf("only %d differences were known", known)
	}
}
