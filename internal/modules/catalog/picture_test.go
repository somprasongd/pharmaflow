package catalog

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

type pictures struct {
	*Service
	shelf *files.Shelf
	owner *pgxpool.Pool
}

func withPictures(t *testing.T) pictures {
	t.Helper()
	s, d := setup(t)
	return pictures{s, files.NewShelf(s.db, files.Folder(t.TempDir())), d.Owner}
}

// madeUp is a picture of nothing. Another width is another picture.
func madeUp(t *testing.T, width int) io.Reader {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewGray(image.Rect(0, 0, width, 8))); err != nil {
		t.Fatal(err)
	}
	return &b
}

func (p pictures) put(t *testing.T, who db.Actor, id, seen int64, width int) string {
	t.Helper()
	var version int32 // as the page shows it
	if err := p.owner.QueryRow(context.WithoutCancel(t.Context()), "select version from catalog.product where id = $1", id).Scan(&version); err != nil {
		t.Error(err)
	}
	_, err := p.send(t, who, id, seen, version, madeUp(t, width))
	return said(err)
}

func (p pictures) send(t *testing.T, who db.Actor, id, seen int64, version int32, picture io.Reader) (SavedPicture, error) {
	t.Helper()
	return p.ChangePicture(context.WithoutCancel(t.Context()), who, p.shelf, id, seen, version, picture)
}

func second(_ SavedPicture, err error) error { return err }

// now is the picture in the details, 0 for none, and whether somebody has to look at it.
func (p pictures) now(t *testing.T, id int64) (int64, bool) {
	t.Helper()
	one := read(t, p.Service, owner, id)
	if one.picture == nil {
		return 0, one.pictureToCheck
	}
	return *one.picture, one.pictureToCheck
}

func (p pictures) opens(t *testing.T, who db.Actor, kind files.Kind, id int64) bool {
	t.Helper()
	file, err := p.shelf.Open(t.Context(), who, kind, id)
	if err == nil {
		_ = file.Close()
	} else if !errors.Is(err, files.ErrNone) {
		t.Fatal(err)
	}
	return err == nil
}

const kept = "select count(*)::text from platform.file_object"

func TestPictureOfAProduct(t *testing.T) {
	p := withPictures(t)
	id := add(t, p.Service, owner, false, bare(ptr("food")))
	if got := p.put(t, owner, id, 0, 1); got != "<nil>" {
		t.Fatal("PRD-01/S48 the first picture:", got)
	}
	first, _ := p.now(t, id)
	if got := p.put(t, branch, id, first, 2); got != "<nil>" {
		t.Fatal("PRD-01/S48 another one, from another branch:", got)
	}
	second, _ := p.now(t, id)
	if first == 0 || second == first || p.opens(t, owner, files.ProductPicture, first) || !p.opens(t, owner, files.ProductPicture, second) || !p.opens(t, branch, files.ProductPicture, second) {
		t.Errorf("PRD-01/S48 the pictures are %d and %d", first, second)
	}
	if got := rows(t, p.owner, "select concat_ws(' ', organization_id, coalesce(legal_entity_id, 0), coalesce(shop_id, 0)) from platform.file_object where deleted_at is null"); got != "1 0 0" {
		t.Error("PRD-01/S48 the picture is of", got)
	}
	if read(t, p.Service, owner, id).version != 1 {
		t.Error("PRD-01/S48 a form that is open cannot be saved any more")
	}
	for range 2 { // again, because the first answer was lost
		if err := p.removePicture(t.Context(), branch, id, second); err != nil {
			t.Error("PRD-01/S48 taken away:", err)
		}
	}
	if n, _ := p.now(t, id); n != 0 || p.opens(t, owner, files.ProductPicture, second) {
		t.Error("PRD-01/S48 it still has the picture", n)
	}
	const want = `1 product.picture_changed insert platform.file_object 
1 product.picture_changed update catalog.product {"picture_file_id": null} {"picture_file_id": 1}
3 product.picture_changed insert platform.file_object 
3 product.picture_changed update catalog.product {"picture_file_id": 1} {"picture_file_id": 2}
3 product.picture_changed update platform.file_object {deleted_at}
3 product.picture_removed update catalog.product {"picture_file_id": 2} {"picture_file_id": null}
3 product.picture_removed update platform.file_object {deleted_at}`
	if got := rows(t, p.owner, `select concat_ws(' ', staff_id, action, change, entity, case when change = 'update' then concat_ws(' ', before, after, other_columns) else '' end)
		from platform.audit_log where action like 'product.picture%' order by id`); got != want {
		t.Errorf("PRD-01/S56 got\n%s\nwant\n%s", got, want)
	}
	if n := rows(t, p.owner, "select count(*)::text from platform.audit_log a join platform.file_object f on strpos(a::text, f.storage_key) > 0"); n != "0" {
		t.Error("PRD-01/S56 the name of a file is in the audit log")
	}
	for _, action := range []string{pictureChanged, pictureKept, pictureRemoved} {
		if Sentences[action] == "" {
			t.Error("PRD-01/S56 no sentence for", action)
		}
	}
}

func TestPictureOfAnotherGroup(t *testing.T) {
	p := withPictures(t)
	mine, theirs := add(t, p.Service, owner, false, bare(nil)), add(t, p.Service, stranger, false, bare(nil))
	if a, b := p.put(t, owner, mine, 0, 1), p.put(t, stranger, theirs, 0, 1); a != "<nil>" || b != "<nil>" { // the same picture
		t.Fatal(a, b)
	}
	picture, _ := p.now(t, mine)
	other := *read(t, p.Service, stranger, theirs).picture
	for what, got := range map[string]string{
		"sends":     p.put(t, stranger, mine, picture, 2),
		"takes":     said(p.removePicture(t.Context(), stranger, mine, picture)),
		"says kept": said(p.keepPicture(t.Context(), stranger, mine, picture, 1)),
	} {
		if got != "not_found" {
			t.Errorf("PRD-01/S49 another group %s: %s", what, got)
		}
	}
	if p.opens(t, stranger, files.ProductPicture, picture) || p.opens(t, owner, files.ProductPicture, other) {
		t.Error("PRD-01/S49 a picture of another group opens")
	}

	// Bugs that name a wrong file, with the account of the program.
	bug := func(do func(ctx context.Context, tx *db.Tx) error) error {
		return dbtest.Write(t, p.db, owner, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, pictureChanged, ""); err != nil { // or the audit log is what refuses
				return err
			}
			return do(ctx, tx)
		})
	}
	if err := bug(func(ctx context.Context, tx *db.Tx) error { return savePicture(ctx, tx, mine, 0, other, false) }); db.Violated(err) != "product_picture_of_group" {
		t.Error("PRD-01/S49 the product has a picture of another group:", err)
	}
	keep := func(who db.Actor, kind files.Kind) int64 {
		id, err := p.shelf.Add(t.Context(), who, kind, madeUp(t, 3), "file.added", "", func(context.Context, *db.Tx, int64) error { return nil })
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	for _, one := range []struct {
		who  db.Actor
		kind files.Kind
		id   int64
	}{
		{owner, files.Prescription, keep(owner, files.Prescription)}, {owner, files.Answer, keep(owner, files.Answer)}, {branch, files.Prescription, keep(branch, files.Prescription)},
		{branch, files.Logo, keep(branch, files.Logo)}, {stranger, files.ProductPicture, other},
	} {
		if err := bug(func(ctx context.Context, tx *db.Tx) error { return files.Drop(ctx, tx, one.id) }); err != nil || !p.opens(t, one.who, one.kind, one.id) {
			t.Errorf("PRD-01/S57 the %s of shop %d is gone: %v", one.kind, one.who.Shop, err)
		}
	}
}

// slowly gives a picture, and does something before the first byte: the request was let in already.
type slowly struct {
	first func()
	io.Reader
}

func (s *slowly) Read(p []byte) (int, error) {
	if s.first != nil {
		s.first()
		s.first = nil
	}
	return s.Reader.Read(p)
}

func TestTwoChangeThePicture(t *testing.T) {
	p := withPictures(t)
	id := add(t, p.Service, owner, false, bare(nil))
	if a, b := p.put(t, owner, id, 0, 1), p.put(t, owner, id, 0, 1); a != "<nil>" || b != "picture_changed" || rows(t, p.owner, kept) != "1" {
		t.Errorf("PRD-01/S51 sent again: %s, %s, %s files", a, b, rows(t, p.owner, kept))
	}
	seen, _ := p.now(t, id)
	if a, b := said(p.removePicture(t.Context(), owner, id, seen+1)), said(p.keepPicture(t.Context(), owner, id, seen+1, 1)); a != "picture_changed" || b != "picture_changed" {
		t.Errorf("PRD-01/S51 another one than the page shows: %s, %s", a, b)
	}
	var both sync.WaitGroup
	got := make([]string, 2)
	for i := range got {
		both.Go(func() { got[i] = p.put(t, []db.Actor{owner, branch}[i], id, seen, 3+i) })
	}
	both.Wait()
	if all := strings.Join(got, " "); all != "<nil> picture_changed" && all != "picture_changed <nil>" {
		t.Errorf("PRD-01/S51 two at once: %s", all)
	}
	// One comes in while the other is saved, so both had seen the right one when they began.
	seen, _ = p.now(t, id)
	late := &slowly{func() {
		if got := p.put(t, branch, id, seen, 5); got != "<nil>" {
			t.Error(got)
		}
	}, madeUp(t, 6)}
	if got := said(second(p.send(t, owner, id, seen, 1, late))); got != "picture_changed" || rows(t, p.owner, kept+" where deleted_at is null") != "1" {
		t.Errorf("PRD-01/S51 the picture of the first is gone: %s", got)
	}
	seen, _ = p.now(t, id)
	late = &slowly{func() {
		exec(t, p.owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'edit-products', false)")
	}, madeUp(t, 7)}
	if got := said(second(p.send(t, owner, id, seen, 1, late))); got != "forbidden" {
		t.Errorf("PRD-01/S50 the right was taken while the picture came in: %s", got)
	}
	if a, b := said(p.removePicture(t.Context(), owner, id, seen)), said(p.keepPicture(t.Context(), owner, id, seen, 1)); a != "forbidden" || b != "forbidden" {
		t.Errorf("PRD-01/S50 without the right: %s, %s", a, b)
	}
	if n, _ := p.now(t, id); n != seen {
		t.Error("PRD-01/S50 the picture is another one")
	}
}

func TestProductsWithoutAPicture(t *testing.T) {
	p := withPictures(t)
	var ids []int64
	for i := range productsOnPage + 3 {
		one := named(fmt.Sprintf("Made-up %02d", i))
		ids = append(ids, inShop(t, p.Service, owner, add(t, p.Service, owner, false, one)))
	}
	if got := p.put(t, owner, ids[0], 0, 1); got != "<nil>" {
		t.Fatal(got)
	}
	ask := catalogapi.ListProductsParams{NoPicture: new(true)}
	page, err := p.products(t.Context(), owner, ask)
	if err != nil || len(page.Products) != productsOnPage || page.Products[0].Id != ids[1] || page.Next == nil {
		t.Fatalf("PRD-01/S53 the first page: %v, %d products", err, len(page.Products))
	}
	if got := p.put(t, owner, page.Products[productsOnPage-1].Id, 0, 2); got != "<nil>" { // the last one that the page shows
		t.Fatal(got)
	}
	ask.Page = page.Next
	if got := found(t, p.Service, owner, ask); got != "Made-up 51, Made-up 52" {
		t.Error("PRD-01/S53 the second page:", got)
	}
	ask = catalogapi.ListProductsParams{NoPicture: new(true), Q: ptr("Made-up 0"), Kind: ptr("drug")}
	if got := found(t, p.Service, owner, ask); got != "" {
		t.Error("PRD-01/S53 with a kind that none has:", got)
	}
	ask = q("Made-up 00")
	if page, err = p.products(t.Context(), owner, ask); err != nil || len(page.Products) != 1 || page.Products[0].PictureId == nil {
		t.Errorf("PRD-01/S48 the list does not say the picture: %+v, %v", page, err)
	}
	if ask.NoPicture = new(true); found(t, p.Service, owner, ask) != "" {
		t.Error("PRD-01/S53 a product with a picture, by its name")
	}
	ask = catalogapi.ListProductsParams{NoPicture: new(true), Status: new(catalogapi.ProductStatus("not_in_shop"))}
	if got := found(t, p.Service, owner, ask); got != "" {
		t.Error("PRD-01/S53 with a status that none has:", got)
	}
}

func TestPictureFromBeforeAChange(t *testing.T) {
	p := withPictures(t)
	id := add(t, p.Service, owner, false, drug())
	save := func(how func(*details)) {
		t.Helper()
		if got := change(t, p.Service, owner, id, false, how); got != "<nil>" {
			t.Fatal(got)
		}
	}
	save(func(d *details) { d.TradeName = "Made-up Before" })
	if _, look := p.now(t, id); look {
		t.Error("PRD-01/S54 there is no picture to look at")
	}
	if got := p.put(t, owner, id, 0, 1); got != "<nil>" {
		t.Fatal(got)
	}
	picture, _ := p.now(t, id)
	keep := func(version int32) string { return said(p.keepPicture(t.Context(), owner, id, picture, version)) }
	for what, how := range map[string]func(*details){
		"manufacturer": func(d *details) { d.Manufacturer = ptr("Made-up Maker") },
		"route":        func(d *details) { d.Route = ptr("oral") },
	} {
		if save(how); read(t, p.Service, owner, id).pictureToCheck {
			t.Errorf("PRD-01/S54 the %s has nothing to do with the picture", what)
		}
	}
	for what, how := range map[string]func(*details){
		"trade name":                func(d *details) { d.TradeName = "Made-up After" },
		"Thai name":                 func(d *details) { d.NameTh = ptr("ยาสมมติ") },
		"generic name":              func(d *details) { d.GenericName = ptr("made-up") },
		"strength":                  func(d *details) { d.StrengthText = ptr("2 mg") },
		"strength of what is in it": func(d *details) { d.Ingredients[0].Strength = ptr("2") },
	} {
		if save(how); !read(t, p.Service, owner, id).pictureToCheck {
			t.Errorf("PRD-01/S54 nobody hears that the %s changed", what)
		}
		old := read(t, p.Service, owner, id).version
		save(func(d *details) { d.IsKit = !d.IsKit })
		if got := keep(old); got != "changed" || !read(t, p.Service, owner, id).pictureToCheck {
			t.Errorf("PRD-01/S55 from a page that is old: %s", got)
		}
		if got := keep(old + 1); got != "<nil>" || read(t, p.Service, owner, id).pictureToCheck {
			t.Errorf("PRD-01/S55 it still shows the product: %s", got)
		}
	}
	const entries = "select count(*)::text from platform.audit_log where action = 'product.picture_kept'"
	if n := rows(t, p.owner, entries); keep(1) != "<nil>" || n != "5" || rows(t, p.owner, entries) != n {
		t.Error("PRD-01/S55 said again:", rows(t, p.owner, entries))
	}
	rename := func(name string) { save(func(d *details) { d.TradeName = name }) }
	rename("Made-up Next")
	if got := p.put(t, owner, id, picture, 2); got != "<nil>" || read(t, p.Service, owner, id).pictureToCheck {
		t.Errorf("PRD-01/S55 with another picture: %s", got)
	}
	rename("Made-up Last")
	picture, _ = p.now(t, id)
	if err := p.removePicture(t.Context(), owner, id, picture); err != nil || read(t, p.Service, owner, id).pictureToCheck {
		t.Errorf("PRD-01/S55 without a picture: %v", err)
	}
}

// Whoever sends a picture may not know that the product has another strength by now.
func TestPictureFromAnOldPage(t *testing.T) {
	p := withPictures(t)
	id := add(t, p.Service, owner, false, drug())
	strength := 1
	stronger := func() {
		strength++
		if got := change(t, p.Service, owner, id, false, func(d *details) { d.StrengthText = ptr(fmt.Sprintf("%d mg", strength)) }); got != "<nil>" {
			t.Error(got)
		}
	}
	version := func() int32 { return read(t, p.Service, owner, id).version }
	seen := int64(0)
	for i, one := range []struct {
		what          string
		before, while func()
		newer         int32
		look          bool
	}{
		{"the first one, changed while it came in", nil, stronger, 0, true},
		{"on a page of before, with the warning there already", stronger, nil, 0, true},
		{"changed while it came in", nil, stronger, 0, true},
		{"on the page of now", nil, nil, 0, false},
		{"on a page of before", stronger, nil, 0, true},
		{"of a version that is not there yet", nil, nil, 1, true},
		{"on the page of now, with the warning there", nil, nil, 0, false},
	} {
		page := version() + one.newer
		if one.before != nil {
			one.before()
		}
		saved, err := p.send(t, owner, id, seen, page, &slowly{one.while, madeUp(t, i+1)})
		picture, look := p.now(t, id)
		if err != nil || picture == seen || look != one.look || saved != (SavedPicture{picture, one.look}) {
			t.Fatalf("PRD-01/S62 %s: %v, says %+v, has picture %d in place of %d, to look at: %v", one.what, err, saved, picture, seen, look)
		}
		if _, err := p.send(t, owner, id, seen, page, madeUp(t, 90)); said(err) != "picture_changed" {
			t.Errorf("PRD-01/S62 %s, sent again: %v", one.what, err)
		}
		seen = picture
		if one.what != "changed while it came in" {
			continue // the next one begins with the warning
		}
		if got := said(p.keepPicture(t.Context(), owner, id, seen, page)); got != "changed" {
			t.Errorf("PRD-01/S62 kept by who saw what it was before: %s", got)
		}
		if got := said(p.keepPicture(t.Context(), owner, id, seen, version())); got != "<nil>" {
			t.Errorf("PRD-01/S62 kept by who sees it now: %s", got)
		}
		if _, look := p.now(t, id); look {
			t.Error("PRD-01/S62 the warning stays")
		}
	}
}

func TestTooManyPictures(t *testing.T) {
	p := withPictures(t)
	id := add(t, p.Service, owner, false, bare(nil))
	if got := p.put(t, owner, id, 0, 1); got != "<nil>" {
		t.Fatal(got)
	}
	seen, _ := p.now(t, id)
	exec(t, p.owner, fmt.Sprintf(`update platform.file_object set created_at = now() - interval '23 hours';
		insert into platform.file_object (organization_id, kind, storage_key, mime, size, created_at) select 1, 'product_picture', repeat('a', 64), 'image/png', 1, now() - interval '1 hour' from generate_series(1, %d);
		insert into platform.file_object (organization_id, kind, storage_key, mime, size, created_at) select 1, 'product_picture', repeat('a', 64), 'image/png', 1, now() - interval '25 hours' from generate_series(1, 5);
		insert into platform.file_object (organization_id, kind, storage_key, mime, size) values (2, 'product_picture', repeat('a', 64), 'image/png', 1);
		insert into platform.file_object (organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size) values (1, 1, 1, 'logo', repeat('a', 64), 'image/png', 1)`, mostPictures-2))
	if got := p.put(t, owner, id, seen, 2); got != "<nil>" {
		t.Fatal("PRD-01/S59 the last one of the day:", got)
	}
	seen, _ = p.now(t, id)
	before := rows(t, p.owner, kept)
	_, err := p.send(t, branch, id, seen, 1, madeUp(t, 3))
	if why, ok := errors.AsType[*problem.Problem](err); !ok || why.Code != "too_many_pictures" || why.Wait > time.Hour || why.Wait < 55*time.Minute || rows(t, p.owner, kept) != before {
		t.Errorf("PRD-01/S59 one more: %+v", err)
	}
	if err := p.removePicture(t.Context(), owner, id, seen); err != nil {
		t.Error("PRD-01/S59 taken away:", err)
	}
}
