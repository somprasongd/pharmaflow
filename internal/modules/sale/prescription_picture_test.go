package sale

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"image"
	"image/png"
	"io"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const takenAt = "สถานที่ถ่ายรูปสมมติ"

// paperPicture is a made-up picture that says where it was taken.
func paperPicture(width int) string {
	var b bytes.Buffer
	_ = png.Encode(&b, image.NewGray(image.Rect(0, 0, width, 9))) // what is not a picture is not taken
	said, header := "tEXtComment\x00"+takenAt, 33
	chunk := slices.Concat(binary.BigEndian.AppendUint32(nil, uint32(len(said)-4)), []byte(said), binary.BigEndian.AppendUint32(nil, crc32.ChecksumIEEE([]byte(said)))) // #nosec G115 -- a few letters
	return string(slices.Insert(b.Bytes(), header, chunk...))
}

func pictureName(salt, picture string) string {
	h := pictureHash(salt, int64(len(picture)))
	h.Write([]byte(picture))
	return hex.EncodeToString(h.Sum(nil))
}

func (p *prescription) showing(pictures ...string) *prescription {
	for _, one := range pictures {
		p.Pictures = append(p.Pictures, pictureName(*p.Salt, one))
	}
	return p
}

type papers struct {
	shop
	shelf *files.Shelf
}

func withPapers(t *testing.T) papers {
	s := setup(t)
	return papers{s, files.NewShelf(s.db, files.Folder(t.TempDir()))}
}

// gives is the code of the answer to a device that sends so many bytes as the picture with this name.
func (s papers) gives(t *testing.T, who db.Actor, n int, name string, size int, from io.Reader) string {
	t.Helper()
	err := s.TakePicture(t.Context(), who, s.shelf, idOf(event(n)), name, int64(size), from)
	if p, ok := errors.AsType[*problem.Problem](err); ok {
		return p.Code
	} else if err != nil {
		return "failed"
	}
	return "taken"
}

// atTill is a device that nobody has unlocked.
var atTill = db.Actor{Shop: 1, Device: 1}

const picturesKept = "select concat_ws(' ', (select count(*) from platform.file_object), (select string_agg(concat(prescription_id, ':', n, ':', device_id), ' ' order by id) from sale.sale_prescription_picture))"

func TestWhatAPrescriptionSaysOfItsPictures(t *testing.T) {
	var file struct {
		Pictures []struct{ Name, Salt, Bytes, Picture string }
	}
	text, err := os.ReadFile("../../../test/cases/prescription-seal.json")
	if err := errors.Join(err, json.Unmarshal(text, &file)); err != nil || len(file.Pictures) < 3 {
		t.Fatal(err, len(file.Pictures))
	}
	for _, one := range file.Pictures {
		equal(t, "POS-07/S171 "+one.Name, pictureName(one.Salt, one.Bytes), one.Picture)
	}
	plain := readPrescription([]byte(body(madeUp(1)))).seal(idOf(event(1)))
	a, b := `"`+strings.Repeat("a", 64)+`"`, `"`+strings.Repeat("b", 64)+`"`
	seals := map[string]string{}
	for _, one := range []struct {
		pictures   string
		isReadable bool
	}{
		{"[]", true}, {"[" + a + "]", true}, {"[" + a + "," + b + "]", true}, {"[" + b + "," + a + "]", true}, {"[" + a + "," + a + "," + b + "," + b + "]", true},
		{"[" + strings.Repeat(a+",", 4) + b + "]", false}, {"[null]", false}, {`["` + strings.Repeat("A", 64) + `"]`, false}, {`[""]`, false}, {a, false}, {"[1]", false},
	} {
		p := readPrescription([]byte(beside(body(madeUp(1)), `"pictures":`+one.pictures)))
		equal(t, "POS-07/S170 "+one.pictures, fmt.Sprint(p.Lines != nil), fmt.Sprint(one.isReadable))
		seal := p.seal(idOf(event(1)))
		if was, isThere := seals[seal]; one.isReadable && isThere || one.pictures == "[]" && seal != plain {
			t.Errorf("POS-07/S170 %s has the seal of %q", one.pictures, was)
		}
		seals[seal] = one.pictures
	}
	equal(t, "POS-07/S170 without a salt", fmt.Sprint(readPrescription([]byte(`{"lines":[1],"pictures":[`+a+`]}`)).Lines), "[]")
	bill, _ := takePrescription([]byte(`{"a":1,"pictures":[` + a + `],"prescription":` + inPaper + `}`))
	equal(t, "POS-07/S170 out of its own", string(bill), `{"a":1}`)
}

func TestWhichPictureIsTaken(t *testing.T) {
	s := withPapers(t)
	first, second, third := paperPicture(9), paperPicture(10), paperPicture(11)
	broken, large := first[:60], first+strings.Repeat("x", files.MaxSize)
	p := madeUp(1).showing(second, first, broken)
	other := madeUp(1).showing(large)
	other.PatientName = nil
	gives := func(what, want string, n int, name, picture string) {
		t.Helper()
		before := s.rows(t, picturesKept)
		equal(t, what, s.gives(t, atTill, n, name, len(picture), strings.NewReader(picture)), want)
		if want != "taken" {
			equal(t, what+": nothing is kept", s.rows(t, picturesKept), before)
		}
	}
	s.send(t, 1, event(1), "1", beside(body(p.in(bill(1, pieces(1, 1)), 1)), `"prescription":`+body(p)))
	s.send(t, 1, event(2), "2", body(bill(2, pieces(1, 1))))
	s.send(t, 1, event(1), "1", beside(body(p.in(bill(1, pieces(1, 1)), 1)), `"prescription":`+body(other)))
	gives("POS-07/S173 no prescription", "picture_not_taken", 2, p.Pictures[0], second)
	gives("POS-07/S173 it names another", "picture_not_taken", 1, pictureName(saltA, third), third)
	gives("POS-07/S173 other bytes", "picture_not_taken", 1, p.Pictures[0], third)
	gives("POS-07/S174 no whole picture", "invalid", 1, p.Pictures[2], broken)
	gives("POS-07/S174 too large", "invalid", 1, other.Pictures[0], large)
	equal(t, "POS-07/S175 the line is cut", s.gives(t, atTill, 1, p.Pictures[0], len(second), strings.NewReader(second[:len(second)-20])), "upload_slow")
	s.run(t, "create function public.fail_picture() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on sale.sale_prescription_picture for each row execute function public.fail_picture()")
	gives("POS-07/S175 the database refuses the row", "failed", 1, p.Pictures[0], second)
	s.run(t, "drop trigger fail on sale.sale_prescription_picture")
	gone := papers{s.shop, files.NewShelf(s.db, files.Folder(t.TempDir()+"/gone"))}
	equal(t, "POS-07/S175 no storage", gone.gives(t, atTill, 1, p.Pictures[0], len(second), strings.NewReader(second)), "failed")
	var begun, both sync.WaitGroup
	begun.Add(2)
	got := make([]string, 2)
	for i := range got { // both looked before either is kept
		both.Go(func() {
			got[i] = s.gives(t, atTill, 1, p.Pictures[0], len(second), atFirst(second, func() { begun.Done(); begun.Wait() }))
		})
	}
	both.Wait()
	gives("POS-07/S172 again", "taken", 1, p.Pictures[0], second)
	equal(t, "POS-07/S172 two at once, and again", fmt.Sprint(got, s.rows(t, picturesKept)), "[taken taken]1 1:1:1")
	equal(t, "POS-07/S172 sealed", s.rows(t, "select concat_ws(' ', kind, mime, octet_length(encryption_key), shop_id) from platform.file_object"), "prescription image/png 32 1")
	got[0] = s.gives(t, atTill, 1, p.Pictures[1], len(first), atFirst(first, func() {
		s.run(t, "update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'x' where id = 1")
	}))
	equal(t, "POS-07/S180 revoked meanwhile", got[0]+" "+s.rows(t, picturesKept), "device_revoked 1 1:1:1")
}

// atFirst is a picture that something happens before.
func atFirst(picture string, do func()) io.Reader {
	return io.MultiReader(readerFunc(func([]byte) (int, error) { do(); return 0, io.EOF }), strings.NewReader(picture))
}

type readerFunc func([]byte) (int, error)

func (f readerFunc) Read(p []byte) (int, error) { return f(p) }

func TestBillDoesNotWaitForItsPictures(t *testing.T) {
	s := withPapers(t)
	one, two := paperPicture(9), paperPicture(10)
	p, none := madeUp(1).showing(one, two), madeUp(1)
	p.No, none.No = nil, nil
	recorded := func(n int, b Bill, with *prescription) string {
		s.send(t, 1, event(n), fmt.Sprint(n), beside(body(b), `"prescription":`+body(with)))
		return s.rows(t, fmt.Sprintf("select coalesce(string_agg(why, ' ' order by why), 'none') from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id = '%s'", event(n)))
	}
	equal(t, "POS-07/S177 the reasons are as without pictures", recorded(1, p.in(bill(1, pieces(1, 1)), 1), p), recorded(2, none.in(bill(2, pieces(1, 1)), 2), none))
	recorded(3, none.in(bill(3, pieces(1, 1)), 3), p) // of another bill, or of somebody else
	shows := func(what string, n int, want string) {
		t.Helper()
		out, short := s.sees(t, what, n)
		equal(t, what, short+" "+body(out.Pictures), want)
	}
	shows("POS-07/S177 one that has not come does not help", 1, `came prescriptionNo [{"fileId":null},{"fileId":null}]`)
	for _, n := range []int{1, 3} {
		equal(t, "POS-07/S177 long after the bill", s.gives(t, atTill, n, p.Pictures[1], len(two), strings.NewReader(two)), "taken")
	}
	shows("POS-07/S176 POS-07/S177 in the order of the prescription, and the number can be read there", 1, `came [{"fileId":null},{"fileId":1}]`)
	shows("POS-07/S176 it names none", 2, "came prescriptionNo null")
	shows("POS-07/S176 POS-07/S177 that of another says nothing", 3, "other"+allMissing+" null")
	equal(t, "POS-07/S177 the reasons are the same after", s.rows(t, "select count(*)::text from sale.sale_check where sale_id = 1"), s.rows(t, "select count(*)::text from sale.sale_check where sale_id = 2"))
	for file, want := range map[int64]string{1: "true <nil>", 2: "false <nil>", 99: "false <nil>", 0: "false <nil>"} {
		may, err := s.SeePicture(t.Context(), till, file)
		equal(t, fmt.Sprintf("POS-07/S179 file %d", file), fmt.Sprint(may, " ", err), want)
	}

	opened, err := s.shelf.Open(t.Context(), till, files.Prescription, 1)
	if err != nil {
		t.Fatal(err)
	}
	defer opened.Close()
	if content, err := io.ReadAll(opened); err != nil || len(content) == 0 || bytes.Contains(content, []byte(takenAt)) || !bytes.HasPrefix(content, []byte("\x89PNG")) {
		t.Errorf("POS-07/S174 what is stored: %q, %v", content, err)
	}

	s.run(t, `insert into platform.audit_log (organization_id, legal_entity_id, shop_id, job, action, change, entity, entity_id, created_at, write_id)
		select organization_id, legal_entity_id, shop_id, job, action, change, entity, entity_id, now() - interval '1 hour', write_id from platform.audit_log, generate_series(1, 997) where entity = 'platform.file_object' and entity_id = 1 and change = 'insert'`)
	equal(t, "POS-07/S181 the last one of a day", s.gives(t, atTill, 1, p.Pictures[0], len(one), strings.NewReader(one)), "taken")
	err = s.TakePicture(t.Context(), atTill, s.shelf, idOf(event(3)), p.Pictures[0], int64(len(one)), strings.NewReader(one))
	if why, ok := errors.AsType[*problem.Problem](err); !ok || why.Code != "too_many_pictures" || why.Kind != problem.TooMany || why.Wait > 23*time.Hour || why.Wait < 22*time.Hour {
		t.Errorf("POS-07/S181 one more: %+v", err)
	}
}
