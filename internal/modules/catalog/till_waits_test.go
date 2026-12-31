package catalog

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// listed is what ListFromTill gives, one in a line.
func listed(t *testing.T, s *Service, who db.Actor, most int) (lines string) {
	t.Helper()
	if err := dbtest.Read(t, s.db, who, func(ctx context.Context, r db.Reader) error {
		found, err := ListFromTill(ctx, r, most)
		lines = fmt.Sprintf("%d, compared %t", found.N, found.IsCompared)
		if found.Cut > 0 {
			lines += fmt.Sprintf(", cut %d", found.Cut)
		}
		for _, one := range found.All {
			price, at := "no price", "-"
			if one.Satang != nil {
				price = fmt.Sprint(*one.Satang)
			}
			if one.At != nil {
				at = one.At.UTC().Format("2006-01-02 15:04")
			}
			lines += fmt.Sprintf("\n%s %s/%s %s|%s|%s|%s", one.Name, price, one.Unit, one.Device, text(one.By), at, one.Badge)
			if one.IsElsewhere {
				lines += "|elsewhere"
			}
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return lines
}

// Every name here is made up, and what is like a drug is like one of the shop.
func TestWhatWaitsFromTillsOneByOne(t *testing.T) {
	dbtest.Alone(t, "comparing names has 0.9 seconds")
	s, d := setup(t)
	exec(t, d.Owner, tills)
	if got := listed(t, s, owner, 20); got != "0, compared true" {
		t.Errorf("POS-03/S68 nothing waits: %s", got)
	}
	for _, name := range []string{"Madeupol", "Vitamins"} {
		one := bare(ptr("drug"))
		one.TradeName = name
		inShop(t, s, owner, add(t, s, owner, false, one))
	}
	plain := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA)
	word := addedAt(t, s, till(1, 2), 2, "ครีมvitaminsหน้าใส", 2, codeB)
	unknown, _ := sent(t, s, till(1, 1), fromTill(3, "ของสมมติ ข"))
	theirs := addedAt(t, s, till(2, 3), 4, "ของสมมติ ค", 3, "2000000000046")
	exec(t, d.Owner, fmt.Sprintf("insert into catalog.shop_product (shop_id, product_id) values (1, %d)", theirs))
	like := addedAt(t, s, till(1, 1), 5, "กล่องmadeupolใหญ่", 1, "2000000000053")
	drug := addedAt(t, s, till(1, 1), 6, "madeupol ยา", 1, "2000000000060")
	if got := change(t, s, owner, drug, false, func(d *details) { d.Kind = ptr("drug") }); got != "<nil>" { // its barcode still waits
		t.Fatal(got)
	}
	exec(t, d.Owner, fmt.Sprintf(`update catalog.till_product set created_at = now() - (10 - id) * interval '1 day';
		update catalog.till_product set created_at = now() - interval '1 year' where product_id = %d;
		insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by)
			select 1, id, k.kind, k.qty, k.satang, now() + k.after, 1 from catalog.product_unit, (values ('retail', 1, 9900, interval '0'), ('member', 1, 100, '0'), ('retail', 10, 200, '0'), ('retail', 1, 300, '1 day')) k (kind, qty, satang, after) where product_id = %d`, unknown.Product, plain))
	const by, thing = "one|สมมติ เจ้าของ|2026-12-30 17:05|", "ของสมมติ "
	first := []string{
		"กล่องmadeupolใหญ่ 2505/ชิ้น " + by + "ชื่อคล้ายยา Madeupol",
		"ครีมvitaminsหน้าใส 2502/ชิ้น two|สมมติ เภสัช|2026-12-30 17:05|มีคำที่ตรงกับชื่อการค้าของยา Vitamins",
		thing + "ข 2500/ชิ้น one|-|-|",
		thing + "ก 9900/ชิ้น " + by,
		"madeupol ยา 2506/ชิ้น " + by,
		thing + "ค no price/ชิ้น |-|-||elsewhere",
	}
	if got, want := listed(t, s, owner, 20), "6, compared true\n"+strings.Join(first, "\n"); got != want {
		t.Errorf("POS-03/S68 it says\n%s\nwant\n%s", got, want)
	}
	if got, want := listed(t, s, owner, 2), "6, compared true\n"+strings.Join(first[:2], "\n"); got != want {
		t.Errorf("POS-03/S68 the first two are\n%s", got)
	}
	if got := listed(t, s, db.Actor{Shop: 2, Staff: 3}, 20); got != "1, compared true\n"+thing+"ค 2504/ชิ้น three|สมมติ บริษัทอื่น|2026-12-30 17:05|" {
		t.Errorf("POS-03/S68 the shop that added it: %s", got)
	}
	if got := confirmIt(t, s, owner, like, read(t, s, owner, like).version, ptr("2000000000053")); got != "<nil>" {
		t.Fatal(got)
	}
	exec(t, d.Owner, fmt.Sprintf("update catalog.product_unit set name = 'ขวด' where product_id = %d; revoke select on drugref.ingredient_alias from pharmaflow_app", word))
	if got := listed(t, s, owner, 20); !strings.HasPrefix(got, "5, compared false\n"+first[2]+"\n"+first[3]+"\nครีมvitaminsหน้าใส 2502/ขวด two|สมมติ เภสัช|2026-12-30 17:05|\n") || strings.Contains(got, "ใหญ่") {
		t.Errorf("POS-03/S68 POS-03/S121 one was confirmed, and the names cannot be compared: %s", got)
	}
}

// late waits before each question that has a limit. isMore: one had more than what those before it left of 900 ms.
type late struct {
	db.Reader
	by     time.Duration
	asked  int
	isMore bool
}

func (s *late) TryWithin(ctx context.Context, most string, fn func() error) (failed, err error) {
	limit, _ := time.ParseDuration(most)
	s.isMore = s.isMore || limit > 900*time.Millisecond-time.Duration(s.asked)*s.by
	s.asked++
	time.Sleep(s.by)
	return s.Reader.TryWithin(ctx, most, fn)
}

// hurried has little time left, and never ends.
type hurried struct{ context.Context }

func (hurried) Deadline() (time.Time, bool) { return time.Now().Add(toRead / 2), true }

func TestComparingHasOneLimit(t *testing.T) {
	dbtest.Alone(t, "comparing names has 0.9 seconds")
	s, d := setup(t)
	exec(t, d.Owner, tills)
	addedAt(t, s, till(1, 1), 1, "made-up product a "+strings.Repeat("น้ำ", 60), 1, codeA) // 180 letters, and more when it is clean
	if got := listed(t, s, owner, 20); !strings.HasPrefix(got, "1, compared true, cut 1\n") || !strings.HasSuffix(got, "|ชื่อคล้ายยา Made-up Product A") {
		t.Errorf("POS-03/S121 a very long name: %s", got)
	}
	for by, most := range map[time.Duration]int{0: 0, 400 * time.Millisecond: 3, time.Second: 1} {
		if err := dbtest.Read(t, s.db, owner, func(ctx context.Context, r db.Reader) error {
			slow := &late{Reader: r, by: by}
			if by == 0 {
				ctx = hurried{ctx}
			}
			got, err := ListFromTill(ctx, slow, 20)
			if got.N != 1 || len(got.All) != 1 || got.IsCompared || slow.asked > most || slow.isMore {
				t.Errorf("POS-03/S121 each question comes %v late: %+v, %+v", by, got, slow)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestMoreFromTillsThanAreCompared(t *testing.T) {
	dbtest.Alone(t, "comparing names has 0.9 seconds")
	s, d := setup(t)
	one := bare(ptr("drug"))
	one.TradeName = "Madeupol"
	inShop(t, s, owner, add(t, s, owner, false, one))
	// The names of the last three that came are like that of the drug. Two of them are over what is compared.
	exec(t, d.Owner, tills+fmt.Sprintf(`; insert into catalog.product (organization_id, trade_name, kind, kind_at) select 1, case when n >= %[1]d then 'madeupol ' else 'ของสมมติ ' end || n, 'other', now() from generate_series(1, %[1]d + 2) n;
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, id, 'ชิ้น', 1, true from catalog.product where kind = 'other';
		insert into catalog.shop_product (shop_id, product_id) select 1, id from catalog.product where kind = 'other';
		insert into catalog.till_product (organization_id, product_id, from_shop, from_device, till_id, name, unit_name, price_satang, created_at)
			select 1, id, 1, 1, gen_random_uuid(), trade_name, 'ชิ้น', 100, now() + id * interval '1 second' from catalog.product where kind = 'other'`, MostCompared))
	if got, want := listed(t, s, owner, 2), fmt.Sprintf("%d, compared true\nmadeupol %d no price/ชิ้น one|-|-|ชื่อคล้ายยา Madeupol\nของสมมติ 1 no price/ชิ้น one|-|-|", MostCompared+2, MostCompared); got != want {
		t.Errorf("POS-03/S121 %s, want %s", got, want)
	}
}

func TestTraceSaysThatThePriceWasNotSeen(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	reason := func(want string) {
		t.Helper()
		if got := rows(t, d.Owner, "select distinct action || ' ' || coalesce(reason, '-') from platform.audit_log"); got != want {
			t.Errorf("POS-03/S76 the trace says %q, want %q", got, want)
		}
		exec(t, d.Owner, "truncate platform.audit_log")
	}
	unseen, seen := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA), addedAt(t, s, till(1, 1), 2, "ของสมมติ ข", 1, codeB)
	exec(t, d.Owner, "truncate platform.audit_log")
	confirm := func(id int64, in catalogapi.TillProductConfirm) {
		t.Helper()
		in.Version = read(t, s, owner, id).version
		if err := s.confirmTillProduct(t.Context(), owner, id, in); err != nil {
			t.Fatal(err)
		}
	}
	confirm(unseen, catalogapi.TillProductConfirm{})
	reason("product.looked_at ยังไม่ได้ดูราคาขาย")
	confirm(unseen, catalogapi.TillProductConfirm{Barcode: ptr(codeA), BarcodeOnly: true})
	reason("product.barcode_confirmed -")
	confirm(seen, catalogapi.TillProductConfirm{Barcode: ptr(codeB), PriceSatang: new(int64(2502))})
	reason("product.from_till_confirmed -")
}
