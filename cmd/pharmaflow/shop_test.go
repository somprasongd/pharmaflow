package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

func TestCreateShop(t *testing.T) {
	const phrase = "ประโยคสมมติสำหรับทดสอบ"
	d := dbtest.New(t)
	t.Setenv("PF_DATABASE_URL", asServer(t, d.Owner.Config().ConnConfig.Database))
	defer func() { stdin = os.Stdin }()
	shops := func() (n int) {
		if err := d.Owner.QueryRow(t.Context(), "select count(*) from org.shop").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	try := func(from io.Reader, args ...string) (code int, said string) {
		var out bytes.Buffer
		stdin = from
		code = run(t.Context(), append([]string{"create-shop"}, args...), &out, &out)
		if strings.Contains(out.String(), phrase) {
			t.Error("SYS-03/S27 the password is on the screen")
		}
		return code, out.String()
	}
	lines := func(password, again string) io.Reader {
		return strings.NewReader("กลุ่มสมมติ\nบริษัทสมมติ\r\nร้านสมมติ\nสมมติ เจ้าของ\nmade-up\n" + password + "\n" + again)
	}
	for name, c := range map[string]struct {
		from io.Reader
		args []string
		code int
		want string
	}{
		"as an argument":     {lines(phrase, phrase), []string{phrase}, 2, "วิธีใช้"},
		"as a flag":          {lines(phrase, phrase), []string{"--password=" + phrase}, 2, "วิธีใช้"},
		"nobody answers":     {strings.NewReader(""), nil, 1, "ข้อมูลไม่ครบ"},
		"it ends early":      {strings.NewReader("a\nb\nc\nd\ne\n" + phrase + "\n"), nil, 1, "ข้อมูลไม่ครบ"},
		"an empty password":  {lines("", "\n"), nil, 1, "อย่างน้อย 15"},
		"a short password":   {lines("สั้นไป", "สั้นไป"), nil, 1, "อย่างน้อย 15"},
		"not the same twice": {lines(phrase, phrase+"x"), nil, 1, "ไม่ตรงกัน"},
	} {
		if code, said := try(c.from, c.args...); code != c.code || !strings.Contains(said, c.want) || shops() != 0 {
			t.Errorf("SYS-03/S33 %s: %d %s, %d shops", name, code, said, shops())
		}
	}
	if code, said := try(lines(phrase, phrase)); code != 0 || !strings.Contains(said, "สร้างร้านแล้ว") || shops() != 1 {
		t.Errorf("SYS-03/S31 %d %s, %d shops", code, said, shops())
	}
	if code, said := try(lines(phrase, phrase)); code != 1 || !strings.Contains(said, "มีร้านอยู่แล้ว") || shops() != 1 {
		t.Errorf("SYS-03/S32 %d %s, %d shops", code, said, shops())
	}
	// Ctrl+C while it waits for an answer.
	ctx, stop := context.WithCancel(t.Context())
	never, end := io.Pipe()
	defer end.Close()
	stdin = never
	time.AfterFunc(50*time.Millisecond, stop)
	if _, err := line(ctx, io.Discard, true); !errors.Is(err, errUnfinished) {
		t.Errorf("SYS-03/S33 stopped: %v", err)
	}
}
