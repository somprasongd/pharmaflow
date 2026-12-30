package catalog

import (
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

func namedLike(like *[]catalogapi.LikeDrug) (all string) {
	if like == nil {
		return "not compared"
	}
	for _, one := range *like {
		how, its := "like", "central"
		if one.IsEveryday {
			how = "word"
		}
		if one.IsTradeName {
			how += " trade"
		}
		if one.ProductId != nil {
			its = "own"
		}
		all += fmt.Sprintf("[%s %s|%s|%s|%s]", how, its, one.Name, text(one.Ingredient), text(one.StrengthText))
	}
	return all
}

// The names of the central data here are real, and what a shop calls its goods is made up.
func TestProductThatIsNamedLikeADrug(t *testing.T) {
	d := dbtest.NewWithCentralData(t)
	exec(t, d.Owner, people+"; "+tills)
	s := New(db.New(d.App), drugref.New(), nothingMoved)
	own := func(name, generic, strength string) details {
		one := bare(ptr("drug"))
		one.TradeName, one.GenericName, one.StrengthText = name, &generic, &strength
		return one
	}
	first := add(t, s, owner, false, own("Madeupol 250 mg", "สมมติฟอร์มิน", "250 mg"))
	second := add(t, s, owner, false, own("Madeupol", "สมมติฟอร์มิน", "500 mg"))
	nine := add(t, s, owner, false, own("Nine9lol", "Ibuprofen", "9 mg"))
	next := add(t, s, owner, false, own("Otherbranchol", "สมมติซาริน", "2 mg")) // only the shop of the other legal entity has it
	theirs := add(t, s, stranger, false, own("Farmadeup", "สมมติไกลซิน", "1 mg"))
	exec(t, d.Owner, fmt.Sprintf("insert into catalog.shop_product (shop_id, product_id) values (1, %d), (1, %d), (1, %d), (2, %d), (3, %d)", first, second, nine, next, theirs))
	const madeUp = "[like trade own|Madeupol 250 mg|สมมติฟอร์มิน|250 mg][like trade own|Madeupol|สมมติฟอร์มิน|500 mg]"
	const paracetamol, inThai = "[like central|Paracetamol|-|-]", "[like central|Paracetamol (พาราเซตามอล)|-|-]"
	const vitamin = "[word trade central|ASCORBIC ACID TABLETS (วิตามินซี)|Vitamin c|-]"
	for i, c := range []struct{ name, want string }{
		{"แผงparacetamol500เม็ด", paracetamol},
		{"ยาแก้ปวดพาราเซตามอลกล่องใหม่", inThai},
		{"PARACETAMOL  ของแถม", paracetamol},
		{"พารา-เซตามอล ๕๐๐", inThai},
		{"Ibu-profen แผงใหญ่", "[like own|Nine9lol|Ibuprofen|9 mg]"}, // in place of the central data
		{"แผงnine๙lol", "[like trade own|Nine9lol|Ibuprofen|9 mg]"},
		{"ของแถมmadeupol๒๕๐เม็ด", madeUp},
		{"Made-Upol 10 เม็ด", madeUp},
		{"กล่องสมมติฟอร์มินเล็ก", strings.ReplaceAll(madeUp, " trade", "")},
		{"ครีมวิตามินซีหน้าใส", vitamin},
		{"ซาร่าแผง", "[word trade central|SARA (ซาร่า)|Paracetamol|-]"},
		{"วิตามินซี madeupol", madeUp + vitamin},
		{"แปรงสีฟันเด็ก", ""},
		{"ผ้าก๊อซพันแผล", ""},
		{"Madeupolish ขวด", ""},
		{"Farmadeup", ""},
		{"Otherbranchol", ""},
	} {
		product, _ := sent(t, s, till(1, 1), fromTill(byte(i+1), c.name))
		got := namedLike(whatTillsSaid(t, s, owner, product.Product).LikeDrugs)
		if got != c.want {
			t.Errorf("POS-03/S63 POS-03/S73 %s: %s, want %s", c.name, got, c.want)
		}
	}
}

func TestNamedLikeADrugStopsNothing(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	id := addedAt(t, s, till(1, 1), 1, "กล่องสมมติเล็ก made-up product a", 1, codeA)
	if p := read(t, s, owner, id); len(p.cannotSell) != 0 {
		t.Errorf("POS-03/S63 it cannot be sold: %v", p.cannotSell)
	}
	if got := namedLike(whatTillsSaid(t, s, owner, id).LikeDrugs); got != "[like central|Made-up Product A|-|-]" {
		t.Errorf("POS-03/S63 %s", got)
	}
	exec(t, d.Owner, "revoke select on drugref.ingredient_alias from pharmaflow_app")
	its := whatTillsSaid(t, s, owner, id)
	if got := namedLike(its.LikeDrugs); got != "not compared" || len(its.Adds) != 1 || text(its.ToConfirm) != codeA {
		t.Errorf("POS-03/S74 %s, and the rest is %+v", got, its)
	}
	if got := confirmIt(t, s, owner, id, read(t, s, owner, id).version, ptr(codeA)); got != "<nil>" {
		t.Errorf("POS-03/S63 POS-03/S74 confirming it: %s", got)
	}
	exec(t, d.Owner, "grant select on drugref.ingredient_alias to pharmaflow_app")
	if got := change(t, s, owner, id, false, func(d *details) { d.Kind = ptr("drug") }); got != "<nil>" {
		t.Fatal(got)
	}
	if got := namedLike(whatTillsSaid(t, s, owner, id).LikeDrugs); got != "" {
		t.Errorf("POS-03/S63 it is a drug now, and is like %s", got)
	}
}
