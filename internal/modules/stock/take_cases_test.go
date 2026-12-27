package stock

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// lotCases is test/cases/sale-lots.json, which the rules of the terminal in packages/rules have to give the same answers
// to. The file says what each field is.
type lotCases struct {
	About  []string
	Groups []struct {
		Name  string
		Lots  []lotCase
		Bills []struct {
			Name  string
			Lines []struct {
				Product  string
				Quantity int32
				Picked   []struct {
					Lot      string
					Quantity int32
				}
			}
			Want []string
		}
	}
}

type lotCase struct {
	Lot, Product           string
	ExpiresInDays          any // a whole number, or unknown
	Sellable               *int32
	Quarantined, ToDestroy int32
}

// readLotCases refuses a field that this side does not know, and one that is missing: it would be left out of the test in
// silence.
func readLotCases(file []byte) (all lotCases, err error) {
	from := json.NewDecoder(bytes.NewReader(file))
	from.DisallowUnknownFields()
	if err := from.Decode(&all); err != nil {
		return all, err
	}
	if len(all.Groups) == 0 {
		return all, errors.New("no cases")
	}
	for _, g := range all.Groups {
		for _, l := range g.Lots {
			if days, ok := l.ExpiresInDays.(float64); (!ok || days != math.Trunc(days)) && l.ExpiresInDays != "unknown" {
				return all, errors.New("nobody said when a lot expires")
			} else if l.Lot == "" || l.Product == "" || l.Sellable == nil {
				return all, errors.New("a lot without a name, a product or a quantity")
			}
		}
		if len(g.Bills) == 0 {
			return all, errors.New("no cases")
		}
		for _, b := range g.Bills {
			if len(b.Lines) == 0 || len(b.Want) != len(b.Lines) {
				return all, errors.New("a bill without lines, or without an answer for each")
			}
			for _, l := range b.Lines {
				if l.Product == "" || l.Quantity <= 0 {
					return all, errors.New("a line without a product or a quantity")
				} else if l.Picked != nil && len(l.Picked) == 0 {
					return all, errors.New("a line that names no lots")
				}
				for _, p := range l.Picked {
					if !slices.ContainsFunc(g.Lots, func(one lotCase) bool { return one.Lot == p.Lot }) || p.Quantity <= 0 {
						return all, errors.New("a line that names a lot that is not there, or no quantity")
					}
				}
			}
		}
	}
	return all, nil
}

func TestLotCasesThatTheTerminalHasToo(t *testing.T) {
	file, err := os.ReadFile("../../../test/cases/sale-lots.json") // whole, so that the gate sees that only this file is read
	if err != nil {
		t.Fatal(err)
	}
	all, err := readLotCases(file)
	if err != nil {
		t.Fatalf("POS-02/S25 %v", err)
	}
	s, pool := setup(t)
	ref := 0
	for _, g := range all.Groups {
		products, numbers, names := map[string]int64{}, map[string]int64{}, map[int64]string{}
		product := func(name string) int64 {
			if products[name] == 0 {
				var id int64
				if err := pool.QueryRow(t.Context(), "insert into catalog.product (organization_id, trade_name) values (1, $1) returning id", name).Scan(&id); err != nil {
					t.Fatal(err)
				}
				products[name] = id
			}
			return products[name]
		}
		for _, l := range g.Lots {
			var expires *string
			if days, ok := l.ExpiresInDays.(float64); ok {
				expires = day(t, pool, int(days))
			}
			ref++
			lots, err := s.receive(t, owner, in(ref, product(l.Product), *l.Sellable+l.Quarantined+l.ToDestroy, expires))
			if err != nil {
				t.Fatal(err)
			}
			numbers[l.Lot], names[lots[0].Lot] = lots[0].Lot, l.Lot
			for status, qty := range map[Status]int32{Quarantined: l.Quarantined, ToDestroy: l.ToDestroy} {
				if qty == 0 {
					continue
				}
				ref++
				if _, err := pool.Exec(t.Context(), `insert into stock.stock_movement (shop_id, lot_id, status, type, ref, reason, qty_delta)
					values (1, $1, 'sellable', 'adjust', $2, 'x', -$4::integer), (1, $1, $3, 'adjust', $2, 'x', $4)`, lots[0].Lot, fmt.Sprint("stock.made_up:", ref), status, qty); err != nil {
					t.Fatal(err)
				}
			}
		}
		for _, b := range g.Bills {
			sales := []Sale{}
			for i, l := range b.Lines {
				sale := out(i+1, product(l.Product), l.Quantity)
				for _, p := range l.Picked {
					sale.Picked = append(sale.Picked, Picked{numbers[p.Lot], p.Quantity})
				}
				sales = append(sales, sale)
			}
			if got := s.wouldTake(t, sales, names); !slices.Equal(got, b.Want) {
				t.Errorf("POS-02/S25 %s: %s: %q, want %q", g.Name, b.Name, got, b.Want)
			}
		}
	}
}

// wouldTake gives the answer to a bill in the words of the file, and takes nothing. The file is about a terminal before the
// sale, which takes nothing when a line is short. Here the sale is over, so the lines that are not short got their goods.
func (s *Service) wouldTake(t *testing.T, sales []Sale, names map[int64]string) []string {
	t.Helper()
	undo := errors.New("only asked")
	got := make([]string, len(sales))
	err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		taken, err := s.Take(ctx, tx, time.Now(), sales)
		if err != nil {
			return err
		}
		isShort := slices.ContainsFunc(taken, func(one Taken) bool { return len(one.Backorders) > 0 })
		for i, one := range taken {
			lots := []string{}
			for _, l := range one.Lots {
				lots = append(lots, fmt.Sprint(names[l.Lot], " ", l.Qty))
			}
			if isShort {
				lots = []string{"enough"}
			}
			for n, b := range one.Backorders {
				lots = append(lots[:n], fmt.Sprint("short ", b.Qty))
			}
			got[i] = strings.Join(lots, ", ")
		}
		return undo
	})
	if !errors.Is(err, undo) {
		t.Fatalf("POS-02/S25 %v", err)
	}
	return got
}

func TestLotCasesThatSayNothing(t *testing.T) {
	const lot, bill = `{"lot": "A", "product": "x", "expiresInDays": 1, "sellable": 1}`, `{"lines": [{"product": "x", "quantity": 1}], "want": ["A 1"]}`
	file := func(lot, bill string) string { return `{"groups": [{"lots": [` + lot + `], "bills": [` + bill + `]}]}` }
	if _, err := readLotCases([]byte(file(lot, bill))); err != nil {
		t.Fatalf("POS-02/S25 %v", err)
	}
	named := func(lots string) string { return file(lot, strings.Replace(bill, `1}`, `1, "picked": `+lots+`}`, 1)) }
	for _, wrong := range []string{named("[]"), named(`[{"lot": "Z", "quantity": 1}]`), named(`[{"lot": "A"}]`), "", "{", "{}", `{"groups": []}`, `{"note": ""}`, `{"groups": [{"note": ""}]}`, file(lot, ""), file(lot, `{"lines": [], "want": []}`),
		file(strings.Replace(lot, `1,`, `null,`, 1), bill), file(strings.Replace(lot, `1,`, `1.5,`, 1), bill), file(strings.Replace(lot, `"expiresInDays": 1, `, "", 1), bill), file(strings.Replace(lot, `, "sellable": 1`, "", 1), bill),
		file(strings.Replace(lot, "sellable", "sold", 1), bill), file(lot, strings.Replace(bill, "quantity", "qty", 1)), file(lot, strings.Replace(bill, `, "quantity": 1`, "", 1)), file(lot, strings.Replace(bill, `"A 1"`, "", 1))} {
		if _, err := readLotCases([]byte(wrong)); err == nil {
			t.Errorf("POS-02/S25 %s is taken for cases", wrong)
		}
	}
}
