// Package log keeps the program's own log. No customer name and no health information may reach it, so
// it does not take any text or value: a message is a text in the source code, a value comes from one of
// the functions in values.go, and an error is reduced to what cannot hold a row (Err).
package log

import (
	"context"
	"crypto/rand"
	"io"
	stdlog "log"
	"log/slog"
	"os"
	"sync/atomic"
)

// message can only be a constant in the source code of the caller. A string variable has another type,
// and no other package can name this one to convert it.
type message string

// Until Open is called, lines go to stderr.
var out atomic.Pointer[slog.Logger]

func init() { out.Store(slog.New(slog.NewJSONHandler(stderr{}, nil))) }

type stderr struct{}

func (stderr) Write(p []byte) (int, error) { return os.Stderr.Write(p) }

// Open sends every line from now on to files in folder, with a fixed limit on their total size. It does
// not fail: the shop must be able to sell without a log. Call the function that it returns at the end.
func Open(folder string) (done func()) {
	f := newFiles(folder, maxFile, maxTotal, stderr{})
	before, std, flags := slog.Default(), stdlog.Writer(), stdlog.Flags()
	old := out.Swap(slog.New(slog.NewJSONHandler(f, nil)))
	slog.SetDefault(slog.New(outside{})) // takes over the log package too
	return func() {
		out.Store(old)
		slog.SetDefault(before)
		stdlog.SetOutput(std)
		stdlog.SetFlags(flags)
		f.Close()
	}
}

// Error writes what somebody has to look into.
func Error(ctx context.Context, msg message, values ...Attr) {
	write(ctx, slog.LevelError, msg, values)
}

// Info writes what helps to understand the errors around it.
func Info(ctx context.Context, msg message, values ...Attr) {
	write(ctx, slog.LevelInfo, msg, values)
}

func write(ctx context.Context, level slog.Level, msg message, values []Attr) {
	attrs := make([]slog.Attr, 0, len(values)+1)
	if id := RequestID(ctx); id != "" {
		attrs = append(attrs, slog.String("requestId", id))
	}
	for _, v := range values {
		attrs = append(attrs, v.attr)
	}
	out.Load().LogAttrs(ctx, level, string(msg), attrs...)
}

type requestKey struct{}

// WithRequest gives the request a new number, which every line written with this context carries. The
// number never comes from the caller, who could put anything in it.
func WithRequest(ctx context.Context) context.Context {
	return context.WithValue(ctx, requestKey{}, rand.Text())
}

// RequestID returns the number from WithRequest, or nothing.
func RequestID(ctx context.Context) string {
	id, _ := ctx.Value(requestKey{}).(string)
	return id
}

const elsewhere message = "a line from outside platform/log, without its text"

// Library is the output for a library with a logger of its own. Its text may hold customer data, so
// only the place in the code that wrote it is kept.
func Library() io.Writer { return library{} }

type library struct{}

func (library) Write(p []byte) (int, error) {
	write(context.Background(), slog.LevelWarn, elsewhere, []Attr{at()})
	return len(p), nil
}

// outside takes what is written with log/slog or log instead of this package.
type outside struct{}

func (outside) Enabled(_ context.Context, l slog.Level) bool { return l >= slog.LevelInfo }
func (o outside) WithAttrs([]slog.Attr) slog.Handler         { return o }
func (o outside) WithGroup(string) slog.Handler              { return o }
func (outside) Handle(ctx context.Context, r slog.Record) error {
	write(ctx, r.Level, elsewhere, []Attr{at()})
	return nil
}
