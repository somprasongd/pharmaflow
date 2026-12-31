package label

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func TestLabelsNow(t *testing.T) {
	s, d := branched(t) // product 1 with 5 mg, and 2 with 10 mg
	now := func(who db.Actor, products ...int64) string {
		t.Helper()
		all, said := asks(t, d, who, func(ctx context.Context, r db.Reader) (map[int64]InUse, error) { return Now(ctx, r, s.goods, products) }), ""
		for _, id := range slices.Sorted(maps.Keys(all)) {
			said += fmt.Sprintf("%d: %v chosen %v. ", id, slices.Sorted(maps.Keys(all[id].Texts)), all[id].Chosen)
		}
		return said
	}
	check := func(scenario, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("LBL-04/S36 %s: %s, want %s", scenario, got, want)
		}
	}
	check("no product", now(owner), "")
	check("nobody chose", now(owner, 2, 1), "1: [L1 L2 L4] chosen []. 2: [L3 L4] chosen []. ")
	if got := s.pick(t, pharm, 1, "any", "", "L4"); got != "<nil>" {
		t.Fatal(got)
	}
	exec(t, d, "update drugref.content set withdrawn_at = now(), withdrawn_reason = 'สมมติ' where code = 'L2'")
	check("one chosen and one withdrawn", now(owner, 1), "1: [L1 L4] chosen [L4]. ")
	check("the shop of another legal entity chose nothing", now(fourth, 1), "1: [L1 L4] chosen []. ")

	text := ownText("ข้อความสมมติ")
	text.Lines = append(text.Lines, labelapi.OwnLine{Field: "dose", Text: "อีกบรรทัดสมมติ", Numbers: []labelapi.OwnNumber{}})
	if err := s.write(t.Context(), pharm, true, 1, labelapi.OwnLabelWritten{DrugKey: s.page(t, pharm, 1).DrugKey, Text: text}); err != nil {
		t.Fatal(err)
	}
	check("one of the shop", now(owner, 1), "1: [L1 L4 OWN-1] chosen [L4]. ")
	its := asks(t, d, owner, func(ctx context.Context, r db.Reader) (map[int64]InUse, error) {
		return Now(ctx, r, s.goods, []int64{1})
	})
	check("its words", fmt.Sprint(its[1].Texts["OWN-1"]), "map[dose:ข้อความสมมติ อีกบรรทัดสมมติ]")
	exec(t, d, "update catalog.shop_product set suspended = true, suspended_reason = 'x' where product_id = 1")
	check("not sold", now(owner, 1, 2), "2: [L3 L4] chosen []. ")
}
