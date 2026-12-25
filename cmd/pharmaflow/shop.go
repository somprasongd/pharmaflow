package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/term"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// stdin is where create-shop reads the answers. A test has its own.
var stdin io.Reader = os.Stdin

var (
	errUnfinished = errors.New("ข้อมูลไม่ครบ จึงไม่ได้สร้างอะไร")
	errNotSame    = errors.New("รหัสผ่านสองครั้งไม่ตรงกัน จึงไม่ได้สร้างอะไร")
)

// createShop makes the first shop of a new database. It asks for the password: an argument would stay in the history
// of the shell and in the list of processes.
func createShop(ctx context.Context, stdout io.Writer) error {
	return within(ctx, "PF_DATABASE_URL", func(pool *pgxpool.Pool) error {
		if err := db.Check(ctx, pool); err != nil {
			return err
		}
		f, err := firstShop(ctx, stdout)
		if err != nil {
			return err
		}
		if _, err = org.New(db.New(pool)).CreateFirstShop(ctx, f); err == nil {
			_, _ = fmt.Fprintln(stdout, "สร้างร้านแล้ว เปิดโปรแกรมแล้วเข้าใช้ด้วยชื่อเข้าใช้กับรหัสผ่านนี้")
		}
		if p, ok := errors.AsType[*problem.Problem](err); ok {
			lines := []string{p.Message}
			for _, field := range p.Fields {
				lines = append(lines, "- "+field.Message)
			}
			return errors.New(strings.Join(lines, "\n"))
		}
		return err
	})
}

func firstShop(ctx context.Context, stdout io.Writer) (f org.FirstShop, err error) {
	var again string
	for _, one := range []struct {
		question string
		secret   bool
		answer   *string
	}{
		{"ชื่อกิจการ", false, &f.Organization}, {"ชื่อนิติบุคคลหรือเจ้าของกิจการ", false, &f.LegalEntity}, {"ชื่อสาขา", false, &f.Shop}, {"ชื่อเจ้าของที่ใช้ในโปรแกรม", false, &f.Owner},
		{"ชื่อเข้าใช้ (a-z 0-9 . _ -)", false, &f.Login}, {"รหัสผ่าน อย่างน้อย 15 ตัวอักษร จะไม่แสดงบนจอ", true, &f.Password}, {"รหัสผ่านอีกครั้ง", true, &again},
	} {
		_, _ = fmt.Fprint(stdout, one.question+": ")
		if *one.answer, err = line(ctx, stdout, one.secret); err != nil {
			return f, err
		}
	}
	if again != f.Password {
		return f, errNotSame
	}
	return f, nil
}

// line reads one answer. Ctrl+C ends it at once, and the terminal shows again what is typed.
func line(ctx context.Context, stdout io.Writer, secret bool) (text string, err error) {
	read := oneLine
	if file, ok := stdin.(*os.File); ok && secret && term.IsTerminal(int(file.Fd())) {
		fd := int(file.Fd())
		state, err := term.GetState(fd)
		if err != nil {
			return "", err
		}
		defer func() { _ = term.Restore(fd, state); _, _ = fmt.Fprintln(stdout) }()
		read = func(io.Reader) (string, error) {
			text, err := term.ReadPassword(fd)
			return string(text), err
		}
	}
	type answer struct {
		text string
		err  error
	}
	done := make(chan answer, 1)
	go func() { text, err := read(stdin); done <- answer{text, err} }()
	select {
	case a := <-done:
		if errors.Is(a.err, io.EOF) {
			return "", errUnfinished
		}
		return a.text, a.err
	case <-ctx.Done():
		return "", errUnfinished
	}
}

// oneLine takes no more than the line: what comes after it may be a password that is read in another way.
func oneLine(from io.Reader) (string, error) {
	var text []byte
	for one := make([]byte, 1); ; {
		n, err := from.Read(one)
		if n == 1 && one[0] == '\n' || errors.Is(err, io.EOF) && len(text) > 0 {
			return strings.TrimSuffix(string(text), "\r"), nil
		}
		if err != nil {
			return "", err
		}
		text = append(text, one[:n]...)
	}
}
