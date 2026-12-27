package org

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

type logos struct {
	*Service
	shelf *files.Shelf
	owner *pgxpool.Pool
	store *files.Store
}

func withLogos(t *testing.T) logos {
	t.Helper()
	s, owner := setup(t)
	store := files.Folder(t.TempDir())
	return logos{s, files.NewShelf(s.db, store), owner, store}
}

// picture is a made-up one. Another width is another picture.
func picture(t *testing.T, width int) io.Reader {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewGray(image.Rect(0, 0, width, 8))); err != nil {
		t.Fatal(err)
	}
	return &b
}

func (l logos) change(t *testing.T, who db.Actor, seen int64, width int) string {
	t.Helper()
	return said(l.ChangeLogo(t.Context(), who, l.shelf, seen, picture(t, width)))
}

func (l logos) now(t *testing.T, shop, staff int64) int64 {
	t.Helper()
	file, err := l.logo(t.Context(), at(shop, staff))
	if err != nil {
		t.Fatal(err)
	}
	return file
}

func (l logos) stored(t *testing.T) (n int) {
	t.Helper()
	for _, err := range l.store.List(t.Context()) {
		if err != nil {
			t.Fatal(err)
		}
		n++
	}
	return n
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

func TestShopLogo(t *testing.T) {
	l := withLogos(t)
	who := at(1, boss)
	if got := l.change(t, who, 0, 1); got != "<nil>" || l.now(t, 1, helper) == 0 {
		t.Fatal("SYS-01/S23 the first logo:", got)
	}
	first := l.now(t, 1, helper)
	if got := l.change(t, who, first, 2); got != "<nil>" || l.now(t, 1, helper) == first {
		t.Fatal("SYS-01/S23 another logo:", got)
	}
	second := l.now(t, 1, helper)
	if _, err := l.shelf.Open(t.Context(), who, files.Logo, first); err == nil {
		t.Error("SYS-01/S23 the old logo still opens")
	}
	for range 2 { // again, because the first answer was lost
		if err := l.removeLogo(t.Context(), who, second); err != nil || l.now(t, 1, boss) != 0 {
			t.Error("SYS-01/S23 taken away:", err)
		}
	}
	const want = `1 logo.changed insert platform.file_object 
1 logo.changed update org.shop {"logo_file_id": null} {"logo_file_id": 1}
1 logo.changed insert platform.file_object 
1 logo.changed update org.shop {"logo_file_id": 1} {"logo_file_id": 2}
1 logo.changed update platform.file_object {deleted_at}
1 logo.removed update org.shop {"logo_file_id": 2} {"logo_file_id": null}
1 logo.removed update platform.file_object {deleted_at}`
	if got := rows(t, l.owner, `select concat_ws(' ', staff_id, action, change, entity, case when change = 'update' then concat_ws(' ', before, after, other_columns) else '' end)
		from platform.audit_log order by id`); got != want {
		t.Errorf("SYS-01/S29 got\n%s\nwant\n%s", got, want)
	}
	if n := rows(t, l.owner, "select count(*)::text from platform.audit_log a join platform.file_object f on strpos(a::text, f.storage_key) > 0"); n != "0" {
		t.Error("SYS-01/S29 the name of a file is in the audit log")
	}
	if Sentences[logoChanged] == "" || Sentences[logoRemoved] == "" {
		t.Error("SYS-01/S29 an action without a sentence")
	}
}

func TestWhoChangesTheLogo(t *testing.T) {
	l := withLogos(t)
	for _, who := range []db.Actor{at(1, boss), at(2, both), at(3, other)} {
		if got := l.change(t, who, 0, 1); got != "<nil>" { // the same picture everywhere
			t.Fatal(got)
		}
	}
	mine, stored := l.now(t, 1, boss), l.stored(t)
	for _, who := range []int64{pharm, helper, books, floats} {
		if got := l.change(t, at(1, who), mine, 9); got != "forbidden" {
			t.Errorf("SYS-01/S24 %d changes the logo: %s", who, got)
		}
		if got := said(l.removeLogo(t.Context(), at(1, who), mine)); got != "forbidden" {
			t.Errorf("SYS-01/S24 %d takes the logo away: %s", who, got)
		}
	}
	if n := l.stored(t); n != stored {
		t.Errorf("SYS-01/S24 %d files are stored, %d before", n, stored)
	}
	late := &slowly{func() { exec(t, l.owner, "delete from org.staff_permission where staff_id = 8") }, picture(t, 9)}
	if got := said(l.ChangeLogo(t.Context(), at(1, manager), l.shelf, mine, late)); got != "forbidden" || l.now(t, 1, boss) != mine {
		t.Errorf("SYS-01/S24 the right was taken while the picture came in: %s", got)
	}
	// A bug that names the file of another shop, with the account of the program.
	theirs := l.now(t, 3, other)
	bug := func(do func(ctx context.Context, tx *db.Tx) error) error {
		return dbtest.Write(t, l.db, at(1, boss), func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, logoChanged, ""); err != nil { // or the audit log is what refuses
				return err
			}
			return do(ctx, tx)
		})
	}
	err := bug(func(ctx context.Context, tx *db.Tx) error { return saveLogo(ctx, tx, 0, theirs) })
	if err == nil || !strings.Contains(err.Error(), "shop_logo_of_shop") || l.now(t, 1, boss) != mine {
		t.Errorf("SYS-01/S24 the logo is a file of another shop: %v", err)
	}
	if err := l.removeLogo(t.Context(), at(1, boss), mine); err != nil {
		t.Fatal(err)
	}
	for shop, staff := range map[int64]int64{2: both, 3: other} {
		file, err := l.shelf.Open(t.Context(), at(shop, staff), files.Logo, l.now(t, shop, staff))
		if err != nil {
			t.Errorf("SYS-01/S24 the logo of shop %d: %v", shop, err)
			continue
		}
		_ = file.Close()
	}
	paper, err := l.shelf.Add(t.Context(), at(1, boss), files.Prescription, picture(t, 1), "file.added", "", func(context.Context, *db.Tx, int64) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{theirs, paper} { // neither is a logo of this shop
		if err := bug(func(ctx context.Context, tx *db.Tx) error { return files.Drop(ctx, tx, id) }); err != nil {
			t.Fatal("SYS-01/S24", err)
		}
	}
	if got := rows(t, l.owner, "select string_agg(shop_id::text, ' ' order by id) from platform.file_object where deleted_at is null"); got != "2 3 1" {
		t.Errorf("SYS-01/S24 the files in use are of the shops %s", got)
	}
}

func TestTwoChangeTheLogo(t *testing.T) {
	l := withLogos(t)
	if got := l.change(t, at(1, boss), 0, 1); got != "<nil>" {
		t.Fatal(got)
	}
	seen, stored := l.now(t, 1, boss), l.stored(t)
	if a, b := l.change(t, at(1, boss), 0, 2), said(l.removeLogo(t.Context(), at(1, boss), seen+1)); a != "logo_changed" || b != "logo_changed" || l.stored(t) != stored {
		t.Errorf("SYS-01/S25 another one than the page shows: %s, %s, %d files", a, b, l.stored(t))
	}
	all := atOnce(t, 2, func(i int) error {
		return l.ChangeLogo(t.Context(), at(1, []int64{boss, both}[i]), l.shelf, seen, picture(t, 3+i))
	})
	if times(all, "<nil>") != 1 || times(all, "logo_changed") != 1 {
		t.Errorf("SYS-01/S25 two at once: %v", all)
	}
	// One comes in while the other is saved, so both had seen the right one when they began.
	seen = l.now(t, 1, boss)
	var first int64
	late := &slowly{func() {
		if got := l.change(t, at(1, both), seen, 5); got != "<nil>" {
			t.Error(got)
		}
		first = l.now(t, 1, boss)
	}, picture(t, 6)}
	if got := said(l.ChangeLogo(t.Context(), at(1, boss), l.shelf, seen, late)); got != "logo_changed" || first == seen || l.now(t, 1, boss) != first {
		t.Errorf("SYS-01/S25 the first logo is gone: %s, %d is now %d", got, first, l.now(t, 1, boss))
	}
	form := details(t, l.Service, at(1, both)).shop
	if got := l.change(t, at(1, boss), first, 7); got != "<nil>" {
		t.Error("SYS-01/S25", got)
	}
	form.Phone = ptr("0")
	if err := l.changeShop(t.Context(), at(1, both), form); err != nil || l.now(t, 1, boss) == first {
		t.Errorf("SYS-01/S25 the details after the logo: %v", err)
	}
}

// The last one began while there was room, and another one took it. The logo is as it was seen, so only the count refuses.
func TestTooManyLogosAtOnce(t *testing.T) {
	l := withLogos(t)
	for i := range filesOfPerson - 1 {
		if got := l.change(t, at(1, boss), l.now(t, 1, boss), i+1); got != "<nil>" {
			t.Fatal(got)
		}
	}
	if err := l.removeLogo(t.Context(), at(1, boss), l.now(t, 1, boss)); err != nil {
		t.Fatal(err)
	}
	late := &slowly{func() {
		if got := l.change(t, at(1, boss), 0, 50); got != "<nil>" {
			t.Error(got)
		}
		if err := l.removeLogo(t.Context(), at(1, boss), l.now(t, 1, boss)); err != nil {
			t.Error(err)
		}
	}, picture(t, 51)}
	got, saved := said(l.ChangeLogo(t.Context(), at(1, boss), l.shelf, 0, late)), rows(t, l.owner, "select count(*)::text from platform.file_object")
	if got != "too_many_logos" || saved != fmt.Sprint(filesOfPerson) || l.now(t, 1, boss) != 0 {
		t.Errorf("SYS-01/S27 one more that began before: %s, %s logos were saved", got, saved)
	}
}

func TestTooManyLogos(t *testing.T) {
	l := withLogos(t)
	send := func(who db.Actor) string { return l.change(t, who, l.now(t, who.Shop, who.Staff), 1) }
	waits := func(whose string, who db.Actor, want time.Duration) {
		t.Helper()
		p, ok := errors.AsType[*problem.Problem](l.ChangeLogo(t.Context(), who, l.shelf, l.now(t, who.Shop, who.Staff), picture(t, 1)))
		if !ok || p.Wait > want || p.Wait < want-5*time.Minute {
			t.Errorf("SYS-01/S27 %s waits %+v, want about %s", whose, p, want)
		}
	}
	for _, who := range []int64{boss, both} {
		for i := range filesOfPerson {
			if got := send(at(1, who)); got != "<nil>" {
				t.Fatalf("SYS-01/S27 logo %d of %d: %s", i+1, who, got)
			}
		}
		if who == boss {
			if got := send(at(1, boss)); got != "too_many_logos" {
				t.Errorf("SYS-01/S27 one more of the same person: %s", got)
			}
			waits("the same person", at(1, boss), 24*time.Hour)
			exec(t, l.owner, "alter table platform.audit_log disable trigger user; update platform.audit_log set created_at = created_at - interval '23 hours'; alter table platform.audit_log enable trigger user")
			waits("the same person, 23 hours later", at(1, boss), time.Hour)
		}
	}
	waits("the shop", at(1, manager), time.Hour) // until the first of all is a day old
	before := rows(t, l.owner, "select count(*)::text from platform.file_object")
	if got := send(at(1, manager)); got != "too_many_logos" {
		t.Errorf("SYS-01/S27 one more in the shop: %s", got)
	}
	if got := rows(t, l.owner, "select count(*)::text from platform.file_object"); got != before {
		t.Errorf("SYS-01/S27 %s files, %s before", got, before)
	}
	if got := send(at(2, both)); got != "<nil>" {
		t.Errorf("SYS-01/S27 another shop: %s", got)
	}
	if err := l.removeLogo(t.Context(), at(1, boss), l.now(t, 1, boss)); err != nil {
		t.Errorf("SYS-01/S27 taken away: %v", err)
	}
	exec(t, l.owner, "alter table platform.audit_log disable trigger user; update platform.audit_log set created_at = created_at - interval '25 hours'")
	if got := send(at(1, boss)); got != "<nil>" {
		t.Errorf("SYS-01/S27 a day later: %s", got)
	}
}
