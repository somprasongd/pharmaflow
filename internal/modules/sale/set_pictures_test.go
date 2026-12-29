package sale

import (
	"fmt"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// Product 3 has a picture and one that waits, 4 only one that waits, and 1 one that somebody declined. The quick buttons are 3 and 5 of
// shop 1, which has suspended 5, and 1 of shop 2.
const pictures = `insert into platform.file_object (organization_id, kind, storage_key, mime, size) select 1, 'product_picture', repeat(n::text, 64), 'image/png', 1 from generate_series(1, 5) n;
	update catalog.product set picture_file_id = (select id from platform.file_object where storage_key = repeat('1', 64)) where id = 3;
	insert into catalog.sent_picture (organization_id, product_id, file_id, event_id, from_shop, outcome, ended_at, ended_by, created_by)
		select 1, p.product, f.id, gen_random_uuid(), 1, p.outcome, case when p.outcome is not null then now() end, case when p.outcome is not null then 1 end, 1
		from (values (3, '2', null), (4, '3', null), (1, '4', 'declined')) p (product, key, outcome) join platform.file_object f on f.storage_key = repeat(p.key, 64);
	update catalog.shop_product set is_quick = true where (shop_id, product_id) in ((1, 3), (1, 5), (2, 1))`

// shown is of each product with a picture or a quick button what the set says about both.
func shown(settings saleapi.SettingsInSet, products []saleapi.ProductInSet) string {
	text := fmt.Sprint(settings.ShowPictures)
	for _, p := range products {
		if p.PictureId != nil {
			text += fmt.Sprintf(" %d:picture %d", p.Id, *p.PictureId)
		}
		if p.IsQuick != nil {
			text += fmt.Sprintf(" %d:quick %t", p.Id, *p.IsQuick)
		}
	}
	return text
}

func TestPicturesInTheSet(t *testing.T) {
	s := stocked(t)
	there := till
	there.Shop, there.Device = 2, 3
	before := s.set(t, till)
	equal(t, "OFF-01/S400 no picture and no button", shown(before.Settings, before.Products), "true")
	if err := dbtest.Exec(t, s.pool, pictures); err != nil {
		t.Fatal(err)
	}
	kept := s.set(t, till)
	equal(t, "OFF-01/S400 this shop", shown(kept.Settings, kept.Products), "true 3:picture 1 3:quick true 5:quick true")
	other := s.set(t, there)
	equal(t, "OFF-01/S400 another shop", shown(other.Settings, other.Products), "true 1:quick true 3:picture 1")
	c := s.changed(t, till, keptOf(before))
	equal(t, "OFF-01/S401 only what has another picture or button", what(c), "[3 5] [1 2 3] []")

	for _, step := range []struct{ scenario, sql, changed, all string }{
		{"OFF-01/S401 one more waits", "update catalog.sent_picture set outcome = 'replaced', ended_at = now(), ended_by = 1 where product_id = 4; insert into catalog.sent_picture (organization_id, product_id, file_id, event_id, from_shop, created_by) values (1, 4, 5, gen_random_uuid(), 1, 1)",
			"[] [] []", "true 3:picture 1 3:quick true 5:quick true"},
		{"OFF-01/S401 one is taken", "update catalog.product set picture_file_id = 5 where id = 4", "[4] [] []", "true 3:picture 1 3:quick true 4:picture 5 5:quick true"},
		{"OFF-01/S401 another picture", "update catalog.product set picture_file_id = 2 where id = 3", "[3] [1 2 3] []", "true 3:picture 2 3:quick true 4:picture 5 5:quick true"},
		{"OFF-01/S401 another button", "update catalog.shop_product set is_quick = product_id = 4 where shop_id = 1 and product_id in (4, 5)", "[4 5] [] []", "true 3:picture 2 3:quick true 4:picture 5 4:quick true"},
		{"OFF-01/S401 a button of another shop", "update catalog.shop_product set is_quick = true where shop_id = 2", "[] [] []", "true 3:picture 2 3:quick true 4:picture 5 4:quick true"},
		{"OFF-01/S402 no pictures", "insert into org.shop_setting (shop_id, key, value) values (1, 'show_pictures', 'off')", "[3 4] [1 2 3] []", "false 3:quick true 4:quick true"},
		{"OFF-01/S402 pictures again", "update org.shop_setting set value = 'on' where key = 'show_pictures'", "[3 4] [1 2 3] []", "true 3:picture 2 3:quick true 4:picture 5 4:quick true"},
		{"OFF-01/S402 another shop shows none", "insert into org.shop_setting (shop_id, key, value) values (2, 'show_pictures', 'off')", "[] [] []", "true 3:picture 2 3:quick true 4:picture 5 4:quick true"},
		{"OFF-01/S404 its name changed since", "update catalog.product set picture_to_check = true where id = 4", "[4] [] []", "true 3:picture 2 3:quick true 4:quick true"},
		{"OFF-01/S404 it still fits", "update catalog.product set picture_to_check = false where id = 4", "[4] [] []", "true 3:picture 2 3:quick true 4:picture 5 4:quick true"},
		{"OFF-01/S401 the picture goes", "update catalog.product set picture_file_id = null where id = 3", "[3] [1 2 3] []", "true 3:quick true 4:picture 5 4:quick true"},
	} {
		if err := dbtest.Exec(t, s.pool, step.sql); err != nil {
			t.Fatal(step.scenario, err)
		}
		c := s.changed(t, till, keptOf(kept))
		equal(t, step.scenario, what(c), step.changed)
		next := put(kept, c)
		kept = s.set(t, till)
		same(t, step.scenario, next, kept)
		equal(t, step.scenario, shown(kept.Settings, kept.Products), step.all)
	}
	other = s.set(t, there)
	equal(t, "OFF-01/S402 the shop that shows none", shown(other.Settings, other.Products), "false 1:quick true 3:quick true")
}
