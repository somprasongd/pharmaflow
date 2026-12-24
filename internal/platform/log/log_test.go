package log_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	stdlog "log"
	"log/slog"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

const private = "สมหญิง ข้อมูลสมมติ Madeup-Name"

// written runs fn and returns what it left in the log files, as text and line by line.
func written(t *testing.T, fn func()) (string, []map[string]any) {
	t.Helper()
	dir := t.TempDir()
	done := log.Open(dir)
	fn()
	done()
	files, err := fs.Glob(os.DirFS(dir), "*.log")
	if err != nil || len(files) != 1 {
		t.Fatal(files, err)
	}
	text, err := fs.ReadFile(os.DirFS(dir), files[0])
	if err != nil {
		t.Fatal(err)
	}
	var lines []map[string]any
	for l := range strings.Lines(string(text)) {
		var m map[string]any
		if err := json.Unmarshal([]byte(l), &m); err != nil {
			t.Fatalf("%s: %v", l, err)
		}
		lines = append(lines, m)
	}
	return string(text), lines
}

func clean(t *testing.T, text string) {
	t.Helper()
	for _, word := range append(strings.Fields(private), "Madeup") {
		if strings.Contains(text, word) {
			t.Errorf("%q is in the log: %s", word, text)
		}
	}
}

// broken is an error that breaks when somebody asks what is inside it.
type broken struct{ inner error }

func (b *broken) Error() string { return private + b.inner.Error() }
func (b *broken) Unwrap() error { return b.inner }

func TestErr(t *testing.T) {
	refused := &pgconn.PgError{Severity: "ERROR", Code: "23505", Message: private, Detail: "Key (name)=(" + private + ")", Where: private, ConstraintName: "customer_name_key"}
	known := errors.New("db: there is no such shop")
	log.Known(known)
	for _, c := range []struct {
		name string
		err  error
		want []string
	}{
		{"log/S8 a refused statement", fmt.Errorf("save %s: %w", private, refused), []string{`"code":"23505"`, `"constraint":"customer_name_key"`, "*pgconn.PgError"}},
		{"log/S8 a name that is not a constraint", &pgconn.PgError{Code: private, ConstraintName: private}, []string{"*pgconn.PgError"}},
		{"log/S8 any other error", errors.New(private), []string{"*errors.errorString"}},
		{"log/S8 several errors", errors.Join(errors.New(private), fmt.Errorf("%s %w", private, context.DeadlineExceeded)), []string{"*errors.joinError", "context deadline exceeded"}},
		{"log/S8 a file with a name in its path", &fs.PathError{Op: "open", Path: private, Err: fs.ErrNotExist}, []string{"*fs.PathError", "file does not exist"}},
		{"log/S8 an error of our own with a fixed text", fmt.Errorf("%s: %w", private, known), []string{"db: there is no such shop"}},
		{"log/S8 an error that breaks", (*broken)(nil), []string{"*log_test.broken"}},
		{"log/S8 no error", nil, []string{`"error"`}},
	} {
		t.Run(c.name, func(t *testing.T) {
			text, lines := written(t, func() { log.Error(t.Context(), "it failed", log.Err(c.err)) })
			clean(t, text)
			if len(lines) != 1 || lines[0]["msg"] != "it failed" || lines[0]["level"] != "ERROR" {
				t.Error(text)
			}
			for _, w := range c.want {
				if !strings.Contains(text, w) {
					t.Errorf("%s is not in %s", w, text)
				}
			}
		})
	}
}

type patient struct{ Name string }

func breaks(value any) (err error) {
	defer func() { err = log.Caught(recover()) }()
	panic(value)
}

func TestCaught(t *testing.T) {
	for _, c := range []struct {
		name  string
		value any
		want  string
	}{
		{"log/S9 a text", private, `"string"`},
		{"log/S9 a value of a module", patient{private}, `"log_test.patient"`},
		{"log/S9 an error", &pgconn.PgError{Code: "22P02", Message: private}, `"code":"22P02"`},
	} {
		t.Run(c.name, func(t *testing.T) {
			err := breaks(c.value)
			clean(t, err.Error())
			text, _ := written(t, func() { log.Error(t.Context(), "it broke", log.Err(err)) })
			clean(t, text)
			if !strings.Contains(text, c.want) || !strings.Contains(text, "log_test.breaks (log_test.go:") {
				t.Errorf("%s and the place are not in %s", c.want, text)
			}
		})
	}
}

func TestAroundTheLog(t *testing.T) {
	for name, write := range map[string]func(){
		"slog":    func() { slog.Error(private, "name", private, private, 1) },
		"with":    func() { slog.With("name", private).WithGroup(private).Info("x", slog.Group(private, "a", private)) },
		"std log": func() { stdlog.Print(private) },
		"library": func() { _, _ = fmt.Fprintln(log.Library(), private) },
	} {
		t.Run("log/S10 "+name, func(t *testing.T) {
			text, lines := written(t, write)
			clean(t, text)
			if len(lines) != 1 || !strings.Contains(text, "TestAroundTheLog") || !strings.Contains(text, "log_test.go:") {
				t.Errorf("one line has to say where it came from: %s", text)
			}
		})
	}
}

func TestOnlyFixedText(t *testing.T) {
	t.Run("log/S11 a text that is put together while running does not compile", func(t *testing.T) {
		for name, fn := range map[string]any{"Error": log.Error, "Info": log.Info} {
			// The rules of the language: a string value is not assignable, and nobody outside can name the type to convert it.
			msg := reflect.TypeOf(fn).In(1)
			if reflect.TypeFor[string]().AssignableTo(msg) || msg.PkgPath() == "" || msg.Name() != strings.ToLower(msg.Name()) {
				t.Errorf("%s takes any text as its message: %s", name, msg)
			}
		}
		attr := reflect.TypeFor[log.Attr]()
		for i := range attr.NumField() {
			if attr.Field(i).IsExported() {
				t.Errorf("anybody can fill in %s", attr.Field(i).Name)
			}
		}
	})
	t.Run("log/S11 a value that is not what it should be", func(t *testing.T) {
		log.Routes("/api/customers/:id")
		for _, a := range []log.Attr{
			log.Version(private), log.Version("0812345678"), log.Version("1.2.3 " + private),
			log.Listen(private), log.Listen("Madeup-Name:80"), log.Listen("127.0.0.1:Madeup"),
			log.Route("GET", "/api/customers/"+private), log.Route(private, "/api/customers/:id"), {},
		} {
			text, lines := written(t, func() { log.Info(t.Context(), "started", a) })
			clean(t, text)
			if len(lines) != 1 || strings.Contains(text, "0812345678") {
				t.Error(text)
			}
		}
	})
	t.Run("log/S11 a value that is right", func(t *testing.T) {
		log.Routes("/api/customers/:id")
		text, _ := written(t, func() {
			log.Info(t.Context(), "started", log.Version("1.2.3-rc.1"), log.Listen("127.0.0.1:8080"), log.Route("GET", "/api/customers/:id"))
			log.Info(t.Context(), "started", log.Version("dev"), log.Listen(":8443"), log.Listen("localhost:80"), log.Listen("[::1]:80"))
		})
		for _, want := range []string{`"1.2.3-rc.1"`, `"dev"`, `"127.0.0.1:8080"`, `":8443"`, `"localhost:80"`, `"[::1]:80"`, `"GET /api/customers/:id"`} {
			if !strings.Contains(text, want) {
				t.Errorf("%s is not in %s", want, text)
			}
		}
	})
}

func TestRequest(t *testing.T) {
	t.Run("log/S12 lines of one request share a number", func(t *testing.T) {
		a, b := log.WithRequest(t.Context()), log.WithRequest(t.Context())
		_, lines := written(t, func() {
			log.Error(a, "one")
			log.Error(a, "two")
			log.Error(b, "three")
			log.Error(t.Context(), "four")
		})
		var ids []any
		for _, l := range lines {
			ids = append(ids, l["requestId"])
		}
		if id := log.RequestID(a); id == "" || id == log.RequestID(b) || !slices.Equal(ids, []any{id, id, log.RequestID(b), nil}) {
			t.Error(ids)
		}
	})
}
