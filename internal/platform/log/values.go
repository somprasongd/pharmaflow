package log

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Attr is one value of a line. Only the functions in this file make one, so this file is the whole list
// of what a log can hold. A new function must check its value here, and may not take a text that a
// person typed. An id of a customer is personal data too.
type Attr struct{ attr slog.Attr }

const unknown = "unknown"

var release = regexp.MustCompile(`^(dev|v?\d{1,4}\.\d{1,4}\.\d{1,4}(-(alpha|beta|rc)\.\d{1,3})?)$`)

// Version is the version of this program.
func Version(v string) Attr {
	if !release.MatchString(v) {
		v = unknown
	}
	return Attr{slog.String("version", v)}
}

var pageRelease = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)

// Page is the version of a web page, which the build makes from its files (web/vite.config.ts).
func Page(v string) Attr {
	if !pageRelease.MatchString(v) {
		v = unknown
	}
	return Attr{slog.String("page", v)}
}

// Device is the number of a till or browser that a shop signed in, never its name: a person typed that.
func Device(id int64) Attr { return Attr{slog.Int64("device", id)} }

// Listen is the address that the server listens on: a number or localhost, but not another name.
func Listen(address string) Attr {
	host, port, err := net.SplitHostPort(address)
	_, notPort := strconv.ParseUint(port, 10, 16)
	_, notIP := netip.ParseAddr(host)
	if err != nil || notPort != nil || strings.Contains(host, "%") || host != "" && host != "localhost" && notIP != nil {
		address = unknown
	}
	return Attr{slog.String("listen", address)}
}

// Routes are the patterns of a server, such as /api/products/:id. They do not change once the server
// is made.
type Routes struct{ patterns map[string]bool }

var routePattern = regexp.MustCompile(`^[/*][A-Za-z0-9/:*+?._-]{0,199}$`)

// NewRoutes takes the patterns that the router knows, never the address of a request. One that does not
// look like a pattern is left out.
func NewRoutes(patterns ...string) Routes {
	known := map[string]bool{}
	for _, p := range patterns {
		if routePattern.MatchString(p) {
			known[p] = true
		}
	}
	return Routes{known}
}

// Route is the pattern that a request matched, never its address: that can hold a name.
func (r Routes) Route(method, pattern string) Attr {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete, http.MethodOptions:
	default:
		method = unknown
	}
	if !r.patterns[pattern] {
		pattern = unknown
	}
	return Attr{slog.String("route", method+" "+pattern)}
}

// Status is a status of HTTP.
func Status(code int) Attr {
	if code < 100 || code > 599 {
		return Attr{slog.String("status", unknown)}
	}
	return Attr{slog.Int("status", code)}
}

// Free is how much space a disk has left, in MB.
func Free(bytes uint64) Attr { return Attr{slog.Uint64("freeMB", bytes>>20)} }

var jobKind = regexp.MustCompile(`^[a-z]{1,30}\.[a-z_]{1,60}$`)

// Count is how many of something there are, for numbers that say nothing about sales or customers.
func Count(what message, n int64) Attr { return Attr{slog.Int64(string(what), n)} }

// IsJob reports whether Job writes the kind as it is.
func IsJob(kind string) bool { return jobKind.MatchString(kind) }

// Job is the kind of a job in the background, such as sale.sold. The row that it is about stays out.
func Job(kind string) Attr {
	if !IsJob(kind) {
		kind = unknown
	}
	return Attr{slog.String("job", kind)}
}

// fixed holds the errors that Err can name, each with a text from source code.
var fixed = struct {
	sync.RWMutex
	texts map[error]string
}{texts: map[error]string{}}

func init() {
	for _, err := range []error{
		context.Canceled, context.DeadlineExceeded,
		io.EOF, io.ErrUnexpectedEOF, io.ErrClosedPipe, net.ErrClosed,
		fs.ErrNotExist, fs.ErrExist, fs.ErrPermission, fs.ErrClosed,
		sql.ErrNoRows, pgx.ErrTooManyRows, pgx.ErrTxClosed, pgx.ErrTxCommitRollback,
	} {
		fixed.texts[err] = err.Error()
	}
}

// Known lets Err name an error of our own that is declared once with errors.New. The log shows text and
// not what the error says.
func Known(err error, text message) {
	fixed.Lock()
	defer fixed.Unlock()
	fixed.texts[err] = string(text)
}

// raise is a raise in a function of a migration: the function and its text there, with a % for each value.
type raise struct{ function, text string }

var raises = struct {
	sync.RWMutex
	forms map[raise]*regexp.Regexp
}{forms: map[raise]*regexp.Regexp{}}

// KnownRaise lets Err name a raise of a function of our own, such as platform.trace. Text is what the
// migration says, with a % for each value. The log shows that text and not the message with the values.
func KnownRaise(function, text message) {
	raises.Lock()
	defer raises.Unlock()
	form := strings.ReplaceAll(regexp.QuoteMeta(string(text)), "%", ".*")
	raises.forms[raise{string(function), string(text)}] = regexp.MustCompile(`(?s)^` + form + `$`)
}

// raisedIn is the first line of the context. PostgreSQL writes it itself, so no row can change it.
var raisedIn = regexp.MustCompile(`^PL/pgSQL function ([a-z_]+\.[a-z_]+)\([^\n]*\) line [0-9]+ at RAISE(\n|$)`)

// raisedBy is the function whose raise this is, with its schema, or nothing.
func raisedBy(pg *pgconn.PgError) string {
	if m := raisedIn.FindStringSubmatch(pg.Where); Raised(pg) && m != nil {
		return m[1]
	}
	return ""
}

// raisedText is the text of the migration for a raise that is known, or nothing.
func raisedText(pg *pgconn.PgError) string {
	raises.RLock()
	defer raises.RUnlock()
	function := raisedBy(pg)
	for r, form := range raises.forms {
		if r.function == function && form.MatchString(pg.Message) {
			return r.function + ": " + r.text
		}
	}
	return ""
}

var sharedMemory = regexp.MustCompile(`^could not resize shared memory segment "[^"]*" to [0-9]+ bytes: No space left on device$`)

// SharedMemoryFull reports whether PostgreSQL ran out of shared memory. The code is that of a full disk.
func SharedMemoryFull(pg *pgconn.PgError) bool {
	return pg.Code == "53100" && !Raised(pg) && sharedMemory.MatchString(pg.Message)
}

var (
	sqlState   = regexp.MustCompile(`^[0-9A-Z]{5}$`)
	constraint = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,62}$`)
)

// raised are the codes that raise may give. Any other one can be a value of five characters.
var raised = map[string]bool{
	"P0001": true, // raise without a code
	"P0002": true, // no data found
	"0A000": true, // not supported
	"22023": true, // wrong parameter
	"23502": true, // not null
	"23503": true, // foreign key
	"23505": true, // unique
	"23514": true, // check
	"23P01": true, // exclusion
	"42501": true, // no rights
	"55000": true, // not in the right state
}

// Raised reports whether SQL made the error with raise. All of it, also the code, can then come from a row.
func Raised(pg *pgconn.PgError) bool { return pg.Routine == "exec_stmt_raise" }

// Code is the code of the error, or nothing if it may be something else.
func Code(pg *pgconn.PgError) string {
	if !sqlState.MatchString(pg.Code) || Raised(pg) && !raised[pg.Code] {
		return ""
	}
	return pg.Code
}

// Constraint is the name of the constraint that a row broke, or nothing.
func Constraint(pg *pgconn.PgError) string {
	if Raised(pg) || !constraint.MatchString(pg.ConstraintName) {
		return ""
	}
	return pg.ConstraintName
}

// Err says what kind of error it is without its text, which can quote a row, a file name or a request.
// It keeps the types in the chain, the texts that are known to be fixed (Known, KnownRaise), the code and
// the constraint of PostgreSQL, the number of an operating system error, and where a panic happened.
func Err(err error) Attr {
	var attrs []slog.Attr
	// An error with a bug of its own must not stop the work, so each part stands alone.
	part := func(look func()) {
		defer func() { _ = recover() }()
		look()
	}
	var types []string
	part(func() { chain(err, &types) })
	attrs = append(attrs, slog.Any("types", types))
	part(func() {
		fixed.RLock()
		defer fixed.RUnlock()
		var texts []string
		for f, text := range fixed.texts {
			if errors.Is(err, f) {
				texts = append(texts, text)
			}
		}
		if pg, ok := errors.AsType[*pgconn.PgError](err); ok {
			if text := raisedText(pg); text != "" {
				texts = append(texts, text)
			}
			if SharedMemoryFull(pg) {
				texts = append(texts, "postgres: the shared memory is full, not the disk")
			}
		}
		slices.Sort(texts)
		if texts != nil {
			attrs = append(attrs, slog.Any("texts", texts))
		}
	})
	part(func() {
		if pg, ok := errors.AsType[*pgconn.PgError](err); ok {
			attrs = append(attrs, slog.String("code", cmp.Or(Code(pg), unknown)))
			if name := Constraint(pg); name != "" {
				attrs = append(attrs, slog.String("constraint", name))
			}
		}
	})
	part(func() {
		if no, ok := errors.AsType[syscall.Errno](err); ok {
			attrs = append(attrs, slog.Uint64("errno", uint64(no)), slog.String("system", no.Error()))
		}
	})
	part(func() {
		if c, ok := errors.AsType[*caught](err); ok {
			attrs = append(attrs, slog.String("panic", fmt.Sprintf("%T", c.value)), slog.Any("stack", c.stack))
		}
	})
	return Attr{slog.GroupAttrs("error", attrs...)}
}

const deepest = 20 // types or places in one line, so that a line cannot grow without limit

func chain(err any, types *[]string) {
	if err == nil || len(*types) == deepest {
		return
	}
	*types = append(*types, fmt.Sprintf("%T", err))
	switch e := err.(type) {
	case interface{ Unwrap() error }:
		chain(e.Unwrap(), types)
	case interface{ Unwrap() []error }:
		for _, inner := range e.Unwrap() {
			chain(inner, types)
		}
	}
}

// caught is a panic. Its value stays out of the text.
type caught struct {
	value any
	stack []string
}

func (c *caught) Error() string { return "panic: " + strings.Join(c.stack[:min(1, len(c.stack))], "") }
func (c *caught) Unwrap() error { err, _ := c.value.(error); return err }

// Caught turns what recover returned into an error that remembers where it happened. Call it in the
// deferred function itself.
func Caught(value any) error { return &caught{value, stack(true)} }

func at() Attr { return Attr{slog.Any("at", stack(false))} }

// stack returns the places in the code that led here, or to the last panic, without values. What this
// package and the packages for logging do themselves is left out.
func stack(panicked bool) []string {
	pc := make([]uintptr, 64)
	frames := runtime.CallersFrames(pc[:runtime.Callers(2, pc)])
	var places []string
	for more := true; more; {
		var f runtime.Frame
		f, more = frames.Next()
		if f.Function == "runtime.gopanic" {
			// The first one is the panic that recover returned. Below it may be one that it replaced.
			panicked = false
			continue
		}
		if panicked || places == nil && ownFrame(f.Function) {
			continue
		}
		if len(places) < deepest {
			places = append(places, fmt.Sprintf("%s (%s:%d)", f.Function, filepath.Base(f.File), f.Line))
		}
	}
	return places
}

func ownFrame(function string) bool {
	for _, p := range []string{"github.com/somprasongd/pharmaflow/internal/platform/log.", "log.", "log/slog.", "log/internal.", "fmt.", "runtime.", "github.com/gofiber/fiber/v3/log."} {
		if strings.HasPrefix(function, p) {
			return true
		}
	}
	return false
}
