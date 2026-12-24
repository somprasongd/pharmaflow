package log

import (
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

var routes sync.Map

// Routes tells which patterns the server has, such as /api/products/:id.
func Routes(patterns ...string) {
	for _, p := range patterns {
		routes.Store(p, true)
	}
}

// Route is the pattern that a request matched, never its address: that can hold a name.
func Route(method, pattern string) Attr {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete, http.MethodOptions:
	default:
		method = unknown
	}
	if _, ok := routes.Load(pattern); !ok {
		pattern = unknown
	}
	return Attr{slog.String("route", method+" "+pattern)}
}

// fixed holds errors whose text is written in source code and holds no value.
var fixed = struct {
	sync.RWMutex
	errs []error
}{errs: []error{
	context.Canceled, context.DeadlineExceeded,
	io.EOF, io.ErrUnexpectedEOF, io.ErrClosedPipe, net.ErrClosed,
	fs.ErrNotExist, fs.ErrExist, fs.ErrPermission, fs.ErrClosed,
	sql.ErrNoRows, pgx.ErrTooManyRows, pgx.ErrTxClosed, pgx.ErrTxCommitRollback,
}}

// Known adds errors of our own, declared once with errors.New, so that Err can show their text.
func Known(errs ...error) {
	fixed.Lock()
	defer fixed.Unlock()
	for _, err := range errs {
		if !slices.Contains(fixed.errs, err) {
			fixed.errs = append(fixed.errs, err)
		}
	}
}

var (
	sqlState   = regexp.MustCompile(`^[0-9A-Z]{5}$`)
	constraint = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,62}$`)
)

// Err says what kind of error it is without its text, which can quote a row, a file name or a request.
// It keeps the types in the chain, the texts that are known to be fixed, the code and the constraint of
// PostgreSQL, the number of an operating system error, and where a panic happened.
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
		for _, f := range fixed.errs {
			if errors.Is(err, f) {
				texts = append(texts, f.Error())
			}
		}
		if texts != nil {
			attrs = append(attrs, slog.Any("texts", texts))
		}
	})
	part(func() {
		if pg, ok := errors.AsType[*pgconn.PgError](err); ok {
			if sqlState.MatchString(pg.Code) {
				attrs = append(attrs, slog.String("code", pg.Code))
			}
			if constraint.MatchString(pg.ConstraintName) {
				attrs = append(attrs, slog.String("constraint", pg.ConstraintName))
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

func (c *caught) Error() string { return "panic" }
func (c *caught) Unwrap() error { err, _ := c.value.(error); return err }

// Caught turns what recover returned into an error that remembers where it happened. Call it in the
// deferred function itself.
func Caught(value any) error { return &caught{value, stack()} }

func at() Attr { return Attr{slog.Any("at", stack())} }

// stack returns the places in the code that led here, without values: from the panic if there is one.
// What this package and the packages for logging do themselves is left out.
func stack() []string {
	pc := make([]uintptr, 64)
	frames := runtime.CallersFrames(pc[:runtime.Callers(2, pc)])
	var places []string
	for more := true; more; {
		var f runtime.Frame
		f, more = frames.Next()
		if f.Function == "runtime.gopanic" {
			places = nil
			continue
		}
		if places == nil && ownFrame(f.Function) {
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
