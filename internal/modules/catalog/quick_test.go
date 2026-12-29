package catalog

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// quick saves the form of a product with its quick button on or off, or as a page of before that knows none.
func quick(s *Service, t *testing.T, who db.Actor, id int64, place *string, on *bool) string {
	t.Helper()
	p, version := read(t, s, who, id), int32(0)
	if p.shop != nil {
		version = p.shop.Version
	}
	return said(s.saveInShop(t.Context(), who, id, catalogapi.ProductInShopSave{Version: version, BaseUnit: p.details.BaseUnit, StoragePlace: place, IsQuick: on}))
}

const quickOnes = "select concat_ws(' ', shop_id, product_id) from catalog.shop_product where is_quick order by shop_id, product_id"

func TestQuickButton(t *testing.T) {
	s, d := setup(t)
	a, b := add(t, s, owner, false, named("Made-up A")), add(t, s, owner, false, named("Made-up B"))
	try := func(scenario, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("%s got %s, want %s", scenario, got, want)
		}
	}
	for _, id := range []int64{a, b} {
		inShop(t, s, branch, id)
	}
	try("PRD-01/S136 with the first sale here", quick(s, t, owner, a, nil, new(true)), "<nil>")
	inShop(t, s, owner, b)
	try("PRD-01/S136 the other shop and the other product stay", rows(t, d.Owner, quickOnes), "1 1")
	try("PRD-01/S136 a page of before", quick(s, t, owner, a, ptr("A-2"), nil), "<nil>")
	now := read(t, s, owner, a).shop
	try("PRD-01/S136 it stays", fmt.Sprintf("%t %s %d", now.IsQuick, *now.StoragePlace, now.Version), "true A-2 2")
	try("PRD-01/S136 sent again", quick(s, t, owner, a, ptr("A-2"), new(true)), "<nil>")
	try("PRD-01/S136 nothing was written", fmt.Sprint(read(t, s, owner, a).shop.Version), "2")
	try("PRD-01/S136 the other shop", fmt.Sprint(read(t, s, branch, a).shop.IsQuick), "false")
	try("PRD-01/S136 off", quick(s, t, owner, a, ptr("A-2"), new(false)), "<nil>")
	try("PRD-01/S136 none is left", rows(t, d.Owner, quickOnes), "")
	try("PRD-01/S136 the trace", rows(t, d.Owner, `select concat_ws(' ', staff_id, action, before ->> 'is_quick', after ->> 'is_quick') from platform.audit_log
		where entity = 'catalog.shop_product' and shop_id = 1 and entity_id = (select min(entity_id) from platform.audit_log where entity = 'catalog.shop_product' and shop_id = 1) order by id`),
		"1 product.put_in_shop true\n1 product.shop_changed\n1 product.shop_changed true false")

	exec(t, d.Owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'edit-products', false)")
	try("PRD-01/S140 the right is gone", quick(s, t, owner, a, ptr("A-2"), new(true)), "forbidden")
	try("PRD-01/S140 nothing is saved", rows(t, d.Owner, quickOnes), "")
}

func TestAllQuickButtons(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, `insert into catalog.product (organization_id, trade_name, strength_text) select 1, 'Made-up ' || lpad(n::text, 2, '0'), n || ' mg' from generate_series(1, 27) n;
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, id, 'ชิ้น', 1, true from catalog.product;
		insert into catalog.shop_product (shop_id, product_id, is_quick) select 1, id, id <= 23 from catalog.product where id <= 26;
		insert into catalog.shop_product (shop_id, product_id) values (2, 25)`)

	// The last place, and two who want it at the same time.
	save := func(id int64) error {
		return s.saveInShop(context.WithoutCancel(t.Context()), owner, id, catalogapi.ProductInShopSave{Version: 1, BaseUnit: "ชิ้น", IsQuick: new(true)})
	}
	if got := said(meanwhile(t, d.Owner, "select pg_advisory_xact_lock(hashtextextended('catalog.quick', 1)); update catalog.shop_product set is_quick = true, version = 2 where shop_id = 1 and product_id = 24", func() error { return save(25) })); got != "invalid isQuick" {
		t.Errorf("PRD-01/S138 the last place was taken meanwhile: %s", got)
	}

	if got := suspend(s, t, owner, 2, 1, true, "สมมติ"); got != "<nil>" {
		t.Fatal(got)
	}
	err := save(25)
	if said(err) != "invalid isQuick" {
		t.Fatalf("PRD-01/S137 one more than there is room for: %v", err)
	}
	refused, _ := errors.AsType[*problem.Problem](err)
	why := refused.Fields[0].Message
	for n := 1; n <= 24; n++ {
		if name := fmt.Sprintf("Made-up %02d %d mg", n, n); !strings.Contains(why, name) {
			t.Errorf("PRD-01/S137 %s is not named in %s", name, why)
		}
	}
	if strings.Count(why, "(ระงับขาย)") != 1 || !strings.Contains(why, "Made-up 02 2 mg (ระงับขาย)") || strings.Contains(why, "Made-up 25") {
		t.Errorf("PRD-01/S139 the suspended one: %s", why)
	}
	for _, step := range []struct{ scenario, got, want string }{
		{"PRD-01/S137 nothing was saved", fmt.Sprint(read(t, s, owner, 25).shop.Version), "1"},
		{"PRD-01/S137 with the first sale here", quick(s, t, owner, 27, nil, new(true)), "invalid isQuick"},
		{"PRD-01/S137 it is not sold here then", fmt.Sprint(read(t, s, owner, 27).shop == nil), "true"},
		{"PRD-01/S137 one that has its button", quick(s, t, owner, 3, ptr("A-2"), new(true)), "<nil>"},
		{"PRD-01/S137 another shop", quick(s, t, branch, 25, nil, new(true)), "<nil>"},
		{"PRD-01/S139 sold again", suspend(s, t, owner, 2, 2, false, "สมมติ"), "<nil>"},
		{"PRD-01/S137 one goes", quick(s, t, owner, 2, nil, new(false)), "<nil>"},
		{"PRD-01/S137 there is room", quick(s, t, owner, 25, nil, new(true)), "<nil>"},
		{"PRD-01/S137 for one", quick(s, t, owner, 26, nil, new(true)), "invalid isQuick"},
	} {
		if step.got != step.want {
			t.Errorf("%s: %s, want %s", step.scenario, step.got, step.want)
		}
	}
}

func TestPictureOnAReceipt(t *testing.T) {
	p := withSenders(t)
	a, b := add(t, p.Service, owner, false, named("Made-up A")), add(t, p.Service, owner, false, named("Made-up B"))
	taken := p.waits(t, receiver, a, 1)
	if got := p.decide(t, owner, a, true, taken, 0, 1); got != "<nil>" {
		t.Fatal(got)
	}
	p.waits(t, receiver, b, 2)
	got, err := p.toReceive(t.Context(), receiver, fmt.Sprint(a, ",", b))
	if err != nil || len(got) != 2 || got[0].PictureId == nil || *got[0].PictureId != taken || got[1].PictureId != nil {
		t.Errorf("PRD-01/S142 the one that has a picture and the one of which one waits: %+v %v", got, err)
	}
	onDevice := func(who db.Actor) (pictures []int64) { // 0: none
		t.Helper()
		if err := p.db.Read(t.Context(), who, func(ctx context.Context, r db.Reader) error {
			all, err := AllForDevice(ctx, r, time.Now())
			for _, one := range all {
				pictures = append(pictures, *cmp.Or(one.Picture, new(int64)))
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return pictures
	}
	try := func(scenario string, want ...int64) {
		t.Helper()
		if here := onDevice(owner); !slices.Equal(here, want) {
			t.Errorf("%s: %v, want %v", scenario, here, want)
		}
	}
	try("OFF-01/S400 one has a picture, and of the other one waits", taken, 0)
	if got := change(t, p.Service, owner, a, false, func(d *details) { d.StrengthText = ptr("made-up 2") }); got != "<nil>" {
		t.Fatal(got)
	}
	try("OFF-01/S404 another strength", 0, 0)
	if got := said(p.keepPicture(t.Context(), owner, a, taken, read(t, p.Service, owner, a).version)); got != "<nil>" {
		t.Fatal(got)
	}
	try("OFF-01/S404 somebody says that it still fits", taken, 0)
}

// A bill that was sold without the net before the change comes in after it. What the device gets of it is in sale/set_pictures_test.go.
func TestButtonAndPictureSayNothingOfASale(t *testing.T) {
	p := withSenders(t)
	a := add(t, p.Service, owner, false, named("Made-up A"))
	inShop(t, p.Service, owner, a)
	exec(t, p.owner, "update catalog.shop_product set created_at = '2026-01-01Z', updated_at = '2026-01-01Z'; update catalog.product set updated_at = '2026-01-01Z'")
	taken := p.waits(t, receiver, a, 1)
	const unit = 1 // the only one
	sold := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)
	for _, step := range []struct {
		scenario string
		do       func() string
		want     string // whether the product and what the shop does with it changed since the sale, and the version of the latter
	}{
		{"PRD-01/S143 a picture", func() string { return p.decide(t, owner, a, true, taken, 0, 1) }, "false false 1"},
		{"PRD-01/S143 its button on", func() string { return quick(p.Service, t, owner, a, nil, new(true)) }, "false false 2"},
		{"PRD-01/S143 and off", func() string { return quick(p.Service, t, owner, a, nil, new(false)) }, "false false 3"},
		{"PRD-01/S143 the place too", func() string { return quick(p.Service, t, owner, a, ptr("A-2"), new(true)) }, "false true 4"},
	} {
		if got := step.do(); got != "<nil>" {
			t.Fatal(step.scenario, got)
		}
		if err := p.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
			units, err := UnitsToPrice(ctx, r, sold, []int64{unit})
			if got := fmt.Sprint(units[unit].IsChanged, units[unit].IsShopChanged, read(t, p.Service, owner, a).shop.Version); got != step.want {
				t.Errorf("%s: %s, want %s", step.scenario, got, step.want)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
}
