package log_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	stdlog "log"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"testing/synctest"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/somprasongd/pharmaflow/internal/platform/log"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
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
	for _, word := range append(strings.Fields(private), "Madeup", "madeup_name") {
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
	known := errors.New(private) // the log shows the text from the source code, not this one
	log.Known(known, "there is no such shop")
	deep := errors.New(private)
	for range 100 {
		deep = fmt.Errorf("%s: %w", private, deep)
	}
	for _, c := range []struct {
		name string
		err  error
		want []string
	}{
		{"log/S8 a refused statement", fmt.Errorf("save %s: %w", private, refused), []string{`"code":"23505"`, `"constraint":"customer_name_key"`, "*pgconn.PgError"}},
		{"log/S8 a name that is not a constraint", &pgconn.PgError{Code: private, ConstraintName: private}, []string{"*pgconn.PgError"}},
		{"log/S8 a value as the name of a constraint", &pgconn.PgError{Code: "23514", ConstraintName: "madeup_name", Routine: "exec_stmt_raise"}, []string{`"code":"23514"`}},
		{"log/S8 a value as a code", &pgconn.PgError{Code: "SOMCH", Routine: "exec_stmt_raise"}, []string{`"code":"unknown"`}},
		{"log/S8 any other error", errors.New(private), []string{"*errors.errorString"}},
		{"log/S8 several errors", errors.Join(errors.New(private), fmt.Errorf("%s %w", private, context.DeadlineExceeded)), []string{"*errors.joinError", "context deadline exceeded"}},
		{"log/S8 a file with a name in its path", &fs.PathError{Op: "open", Path: private, Err: fs.ErrNotExist}, []string{"*fs.PathError", "file does not exist"}},
		{"log/S8 an error of our own with a fixed text", fmt.Errorf("%s: %w", private, known), []string{"there is no such shop"}},
		{"log/S8 the operating system refuses", &fs.PathError{Op: "open", Path: private, Err: syscall.Errno(2)}, []string{`"errno":2`, `"system":"`}},
		{"log/S8 a very deep error", deep, []string{"*fmt.wrapError"}},
		{"log/S8 an error that breaks", (*broken)(nil), []string{"*log_test.broken"}},
		{"log/S8 no error", nil, []string{`"error"`}},
	} {
		t.Run(c.name, func(t *testing.T) {
			text, lines := written(t, func() { log.Error(t.Context(), "it failed", log.Err(c.err)) })
			clean(t, text)
			if len(lines) != 1 || lines[0]["msg"] != "it failed" || lines[0]["level"] != "ERROR" {
				t.Error(text)
			}
			if strings.Count(text, "wrapError") > 20 {
				t.Error("the line grows with the error:", text)
			}
			for _, w := range c.want {
				if !strings.Contains(text, w) {
					t.Errorf("%s is not in %s", w, text)
				}
			}
		})
	}
}

func TestCodesOfRaise(t *testing.T) {
	for _, code := range []string{"P0001", "P0002", "0A000", "22023", "23502", "23503", "23505", "23514", "23P01", "42501", "55000"} {
		t.Run("log/S22 raise with the code "+code, func(t *testing.T) {
			text, _ := written(t, func() {
				log.Error(t.Context(), "it failed", log.Err(&pgconn.PgError{Code: code, Message: private, Routine: "exec_stmt_raise"}))
			})
			clean(t, text)
			if !strings.Contains(text, `"code":"`+code+`"`) {
				t.Error(text)
			}
		})
	}
}

func TestFullSharedMemory(t *testing.T) {
	const says = "postgres: the shared memory is full, not the disk"
	const message = `could not resize shared memory segment "/PostgreSQL.1804289383" to 4194304 bytes: No space left on device`
	for _, c := range []struct {
		name string
		err  *pgconn.PgError
		want bool
	}{
		{"it is full", &pgconn.PgError{Code: "53100", Message: message}, true},
		{"the disk is full", &pgconn.PgError{Code: "53100", Message: `could not extend file "base/5/16387": No space left on device`}, false},
		{"raise says it", &pgconn.PgError{Code: "53100", Message: message, Routine: "exec_stmt_raise"}, false},
	} {
		t.Run("log/S20 "+c.name, func(t *testing.T) {
			text, _ := written(t, func() { log.Error(t.Context(), "it failed", log.Err(c.err)) })
			if strings.Contains(text, says) != c.want {
				t.Error(text)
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

func breaksAgain() {
	defer func() {
		var p *patient
		_ = p.Name // breaks while the first panic is on its way
	}()
	panic(private)
}

func TestTwoPanics(t *testing.T) {
	t.Run("log/S9 a panic inside a panic", func(t *testing.T) {
		var err error
		func() {
			defer func() { err = log.Caught(recover()) }()
			breaksAgain()
		}()
		text, _ := written(t, func() { log.Error(t.Context(), "it broke", log.Err(err)) })
		clean(t, text)
		if !strings.Contains(text, `"panic":"runtime.errorString"`) && !strings.Contains(text, `"panic":"runtime.errorAddressString"`) || !strings.Contains(text, `"stack":["`+"github.com/somprasongd/pharmaflow/internal/platform/log_test.breaksAgain.func1 ") {
			t.Errorf("the type and the first place must be those of the second panic: %s", text)
		}
	})
	t.Run("log/S10 a line while a panic is on its way", func(t *testing.T) {
		text, _ := written(t, func() {
			defer func() { _ = recover() }()
			defer func() { slog.Error(private) }()
			panic(private)
		})
		clean(t, text)
		if !strings.Contains(text, `"at":["github.com/somprasongd/pharmaflow/internal/platform/log_test.TestTwoPanics.func2.1.2 `) {
			t.Errorf("the first place must be the one that wrote: %s", text)
		}
	})
}

func TestSameLineAgain(t *testing.T) {
	odd := func(n int) log.Attr { return log.Err(&pgconn.PgError{Code: fmt.Sprintf("%05d", n)}) }
	count := func(lines []map[string]any, msg string) (n int) {
		for _, l := range lines {
			if l["msg"] == msg {
				n++
			}
		}
		return n
	}
	left := func(lines []map[string]any) (all []any) {
		for _, l := range lines {
			if l["leftOut"] != nil {
				all = append(all, l["like"], l["leftOut"], l["level"], l["error"].(map[string]any)["code"])
			}
		}
		return all
	}
	t.Run("log/S15 the count comes when the program ends", func(t *testing.T) {
		_, lines := written(t, func() {
			for range 100 {
				log.Error(log.WithRequest(t.Context()), "it failed", odd(1))
			}
			log.Error(t.Context(), "it failed", odd(2))
			log.Info(t.Context(), "something else")
		})
		if count(lines, "it failed") != 6 || count(lines, "something else") != 1 || !slices.Equal(left(lines), []any{"it failed", 95.0, "ERROR", "00001"}) {
			t.Error(lines)
		}
	})
	t.Run("log/S15 errors with several known texts are one kind", func(t *testing.T) {
		_, lines := written(t, func() {
			for range 50 {
				log.Error(t.Context(), "it failed", log.Err(errors.Join(context.Canceled, fs.ErrNotExist, fs.ErrClosed, io.EOF)))
			}
		})
		if count(lines, "it failed") != 5 || len(lines) != 6 {
			t.Error(lines)
		}
	})
	t.Run("log/S15 every line is there when the program is about to end", func(t *testing.T) {
		screen, err := os.Create(filepath.Join(t.TempDir(), "stderr"))
		if err != nil {
			t.Fatal(err)
		}
		defer screen.Close()
		old := os.Stderr
		defer func() { os.Stderr = old }()
		os.Stderr = screen
		log.Open(t.TempDir())()
		for range 20 {
			log.Error(t.Context(), "it failed", odd(1))
		}
		text, err := fs.ReadFile(os.DirFS(filepath.Dir(screen.Name())), "stderr")
		if n := strings.Count(string(text), "it failed"); err != nil || n != 20 {
			t.Errorf("%d lines %v", n, err)
		}
	})
	t.Run("log/S15 the count comes when the minute ends", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			dir := t.TempDir()
			defer log.Open(dir)()
			read := func() (lines []map[string]any) {
				text, err := fs.ReadFile(os.DirFS(dir), "pharmaflow-000001.log")
				if err != nil {
					t.Fatal(err)
				}
				for l := range strings.Lines(string(text)) {
					var m map[string]any
					if err := json.Unmarshal([]byte(l), &m); err != nil {
						t.Fatal(err)
					}
					lines = append(lines, m)
				}
				return lines
			}
			for range 8 {
				log.Error(t.Context(), "it failed", odd(1))
			}
			time.Sleep(59 * time.Second)
			synctest.Wait()
			if lines := read(); len(lines) != 5 {
				t.Error("too early:", lines)
			}
			time.Sleep(2 * time.Second)
			synctest.Wait()
			if lines := read(); len(lines) != 6 || !slices.Equal(left(lines), []any{"it failed", 3.0, "ERROR", "00001"}) {
				t.Error(lines)
			}
			for range 5 { // the next minute starts anew
				log.Error(t.Context(), "it failed", odd(1))
			}
			time.Sleep(2 * time.Minute)
			synctest.Wait()
			if lines := read(); len(lines) != 11 {
				t.Error(lines)
			}
		})
	})
	t.Run("log/S15 many at the same time", func(t *testing.T) {
		_, lines := written(t, func() {
			var wg sync.WaitGroup
			for range 20 {
				wg.Go(func() {
					for range 50 {
						log.Error(t.Context(), "it failed", odd(1))
					}
				})
			}
			soon.Ended(t, "all that write to the log", wg.Wait)
		})
		if count(lines, "it failed") != 5 || !slices.Equal(left(lines), []any{"it failed", 995.0, "ERROR", "00001"}) {
			t.Error(lines)
		}
	})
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
		routes := log.NewRoutes("/api/customers/:id", "/"+private, private)
		for _, a := range []log.Attr{
			log.Version(private), log.Version("0812345678"), log.Version("1.2.3 " + private),
			log.Listen(private), log.Listen("Madeup-Name:80"), log.Listen("127.0.0.1:Madeup"),
			routes.Route("GET", "/api/customers/"+private), routes.Route(private, "/api/customers/:id"), routes.Route("GET", "/"+private), routes.Route("GET", private),
			log.Status(812345678), {},
			log.Page("812345678"), log.Page(private),
			log.Job(private), log.Job("sale.sold " + private), log.Job("sale.sold\n0812345678"), log.Job("0812345678.sold"), log.Job("Madeup.sold"),
		} {
			text, lines := written(t, func() { log.Info(t.Context(), "started", a) })
			clean(t, text)
			if len(lines) != 1 || strings.Contains(text, "812345678") {
				t.Error(text)
			}
		}
	})
	t.Run("log/S11 a status that HTTP does not have", func(t *testing.T) {
		for _, code := range []int{-1, 0, 99, 600, 812345678} {
			if text, _ := written(t, func() { log.Info(t.Context(), "started", log.Status(code)) }); !strings.Contains(text, `"status":"unknown"`) {
				t.Error(code, text)
			}
		}
	})
	t.Run("log/S11 a value that is right", func(t *testing.T) {
		routes := log.NewRoutes("/api/customers/:id")
		text, _ := written(t, func() {
			log.Info(t.Context(), "started", log.Version("1.2.3-rc.1"), log.Listen("127.0.0.1:8080"), routes.Route("GET", "/api/customers/:id"), log.Status(501), log.Status(100), log.Status(599))
			log.Info(t.Context(), "started", log.Version("dev"), log.Listen(":8443"), log.Listen("localhost:80"), log.Listen("[::1]:80"))
			log.Info(t.Context(), "started", log.Job("sale.close_month"))
		})
		for _, want := range []string{`"1.2.3-rc.1"`, `"dev"`, `"127.0.0.1:8080"`, `":8443"`, `"localhost:80"`, `"[::1]:80"`, `"GET /api/customers/:id"`, `"status":501`, `"status":100`, `"status":599`, `"job":"sale.close_month"`} {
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
