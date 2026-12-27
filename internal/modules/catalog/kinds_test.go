package catalog

import (
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// What the rules of the terminal do not know has no price there, so a new kind goes into both.
func TestKindsThatTheTerminalKnows(t *testing.T) {
	const rules = "../../../packages/rules/src/price/line-price.ts" // whole, so that the gate sees that only this file is read
	code, err := os.ReadFile(rules)
	if err != nil {
		t.Fatal(err)
	}
	_, d := setup(t)
	var check string
	if err := d.Owner.QueryRow(t.Context(), "select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'catalog.product'::regclass and conname = 'product_kind_known'").Scan(&check); err != nil {
		t.Fatal(err)
	}
	list := regexp.MustCompile(`(?m)^const kinds = \[(.+)\] as const$`).FindStringSubmatch(string(code))
	if list == nil {
		t.Fatalf("POS-02/S18 no list of kinds in %s", rules)
	}
	if wrong := kindsThatDiffer(quoted(check), kinds); wrong != "" {
		t.Errorf("POS-02/S18 the kinds of a product in the database and in line_price.go differ: %s", wrong)
	}
	if wrong := kindsThatDiffer(quoted(check), quoted(list[1])); wrong != "" {
		t.Errorf("POS-02/S18 the kinds of a product in the database and in %s differ: %s", rules, wrong)
	}
}

func TestKindsThatDiffer(t *testing.T) {
	for _, c := range []struct{ database, rules, want string }{
		{"'a', 'b'", "'b', 'a'", ""},
		{"'a'::text, 'b'::text", "'a'", "only in the database: b"},
		{"'a'", "'a', 'c'", "only in the rules: c"},
		{"'a'", "'b'", "only in the database: a, only in the rules: b"},
		{"", "", "a list is empty"},
	} {
		if got := kindsThatDiffer(quoted(c.database), quoted(c.rules)); got != c.want {
			t.Errorf("POS-02/S18 %s and %s: %q, want %q", c.database, c.rules, got, c.want)
		}
	}
}

func quoted(text string) (all []string) {
	for _, one := range regexp.MustCompile(`'([^']+)'`).FindAllStringSubmatch(text, -1) {
		all = append(all, one[1])
	}
	return all
}

func kindsThatDiffer(database, rules []string) string {
	if len(database) == 0 || len(rules) == 0 {
		return "a list is empty"
	}
	var wrong []string
	only := func(where string, these, others []string) {
		for _, kind := range these {
			if !slices.Contains(others, kind) {
				wrong = append(wrong, "only in the "+where+": "+kind)
			}
		}
	}
	only("database", database, rules)
	only("rules", rules, database)
	return strings.Join(wrong, ", ")
}
