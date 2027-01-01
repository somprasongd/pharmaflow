package catalog

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"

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
	dbtest.Alone(t, "comparing names has a limit")
	d := dbtest.NewWithCentralData(t)
	exec(t, d.Owner, people+"; "+tills)
	s := New(db.New(d.App), drugref.New(), nothingMoved)
	s.likeWithin = time.Minute // what is like what does not depend on how busy this machine is. The next test is about the limit.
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
	others := ""
	for _, name := range [][2]string{{"Made-down 10 mg"}, {"Thaione", "มดสมมติ๙เอ"}, {"Thaitwo", "สมมติ๑๒ฟอร์ต"}, {"Thaithree", "ยาสมมติน้ำดำ 5 มก."}, {"Ｗｉｄｅｕｐｏｌ"}, {"Upolmade 12 500 mg"}} {
		one := bare(ptr("drug"))
		if one.TradeName = name[0]; name[1] != "" {
			one.NameTh = &name[1]
		}
		others += fmt.Sprintf(", (1, %d)", add(t, s, owner, false, one))
	}
	exec(t, d.Owner, fmt.Sprintf("insert into catalog.shop_product (shop_id, product_id) values (1, %d), (1, %d), (1, %d), (2, %d), (3, %d)%s", first, second, nine, next, theirs, others))
	const madeUp = "[like trade own|Madeupol 250 mg|สมมติฟอร์มิน|250 mg][like trade own|Madeupol|สมมติฟอร์มิน|500 mg]"
	const paracetamol, inThai = "[like central|Paracetamol|-|-]", "[like central|Paracetamol (พาราเซตามอล)|-|-]"
	const vitamin = "[word trade central|วิตามิน ซี|Vitamin c|-]"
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
		{"Ibumed 400 แผง", "[like trade central|IBUMED 400 (ไอบูเมด 400)|Ibuprofen|400 mg]"},
		{"vitamin b12 เม็ด", "[word central|vitamin b12|Cyanocobalamin|-]"},
		{"น้ำมันยูคาลิปตัส ขวด", "[like central|Eucalyptus oil (น้ำมันยูคาลิปตัส)|-|-]"},
		{"ยาน้ำไพราคอน", "[like trade central|PYRACON LIQUID (ยาน้ำไพราคอน)|Paracetamol|0.12 g/5 mL]"},
		{"ＰＡＲＡＣＥＴＡＭＯＬ แผง", paracetamol},
		{"timomac ขวด", "[like trade central|TIMO-MAC|Timolol|0.5 %]"},
		{"Atorvastatin calcium 20 mg แผง", "[like central|atorvastatin calcium|Atorvastatin|-]"},
		{"Dexa injection แผง", "[like trade central|DEXA INJECTION (เด็กซ่า ชนิดฉีด)|Dexamethasone|-]"},
		{"Ampi-500 capsules แผง", "[like trade central|AMPI-500 CAPSULES (แอมพิ-500 แคปซูล)|Ampicillin|500 mg]"},
		{"เมเฟค 500 แผง", "[like trade central|MEFEC 500 (เมเฟค 500)|Mefenamic acid|500 mg]"},
		{"MOXI-250", "[like trade central|MOXI-250 (ม็อกซี่-250)|Amoxicillin|250 mg]"},
		{"calcium carbonate tablets", "[word trade central|CALCIUM CARBONATE TABLETS (แคลเซียม คาร์บอเนต ชนิดเม็ด)|Calcium carbonate|1000 mg]"},
		{"Omeprazole magnesium", "[like central|omeprazole magnesium|Omeprazole|-]"},
		{"Zinc oxide ผง", "[word central|Zinc oxide|-|-]"},
		{"Lispril แผง", "[like trade central|LISPRIL|Lisinopril|-]"},
		{"Lispril 10 mg แผง", "[like trade central|LISPRIL 10 MG (ลิสพริล 10 มก.)|Lisinopril|10 mg]"},
		{"ลิสพริล แผง", "[like trade central|ลิสพริล|Lisinopril|-]"},
		{"Partamol แผง", "[like trade central|PARTAMOL|Paracetamol|-]"},
		{"madedown แผง", "[like trade own|Made-down 10 mg|-|-]"},
		{"มดสมมติ๙เอ แผง", "[like trade own|Thaione|-|-]"},
		{"กล่อง สมมติ12ฟอร์ต", "[like trade own|Thaitwo|-|-]"},
		{"ยาสมมตินํ้าดำ แผง", "[like trade own|Thaithree|-|-]"},
		{"wideupol แผง", "[like trade own|Ｗｉｄｅｕｐｏｌ|-|-]"},
		{"upolmade-12 แผง", "[like trade own|Upolmade 12 500 mg|-|-]"},
		{"Zinc injection แผง", "[like central|Zinc|-|-]"}, // POS-03/S120, as the next two
		{"วิตามินซีฉีด", strings.ReplaceAll(vitamin, "word", "like")},
		{"ซาร่าแผง ฉีด", "[like trade central|SARA (ซาร่า)|Paracetamol|-]"},
		{"แปรงสีฟันเด็ก", ""},
		{"ผ้าก๊อซพันแผล", ""},
		{"Madeupolish ขวด", ""},
		{"Farmadeup", ""},
		{"Otherbranchol", ""},
	} {
		product, _ := sent(t, s, till(1, 1), fromTill(byte(i+1), c.name))
		got := namedLike(whatTillsSaid(t, s, owner, product.Product).LikeDrugs)
		if got != c.want {
			t.Errorf("POS-03/S63 POS-03/S73 POS-03/S120 %s: %s, want %s", c.name, got, c.want)
		}
	}
}

// Every name of the central data is found when it is the name of a product, and with a word after it. In less than three
// letters, or four in Thai, there is no name.
func TestEveryCentralNameIsFound(t *testing.T) {
	d := dbtest.NewWithCentralData(t)
	exec(t, d.Owner, people)
	s := New(db.New(d.App), drugref.New(), nothingMoved)
	rows, _ := d.Owner.Query(t.Context(), `select distinct n from drugref.item i join drugref.item_revision v on v.id = i.current_revision_id, unnest(array[v.trade_name, v.name_th, v.generic_name]) n where i.kind = 'drug' and n is not null
		union select n from drugref.ingredient, unnest(array[name_en, name_th]) n where n is not null union select alias from drugref.ingredient_alias`)
	names, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil || len(names) < 20000 {
		t.Fatalf("%d names: %v", len(names), err)
	}
	var short, brief, everyday atomic.Int32
	var all sync.WaitGroup
	for some := range slices.Chunk(names, len(names)/8+1) {
		all.Go(func() {
			if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
				clean, err := s.drugs.CleanNames(ctx, r, some)
				if err != nil {
					return err
				}
				within := ""
				for _, name := range clean {
					within += drugref.Key(name.Clean) + "\n"
				}
				central, err := s.drugs.FindNames(ctx, r, within)
				if err != nil {
					return err
				}
				found, called := map[string][]catalogapi.LikeDrug{}, []string{}
				for _, one := range central {
					found[one.Key], called = []catalogapi.LikeDrug{{Name: one.Name}}, append(called, one.Name)
				}
				its, err := s.drugs.CleanNames(ctx, r, called)
				keys := map[string]string{}
				for i, name := range its {
					keys[called[i]] = drugref.Key(name.Clean)
				}
				for i, name := range clean {
					key := drugref.Key(name.Clean)
					if n := len([]rune(key)); n < 3 || n < 4 && strings.ContainsFunc(key, func(c rune) bool { return unicode.Is(unicode.Thai, c) }) {
						short.Add(1)
						continue
					}
					if drugref.IsEveryday(name.Clean, name.Clean) {
						if n := len([]rune(name.Clean)); n < 5 || n < 6 && strings.ContainsFunc(name.Clean, func(c rune) bool { return unicode.Is(unicode.Thai, c) }) {
							brief.Add(1)
						} else {
							everyday.Add(1)
						}
					}
					for _, product := range []string{name.Clean, name.Clean + " แผง"} {
						if !slices.ContainsFunc(nearest([]string{product}, found), func(o catalogapi.LikeDrug) bool { return strings.Contains(keys[o.Name], key) }) {
							t.Errorf("POS-03/S63 %q of %q is like %v", product, some[i], nearest([]string{product}, found))
						}
					}
				}
				return err
			}); err != nil {
				t.Error(err)
			}
		})
	}
	all.Wait()
	// The mild words are for a whole name of less than five letters, or six in Thai, and for one with an everyday word and no other
	// of four letters, and not for an injection (POS-03/S120). Also a new release of the central data changes how many: look at which, and correct the numbers here.
	if got := [2]int32{brief.Load(), everyday.Load()}; got != [2]int32{329, 220} {
		t.Errorf("POS-03/S73 %d short names and %d of everyday words get the mild words", got[0], got[1])
	}
	if t.Logf("%d names, and %d of them are too short", len(names), short.Load()); short.Load() > 20 {
		t.Errorf("POS-03/S63 %d names are too short to be found", short.Load())
	}
}

func TestNamedLikeADrugStopsNothing(t *testing.T) {
	dbtest.Alone(t, "comparing names has 2 seconds")
	s, d := setup(t)
	most := s.likeWithin
	s.likeWithin = time.Minute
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
	other, err := d.Owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Exec(t.Context(), "lock table drugref.ingredient_alias"); err != nil {
		t.Fatal(err)
	}
	if most != 2*time.Second {
		t.Errorf("POS-03/S74 comparing may take %v", most)
	}
	s.likeWithin = most
	began := time.Now()
	if got := namedLike(whatTillsSaid(t, s, owner, id).LikeDrugs); got != "not compared" || time.Since(began) > 8*time.Second {
		t.Errorf("POS-03/S74 when it takes too long: %s after %v", got, time.Since(began))
	}
	if err := other.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	s.likeWithin = time.Minute
	exec(t, d.Owner, fmt.Sprintf("insert into drugref.ingredient (code, name_en) values ('ING-90009', 'Zinc'); update catalog.product set trade_name = 'Zinc 10 ml', name_th = 'แบบฉีด' where id = %d", id))
	if got := namedLike(whatTillsSaid(t, s, owner, id).LikeDrugs); got != "[like central|Zinc|-|-]" {
		t.Errorf("POS-03/S120 the other name says it is an injection: %s", got)
	}
	if got := change(t, s, owner, id, false, func(d *details) { d.Kind = ptr("drug") }); got != "<nil>" {
		t.Fatal(got)
	}
	if got := namedLike(whatTillsSaid(t, s, owner, id).LikeDrugs); got != "" {
		t.Errorf("POS-03/S63 it is a drug now, and is like %s", got)
	}
}
