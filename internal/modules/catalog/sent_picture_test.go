package catalog

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/png"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
)

// More made-up people: receiver may only receive, counter only count, and books neither.
var (
	receiver = db.Actor{Shop: 1, Staff: 5}
	counter  = db.Actor{Shop: 2, Staff: 6}
	books    = db.Actor{Shop: 1, Staff: 7}
)

func withSenders(t *testing.T) pictures {
	t.Helper()
	p := withPictures(t)
	exec(t, p.owner, `insert into org.staff (organization_id, name) values (1, 'สมมติ รับของ'), (1, 'สมมติ นับของ'), (1, 'สมมติ บัญชี');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'assistant'), (2, 6, 'assistant'), (1, 7, 'accountant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 5, 'count-stock', false), (2, 6, 'receive-goods', false)`)
	return p
}

func (p pictures) caller(t *testing.T, who db.Actor) org.Caller {
	t.Helper()
	c, err := org.New(p.db).Caller(context.WithoutCancel(t.Context()), who)
	if err != nil {
		t.Error(err)
	}
	c.Actor = who
	return c
}

func event(n byte) pgtype.UUID { return pgtype.UUID{Bytes: [16]byte{15: n}, Valid: true} }

func (p pictures) offer(t *testing.T, who db.Actor, id int64, n byte, picture io.Reader) (SentPicture, string) {
	t.Helper()
	var version int32 // as the page shows it
	if err := p.owner.QueryRow(context.WithoutCancel(t.Context()), "select version from catalog.product where id = $1", id).Scan(&version); err != nil {
		t.Error(err)
	}
	return p.offerOf(t, who, id, n, version, picture)
}

func (p pictures) offerOf(t *testing.T, who db.Actor, id int64, n byte, version int32, picture io.Reader) (SentPicture, string) {
	t.Helper()
	sent, err := p.SendPicture(context.WithoutCancel(t.Context()), p.caller(t, who), p.shelf, id, event(n), version, picture)
	return sent, said(err)
}

// waits is a picture that somebody sent, or the test ends.
func (p pictures) waits(t *testing.T, who db.Actor, id int64, n byte) int64 {
	t.Helper()
	sent, why := p.offer(t, who, id, n, madeUp(t, int(n)))
	if why != "<nil>" || sent.ID == 0 || !sent.Waiting {
		t.Fatal("PRD-01/S78", sent, why)
	}
	return sent.ID
}

func (p pictures) decide(t *testing.T, who db.Actor, id int64, take bool, waiting, seen int64, version int32) string {
	t.Helper()
	return said(p.decidePicture(t.Context(), who, id, catalogapi.PictureDecision{IsTaken: take, WaitingPictureId: waiting, PictureId: seen, Version: version}))
}

// sees is whether who may open a picture and the shelf has it, as the server asks both.
func (p pictures) sees(t *testing.T, who db.Actor, id int64) bool {
	t.Helper()
	may, err := p.MayOpenPicture(t.Context(), p.caller(t, who), id)
	if err != nil {
		t.Fatal(err)
	}
	return may && p.opens(t, who, files.ProductPicture, id)
}

const waiting = "select concat_ws(' ', product_id, file_id, created_by) from catalog.sent_picture where outcome is null order by product_id"

func TestPictureThatWaits(t *testing.T) {
	p := withSenders(t)
	id := add(t, p.Service, owner, false, drug()) // no shop has opened it yet
	other := inShop(t, p.Service, owner, add(t, p.Service, owner, false, named("Made-up other")))
	if got := p.put(t, owner, id, 0, 90); got != "<nil>" {
		t.Fatal(got)
	}
	shown, _ := p.now(t, id)
	first, second := p.waits(t, receiver, id, 1), p.waits(t, counter, other, 2)
	if now, look := p.now(t, id); now != shown || look {
		t.Error("PRD-01/S78 the product has the picture that waits", now)
	}
	if got := found(t, p.Service, owner, catalogapi.ListProductsParams{NoPicture: new(true)}); got != "Made-up other" {
		t.Error("PRD-01/S78 without a picture:", got)
	}
	for _, c := range []struct {
		who                  db.Actor
		first, second, shown bool
	}{
		{receiver, true, false, true}, {counter, false, true, true}, {owner, true, true, true}, {branch, true, true, true}, {books, false, false, true}, {stranger, false, false, false},
	} {
		if a, b, now := p.sees(t, c.who, first), p.sees(t, c.who, second), p.sees(t, c.who, shown); a != c.first || b != c.second || now != c.shown {
			t.Errorf("PRD-01/S78 staff %d opens %v %v %v", c.who.Staff, a, b, now)
		}
	}
	// In its place, from somebody else in another shop.
	third := p.waits(t, counter, id, 3)
	if p.sees(t, receiver, first) || p.sees(t, owner, first) || !p.sees(t, counter, third) || p.sees(t, receiver, third) {
		t.Error("PRD-01/S80 the one of before opens, or the new one to somebody else")
	}
	var both sync.WaitGroup
	got := make([]string, 2)
	for i, who := range []db.Actor{receiver, counter} {
		both.Go(func() { _, got[i] = p.offer(t, who, id, 4, madeUp(t, 4+i)) })
	}
	both.Wait()
	if n := rows(t, p.owner, "select count(*)::text from platform.file_object where deleted_at is null"); got[0] != "<nil>" || got[1] != "<nil>" || n != "3" || strings.Count(rows(t, p.owner, waiting), "\n") != 1 {
		t.Errorf("PRD-01/S80 two at once: %q, %s files, waiting %s", got, n, rows(t, p.owner, waiting))
	}
	why := meanwhile(t, p.owner, `select 1 from catalog.product where id = 1 for no key update; update catalog.sent_picture set outcome = 'replaced', ended_at = now(), ended_by = 6 where outcome is null and product_id = 1;
		with f as (insert into platform.file_object (organization_id, kind, storage_key, mime, size) values (1, 'product_picture', repeat('a', 64), 'image/png', 1) returning id)
		insert into catalog.sent_picture (organization_id, product_id, file_id, event_id, from_shop, created_by) select 1, 1, id, gen_random_uuid(), 2, 6 from f`, func() error {
		_, err := p.SendPicture(t.Context(), p.caller(t, receiver), p.shelf, id, event(7), 1, madeUp(t, 7))
		return err
	})
	if got := rows(t, p.owner, "select concat_ws(' ', created_by, outcome) from catalog.sent_picture where product_id = 1 order by id desc limit 2"); why != nil || got != "5\n6 replaced" {
		t.Errorf("PRD-01/S80 while another was saved: %v, %s", why, got)
	}
}

func TestWhoSendsAPicture(t *testing.T) {
	p := withSenders(t)
	id, theirs := add(t, p.Service, owner, false, drug()), add(t, p.Service, stranger, false, drug())
	if got := p.put(t, stranger, theirs, 0, 90); got != "<nil>" {
		t.Fatal(got)
	}
	if _, got := p.offer(t, books, id, 1, madeUp(t, 1)); got != "forbidden" {
		t.Error("PRD-01/S79 without either right:", got)
	}
	if _, got := p.offer(t, receiver, theirs, 1, madeUp(t, 1)); got != "not_found" {
		t.Error("PRD-01/S79 a product of another group:", got)
	}
	late := &slowly{func() {
		exec(t, p.owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 5, 'receive-goods', false)")
	}, madeUp(t, 1)}
	if _, got := p.offer(t, receiver, id, 1, late); got != "forbidden" {
		t.Error("PRD-01/S79 the right was taken while the picture came in:", got)
	}
	if got := rows(t, p.owner, waiting) + rows(t, p.owner, "select id::text from platform.file_object where organization_id = 1"); got != "" {
		t.Error("PRD-01/S79 something waits:", got)
	}
	other := *read(t, p.Service, stranger, theirs).picture
	if err := dbtest.Write(t, p.db, owner, func(ctx context.Context, tx *db.Tx) error {
		if err := audit.Do(ctx, tx, pictureSent, ""); err != nil {
			return err
		}
		return catalogdb.New(tx).AddSentPicture(ctx, catalogdb.AddSentPictureParams{Product: id, File: other, Event: event(1), By: owner.Staff})
	}); db.Violated(err) != "sent_picture_of_group" {
		t.Error("PRD-01/S79 a picture of another group waits:", err)
	}
}

func TestPictureSentAgain(t *testing.T) {
	p := withSenders(t)
	id, other := add(t, p.Service, owner, false, drug()), add(t, p.Service, owner, false, named("Made-up other"))
	const entries = "select count(*)::text from platform.audit_log"
	again := func(what string, want SentPicture) {
		t.Helper()
		before := rows(t, p.owner, entries) + " " + rows(t, p.owner, waiting)
		if sent, why := p.offer(t, receiver, id, 1, madeUp(t, 1)); why != "<nil>" || sent != want || rows(t, p.owner, entries)+" "+rows(t, p.owner, waiting) != before {
			t.Errorf("PRD-01/S81 %s: %+v %s, want %+v", what, sent, why, want)
		}
	}
	var both sync.WaitGroup
	got := make([]SentPicture, 2)
	for i := range got {
		both.Go(func() {
			var why string
			if got[i], why = p.offer(t, receiver, id, 1, madeUp(t, 1)); why != "<nil>" {
				t.Error("PRD-01/S81 at the same time:", why)
			}
		})
	}
	both.Wait()
	first := got[0].ID
	if got[0] != got[1] || rows(t, p.owner, waiting) != fmt.Sprintf("%d %d 5", id, first) || rows(t, p.owner, kept) != "1" {
		t.Errorf("PRD-01/S81 at the same time: %+v, waiting %s", got, rows(t, p.owner, waiting))
	}
	// The first try comes to its end while the second is on its way.
	late := &slowly{func() { p.waits(t, receiver, other, 9) }, madeUp(t, 9)}
	if sent, why := p.offer(t, receiver, other, 9, late); why != "<nil>" || !p.sees(t, receiver, sent.ID) || rows(t, p.owner, kept) != "2" {
		t.Errorf("PRD-01/S81 %+v %s", sent, why)
	}
	again("while it waits", SentPicture{first, true})
	if p.waits(t, receiver, other, 1) == first {
		t.Error("PRD-01/S81 of another product it is the same one")
	}
	second := p.waits(t, counter, id, 1)
	again("after another took its place", SentPicture{first, false})
	if got := p.decide(t, owner, id, true, second, 0, 1); got != "<nil>" {
		t.Fatal(got)
	}
	again("after somebody took the other", SentPicture{first, false})
	for n, take := range []bool{false, true} { // their own
		own := p.waits(t, receiver, id, byte(20+n))
		if got := p.decide(t, owner, id, take, own, second, 1); got != "<nil>" {
			t.Fatal(got)
		}
		before := rows(t, p.owner, entries)
		if sent, why := p.offer(t, receiver, id, byte(20+n), madeUp(t, 20+n)); why != "<nil>" || sent != (SentPicture{own, false}) || rows(t, p.owner, entries) != before || rows(t, p.owner, waiting+" limit 1 offset 2") != "" {
			t.Errorf("PRD-01/S81 after theirs was decided, taken %v: %+v %s", take, sent, why)
		}
		if now, _ := p.now(t, id); (now == own) != take {
			t.Errorf("PRD-01/S81 taken %v: the product has %d", take, now)
		}
	}
}

// Two pictures of which only one is wanted: the other one is let go, and counts as one of the day.
func TestPictureThatIsNotUsed(t *testing.T) {
	p := withSenders(t)
	id := add(t, p.Service, owner, false, drug())
	keeps := func(when, want string) {
		t.Helper()
		if got := rows(t, p.owner, "select concat_ws(' ', count(*), count(*) filter (where deleted_at is null)) from platform.file_object"); got != want {
			t.Errorf("PRD-01/S92 %s: %s files that count and that are there, want %s", when, got, want)
		}
	}
	var first SentPicture
	late := &slowly{func() { first.ID, first.Waiting = p.waits(t, receiver, id, 1), true }, madeUp(t, 2)}
	if sent, why := p.offer(t, receiver, id, 1, late); why != "<nil>" || sent != first {
		t.Errorf("PRD-01/S92 another picture with the same event: %+v %s, want %+v", sent, why, first)
	}
	keeps("sent", "2 1")
	if got := rows(t, p.owner, waiting); got != fmt.Sprintf("%d %d 5", id, first.ID) || !p.sees(t, receiver, first.ID) {
		t.Error("PRD-01/S92 it waits:", got)
	}
	late = &slowly{func() { p.put(t, branch, id, 0, 3) }, madeUp(t, 4)}
	if _, err := p.send(t, owner, id, 0, 1, late); said(err) != "picture_changed" {
		t.Error("PRD-01/S92 the real one changed meanwhile:", err)
	}
	keeps("changed", "4 2")
	seen, _ := p.now(t, id)
	late = &slowly{func() { p.put(t, branch, id, seen, 5) }, madeUp(t, 5)}
	if _, err := p.send(t, owner, id, seen, 1, late); said(err) != "picture_changed" {
		t.Error("PRD-01/S92 the same picture:", err)
	}
	keeps("the same picture, stored once", "5 2")
	const trail = `select concat_ws(' ', staff_id, action, change, count(*)) from platform.audit_log where action in ('file.not_used', 'product.picture_sent', 'product.picture_changed') and entity = 'platform.file_object'
		group by staff_id, action, change order by 1`
	if got := rows(t, p.owner, trail); got != "1 file.not_used insert 1\n1 file.not_used update 1\n3 product.picture_changed insert 2\n3 product.picture_changed update 1\n5 file.not_used insert 1\n5 file.not_used update 1\n5 product.picture_sent insert 1" {
		t.Error("PRD-01/S92 the trail says of the files:\n" + got)
	}
	// The function runs as the owner of the tables.
	exec(t, p.owner, `insert into platform.file_object (id, organization_id, legal_entity_id, shop_id, kind, storage_key, mime, size) overriding system value
		values (1001, 1, 1, 1, 'logo', repeat('d', 64), 'image/png', 1), (1002, 1, null, null, 'product_picture', repeat('d', 64), 'image/png', 1)`)
	for who, want := range map[db.Actor]string{owner: "false true false", branch: "false true false", stranger: "false false false"} {
		var got string
		if err := dbtest.Write(t, p.db, who, func(ctx context.Context, tx *db.Tx) error {
			return tx.QueryRow(ctx, "select concat_ws(' ', a::text, b::text, c::text) from (select platform.same_picture(1001, repeat('d', 64)) a, platform.same_picture(1002, repeat('d', 64)) b, platform.same_picture(1002, repeat('e', 64)) c) x").Scan(&got)
		}); err != nil || got != want {
			t.Errorf("PRD-01/S92 staff %d hears of a logo, a picture and another content: %s, %v", who.Staff, got, err)
		}
	}
	exec(t, p.owner, "delete from platform.file_object where id > 1000")
	if files.Sentences["file.not_used"] == "" {
		t.Error("PRD-01/S92 no sentence for what was not used")
	}
	// Declined while the same picture was on its way again.
	const all = "select concat_ws(' ', (select count(*) from platform.file_object), (select count(*) from platform.audit_log))"
	before := ""
	seen, _ = p.now(t, id)
	late = &slowly{func() {
		first.ID, first.Waiting = p.waits(t, receiver, id, 9), false
		if got := p.decide(t, owner, id, false, first.ID, seen, 1); got != "<nil>" {
			t.Error(got)
		}
		before = rows(t, p.owner, all)
	}, madeUp(t, 9)}
	if sent, why := p.offer(t, receiver, id, 9, late); why != "<nil>" || sent != first || rows(t, p.owner, all) != before {
		t.Errorf("PRD-01/S81 declined meanwhile: %+v %s, files and entries %s, want %s", sent, why, rows(t, p.owner, all), before)
	}
}

func TestTakeOrDeclineAPicture(t *testing.T) {
	p := withSenders(t)
	id := add(t, p.Service, owner, false, drug())
	const entries = "select count(*)::text from platform.audit_log"
	seen := int64(0)
	for i, take := range []bool{true, true, false} {
		if got := change(t, p.Service, owner, id, false, func(d *details) { d.StrengthText = ptr(fmt.Sprint(i+2, " mg")) }); got != "<nil>" { // so the picture of now is to be looked at
			t.Fatal(got)
		}
		version, before := read(t, p.Service, owner, id).version, read(t, p.Service, owner, id).pictureToCheck
		sent := p.waits(t, receiver, id, []byte{1, 2, 3}[i])
		if got := p.decide(t, branch, id, take, sent, seen, version); got != "<nil>" {
			t.Fatal("PRD-01/S82 PRD-01/S83", got)
		}
		n := rows(t, p.owner, entries)
		if got := p.decide(t, branch, id, take, sent, seen, version); got != "<nil>" || rows(t, p.owner, entries) != n {
			t.Error("PRD-01/S82 PRD-01/S83 said again:", got)
		}
		if got := p.decide(t, branch, id, !take, sent, seen, version); got != "waiting_picture_changed" {
			t.Error("PRD-01/S83 the other answer after that:", got)
		}
		now, look := p.now(t, id)
		if rows(t, p.owner, waiting) != "" || read(t, p.Service, owner, id).version != version {
			t.Error("PRD-01/S82 PRD-01/S83 it waits, or a form that is open cannot be saved any more")
		}
		if take {
			if now != sent || look || !p.sees(t, books, sent) || seen != 0 && p.sees(t, owner, seen) {
				t.Errorf("PRD-01/S82 it has %d, to look at: %v", now, look)
			}
			seen = sent
		} else if now != seen || look != before || !look || p.sees(t, receiver, sent) || p.sees(t, owner, sent) || !p.sees(t, books, seen) {
			t.Errorf("PRD-01/S83 it has %d, to look at: %v", now, look)
		}
	}
	const want = `5 product.picture_sent insert catalog.sent_picture 
3 product.picture_taken update catalog.sent_picture {"outcome": null, "ended_by": null} {"outcome": "taken", "ended_by": 3}
5 product.picture_sent insert catalog.sent_picture 
3 product.picture_taken update catalog.sent_picture {"outcome": null, "ended_by": null} {"outcome": "taken", "ended_by": 3}
5 product.picture_sent insert catalog.sent_picture 
3 product.picture_declined update catalog.sent_picture {"outcome": null, "ended_by": null} {"outcome": "declined", "ended_by": 3}`
	if got := rows(t, p.owner, `select concat_ws(' ', staff_id, action, change, entity, case when change = 'update' then concat_ws(' ', before - 'ended_at', after - 'ended_at') else '' end)
		from platform.audit_log where entity = 'catalog.sent_picture' order by id`); got != want {
		t.Errorf("PRD-01/S86 got\n%s\nwant\n%s", got, want)
	}
	if got := rows(t, p.owner, "select concat_ws(' ', after ->> 'product_id', after ->> 'file_id') from platform.audit_log where action = 'product.picture_sent' and entity = 'catalog.sent_picture' order by id limit 1"); got != rows(t, p.owner, "select concat_ws(' ', product_id, file_id) from catalog.sent_picture order by id limit 1") {
		t.Error("PRD-01/S86 the entry says of which product:", got)
	}
	if n := rows(t, p.owner, "select count(*)::text from platform.audit_log a join platform.file_object f on strpos(a::text, f.storage_key) > 0"); n != "0" {
		t.Error("PRD-01/S86 the name of a file is in the audit log")
	}
	for _, action := range []string{pictureSent, pictureTaken, pictureDeclined} {
		if Sentences[action] == "" {
			t.Error("PRD-01/S86 no sentence for", action)
		}
	}
}

// What the page shows is not so any more when somebody answers.
func TestAnswerToAnOldPage(t *testing.T) {
	p := withSenders(t)
	id := add(t, p.Service, owner, false, drug())
	if got := p.put(t, owner, id, 0, 90); got != "<nil>" {
		t.Fatal(got)
	}
	sent := p.waits(t, receiver, id, 1)
	for i, one := range []struct {
		what, want string
		change     func(seen int64)
	}{
		{"another picture", "picture_changed", func(seen int64) { p.put(t, owner, id, seen, 91) }},
		{"no picture any more", "picture_changed", func(seen int64) { _ = p.removePicture(t.Context(), owner, id, seen) }},
		{"another maker", "changed", func(int64) {
			change(t, p.Service, owner, id, false, func(d *details) { d.Manufacturer = ptr("Made-up Maker") })
		}},
		{"another strength", "changed", func(int64) {
			change(t, p.Service, owner, id, false, func(d *details) { d.StrengthText = ptr("9 mg") })
		}},
		{"another one waits", "waiting_picture_changed", func(int64) { sent = p.waits(t, counter, id, 2) }},
	} {
		old, version := sent, read(t, p.Service, owner, id).version
		seen, _ := p.now(t, id)
		one.change(seen)
		now, look := p.now(t, id)
		n := rows(t, p.owner, "select count(*)::text from platform.audit_log")
		for _, take := range []bool{true, false} {
			if got := p.decide(t, owner, id, take, old, seen, version); got != one.want {
				t.Errorf("PRD-01/S84 %s, taken %v: %s", one.what, take, got)
			}
		}
		if after, stays := p.now(t, id); after != now || stays != look || !p.sees(t, owner, sent) || rows(t, p.owner, "select count(*)::text from platform.audit_log") != n {
			t.Errorf("PRD-01/S84 %d %s: something was saved", i, one.what)
		}
		if is := rows(t, p.owner, "select is_renamed::text from catalog.sent_picture where outcome is null"); is != fmt.Sprint(one.what == "another strength") {
			t.Errorf("PRD-01/S84 %s: the picture that waits says %s", one.what, is)
		}
	}
	seen, _ := p.now(t, id)
	version := read(t, p.Service, owner, id).version
	other := add(t, p.Service, owner, false, named("Made-up other"))
	for what, got := range map[string]string{
		"forbidden":               p.decide(t, counter, id, true, sent, seen, version),
		"not_found":               p.decide(t, stranger, id, true, sent, seen, version),
		"waiting_picture_changed": p.decide(t, owner, other, true, sent, 0, 1),
	} {
		if got != what {
			t.Errorf("PRD-01/S85 got %s, want %s", got, what)
		}
	}
	if got := p.decide(t, owner, id, true, sent, seen, version); got != "<nil>" {
		t.Error("PRD-01/S84 after it was read again:", got)
	}
}

func TestSentPicturesCountToo(t *testing.T) {
	p := withSenders(t)
	id := add(t, p.Service, owner, false, drug())
	for what, picture := range map[string]io.Reader{"no picture": strings.NewReader("made up"), "too wide": madeUp(t, 1601)} {
		if _, got := p.offer(t, receiver, id, 1, picture); got != "invalid picture" {
			t.Errorf("PRD-01/S87 %s: %s", what, got)
		}
	}
	// Each comes in while the one before is on its way, after the start that is looked at first.
	var busy func(n byte) string
	busy = func(n byte) string {
		var b bytes.Buffer
		if err := (&png.Encoder{CompressionLevel: png.NoCompression}).Encode(&b, image.NewGray(image.Rect(0, 0, 200, 9+int(n)))); err != nil {
			t.Fatal(err)
		}
		inner, start := "", b.Next(1024)
		_, got := p.offer(t, receiver, id, 90+n, io.MultiReader(bytes.NewReader(start), &slowly{func() {
			if n < files.MostPicturesStored {
				inner = busy(n + 1)
			}
		}, &b}))
		return got + " " + inner
	}
	if got := busy(0); got != "<nil> <nil> "+files.ErrBusy.Error()+" " {
		t.Error("PRD-01/S87 at the same time:", got)
	}
	exec(t, p.owner, fmt.Sprintf(`delete from catalog.sent_picture; delete from platform.file_object; insert into platform.file_object (organization_id, kind, storage_key, mime, size) select 1, 'product_picture', repeat('a', 64), 'image/png', 1 from generate_series(1, %d)`, mostPictures-1))
	p.waits(t, receiver, id, 1)
	if _, got := p.offer(t, receiver, id, 2, madeUp(t, 2)); got != "too_many_pictures" {
		t.Error("PRD-01/S87 one more:", got)
	}
	if got := p.put(t, owner, id, 0, 3); got != "too_many_pictures" {
		t.Error("PRD-01/S87 one more from who may:", got)
	}
	if sent, got := p.offer(t, receiver, id, 1, madeUp(t, 1)); got != "<nil>" || !sent.Waiting {
		t.Error("PRD-01/S81 sent again after the last of the day:", got)
	}
}

func TestListOfWaitingPictures(t *testing.T) {
	p := withSenders(t)
	mine, sold, elsewhere, theirs := add(t, p.Service, owner, false, named("Made-up mine")), add(t, p.Service, owner, false, drug()), add(t, p.Service, owner, false, named("Made-up elsewhere")), add(t, p.Service, stranger, false, drug())
	inShop(t, p.Service, owner, sold)
	exec(t, p.owner, `insert into org.staff (organization_id, name) values (2, 'สมมติ เครืออื่น รับของ'); insert into org.staff_shop (shop_id, staff_id, role) values (3, 8, 'assistant')`)
	p.waits(t, db.Actor{Shop: 3, Staff: 8}, theirs, 1)
	if got := p.put(t, owner, sold, 0, 90); got != "<nil>" {
		t.Fatal(got)
	}
	shown, _ := p.now(t, sold)
	ofSold, ofMine := p.waits(t, counter, sold, 2), p.waits(t, receiver, mine, 3)
	p.waits(t, counter, elsewhere, 4)
	list := func(who db.Actor) (all []catalogapi.WaitingPicture, short string) {
		t.Helper()
		page, err := p.waitingPictures(t.Context(), who, nil)
		if err != nil {
			t.Fatal(err)
		}
		for _, one := range page.Pictures {
			short += fmt.Sprintf("%s %v %v;", one.TradeName, one.IsProductChanged, one.IsPictureChanged)
		}
		var n int64
		if err := p.db.Read(t.Context(), who, func(ctx context.Context, r db.Reader) (err error) {
			n, err = CountWaitingPictures(ctx, r)
			return err
		}); err != nil || n != int64(len(page.Pictures)) || page.Next != nil {
			t.Errorf("PRD-01/S90 it counts %d of %d, %v", n, len(page.Pictures), err)
		}
		return page.Pictures, short
	}
	all, got := list(owner)
	if got != "Made-up Tab false false;Made-up mine false false;" {
		t.Fatal("PRD-01/S88 PRD-01/S89", got)
	}
	if one := all[0]; one.ProductId != sold || one.WaitingPictureId != ofSold || one.PictureId == nil || *one.PictureId != shown || one.Version != 1 || *one.SentBy != "สมมติ นับของ" || time.Since(one.SentAt) > time.Minute ||
		all[1].WaitingPictureId != ofMine || all[1].PictureId != nil {
		t.Errorf("PRD-01/S88 %+v", all)
	}
	if _, got := list(branch); got != "Made-up Tab false false;Made-up elsewhere false false;" {
		t.Error("PRD-01/S88 the other shop:", got)
	}
	if got := p.put(t, owner, sold, shown, 91); got != "<nil>" {
		t.Fatal(got)
	}
	change(t, p.Service, owner, mine, false, func(d *details) { d.TradeName = "Made-up renamed" })
	if _, got := list(owner); got != "Made-up Tab false true;Made-up renamed true false;" {
		t.Error("PRD-01/S89", got)
	}
	p.waits(t, receiver, sold, 5)
	if got := p.decide(t, owner, mine, false, ofMine, 0, 2); got != "<nil>" {
		t.Fatal(got)
	}
	if _, got := list(owner); got != "Made-up Tab false false;" {
		t.Error("PRD-01/S90 after another one and an answer:", got)
	}

	exec(t, p.owner, fmt.Sprintf(`with f as (insert into platform.file_object (organization_id, kind, storage_key, mime, size) select 1, 'product_picture', repeat('a', 64), 'image/png', 1 from generate_series(1, %d) returning id),
		p as (insert into catalog.product (organization_id, trade_name) select 1, 'Made-up ' || id from f returning id, trade_name)
		insert into catalog.sent_picture (organization_id, product_id, file_id, event_id, from_shop, created_by) select 1, p.id, f.id, gen_random_uuid(), 1, 5 from f join p on p.trade_name = 'Made-up ' || f.id`, productsOnPage+1))
	first, err := p.waitingPictures(t.Context(), owner, nil)
	if err != nil || len(first.Pictures) != productsOnPage || first.Next == nil {
		t.Fatal("PRD-01/S88 the first page:", len(first.Pictures), err)
	}
	last := first.Pictures[productsOnPage-1]
	exec(t, p.owner, fmt.Sprintf("update catalog.sent_picture set outcome = 'declined', ended_at = now(), ended_by = 1 where file_id = %d", last.WaitingPictureId))
	second, err := p.waitingPictures(t.Context(), owner, first.Next)
	if err != nil || len(second.Pictures) != 2 || second.Next != nil || second.Pictures[0].WaitingPictureId <= last.WaitingPictureId {
		t.Errorf("PRD-01/S88 the second page: %+v, %v", second, err)
	}
}

// Who sells hears it too: they compare the picture with the box.
func TestWhoSellsHearsOfAPictureToCheck(t *testing.T) {
	p := withPictures(t)
	id, base, _ := strip(t, p.Service, "Made-up Strip")
	inShop(t, p.Service, owner, id)
	scan(t, p.Service, id, base, "2000000000039")
	says := func(when string, picture int64, want bool) {
		t.Helper()
		page, err := p.products(t.Context(), owner, catalogapi.ListProductsParams{})
		if err != nil || len(page.Products) != 1 {
			t.Fatal(err)
		}
		found, err := p.findBarcode(t.Context(), owner, "2000000000039")
		if err != nil {
			t.Fatal(err)
		}
		for from, one := range map[string]catalogapi.ProductToSell{"list": page.Products[0], "barcode": found.Product} {
			if one.PictureToCheck != want || (one.PictureId == nil) != (picture == 0) || picture != 0 && *one.PictureId != picture {
				t.Errorf("PRD-01/S91 %s, the %s says %v %v", when, from, one.PictureId, one.PictureToCheck)
			}
		}
	}
	rename := func(name string) {
		change(t, p.Service, owner, id, false, func(d *details) { d.TradeName = name })
	}
	rename("Made-up One")
	says("without a picture", 0, false)
	version := read(t, p.Service, owner, id).version
	saved, err := p.send(t, owner, id, 0, version, madeUp(t, 1))
	if err != nil {
		t.Fatal(err)
	}
	says("with one", saved.ID, false)
	rename("Made-up Two")
	says("renamed", saved.ID, true)
	if err := p.keepPicture(t.Context(), owner, id, saved.ID, version+1); err != nil {
		t.Fatal(err)
	}
	says("somebody looked", saved.ID, false)
}

// Who sends it stands before the shelf, so an old page does not stop them: who decides hears it.
func TestPictureOfTheProductOfBefore(t *testing.T) {
	p := withSenders(t)
	id := inShop(t, p.Service, owner, add(t, p.Service, owner, false, drug()))
	strength := func(to string) {
		if got := change(t, p.Service, owner, id, false, func(d *details) { d.StrengthText = ptr(to) }); got != "<nil>" {
			t.Error(got)
		}
	}
	hears := func(what string, want bool) {
		t.Helper()
		page, err := p.waitingPictures(t.Context(), owner, nil)
		if err != nil || len(page.Pictures) != 1 || page.Pictures[0].IsProductChanged != want {
			t.Errorf("PRD-01/S89 %s: %+v %v", what, page.Pictures, err)
		}
	}
	if _, why := p.offerOf(t, receiver, id, 1, 1, &slowly{func() { strength("9 mg") }, madeUp(t, 1)}); why != "<nil>" {
		t.Error("PRD-01/S89 the strength changed on the way:", why)
	}
	hears("changed on the way", true)
	page, err := p.products(t.Context(), receiver, catalogapi.ListProductsParams{})
	if err != nil || len(page.Products) != 1 {
		t.Fatal(err)
	}
	got, err := p.toReceive(t.Context(), receiver, fmt.Sprint(id))
	if err != nil || len(got) != 1 || got[0].Version != page.Products[0].Version {
		t.Fatalf("PRD-01/S89 the version to receive: %+v %v", got, err)
	}
	if _, why := p.offerOf(t, receiver, id, 2, page.Products[0].Version, madeUp(t, 2)); why != "<nil>" {
		t.Error("PRD-01/S89", why)
	}
	hears("from the page of now", false)
	if _, why := p.offerOf(t, receiver, id, 3, 1, madeUp(t, 3)); why != "<nil>" {
		t.Error("PRD-01/S89 from an old page:", why)
	}
	hears("from an old page", true)
	version := read(t, p.Service, owner, id).version
	if got := change(t, p.Service, owner, id, false, func(d *details) { d.Manufacturer = ptr("Made-up Maker") }); got != "<nil>" {
		t.Fatal(got)
	}
	all, err := p.units(t.Context(), owner, id)
	if err != nil {
		t.Fatal(err)
	}
	scan(t, p.Service, id, all.Units[0].Id, "2000000000039")
	if now := read(t, p.Service, owner, id).version; now != version+2 {
		t.Fatal("the product is of version", now)
	}
	if _, why := p.offerOf(t, receiver, id, 4, version, madeUp(t, 4)); why != "<nil>" {
		t.Error("PRD-01/S89", why)
	}
	hears("from before a barcode and another maker", false)
}

func TestWhatBecameOfMyPictures(t *testing.T) {
	p := withSenders(t)
	id, other := add(t, p.Service, owner, false, drug()), add(t, p.Service, owner, false, named("Made-up other"))
	list := func(who db.Actor, in catalogapi.ListSentPicturesParams) (short string) {
		t.Helper()
		page, err := p.sentPictures(t.Context(), who, in)
		if err != nil {
			t.Fatal(err)
		}
		for _, one := range page.Pictures {
			short += fmt.Sprintf("%s %d %s %v;", one.TradeName, one.PictureId, one.Outcome, one.EndedAt != nil)
		}
		return short
	}
	a, b := p.waits(t, receiver, id, 1), p.waits(t, receiver, id, 2)
	if got := p.decide(t, owner, id, false, b, 0, 1); got != "<nil>" {
		t.Fatal(got)
	}
	c, d := p.waits(t, receiver, id, 3), p.waits(t, receiver, other, 4)
	if got := p.decide(t, owner, id, true, c, 0, 1); got != "<nil>" {
		t.Fatal(got)
	}
	of := fmt.Sprintf("Made-up Tab %d taken true;Made-up Tab %d declined true;Made-up Tab %d replaced true;", c, b, a)
	if got, want := list(receiver, catalogapi.ListSentPicturesParams{}), fmt.Sprintf("Made-up other %d waiting false;", d)+of; got != want {
		t.Errorf("PRD-01/S93 got %s, want %s", got, want)
	}
	if got := list(receiver, catalogapi.ListSentPicturesParams{ProductId: &id}); got != of {
		t.Error("PRD-01/S93 of one product:", got)
	}
	exec(t, p.owner, "insert into org.staff_shop (shop_id, staff_id, role) values (2, 5, 'assistant')")
	for _, who := range []db.Actor{owner, counter, stranger, {Shop: 2, Staff: receiver.Staff}} {
		if got := list(who, catalogapi.ListSentPicturesParams{}); got != "" {
			t.Errorf("PRD-01/S93 staff %d in shop %d gets %s", who.Staff, who.Shop, got)
		}
	}
	exec(t, p.owner, fmt.Sprintf(`with f as (insert into platform.file_object (organization_id, kind, storage_key, mime, size) select 1, 'product_picture', repeat('a', 64), 'image/png', 1 from generate_series(1, %d) returning id)
		insert into catalog.sent_picture (organization_id, product_id, file_id, event_id, from_shop, outcome, ended_at, ended_by, created_by) select 1, 1, id, gen_random_uuid(), 1, 'replaced', now(), 5, 5 from f`, productsOnPage-3))
	first, err := p.sentPictures(t.Context(), receiver, catalogapi.ListSentPicturesParams{})
	if err != nil || len(first.Pictures) != productsOnPage || first.Next == nil {
		t.Fatal("PRD-01/S93 the first page:", len(first.Pictures), err)
	}
	if got := list(receiver, catalogapi.ListSentPicturesParams{Before: first.Next}); got != fmt.Sprintf("Made-up Tab %d replaced true;", a) {
		t.Error("PRD-01/S93 the second page:", got)
	}
}
