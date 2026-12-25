// Package log keeps the program's own log. No customer name and no health information may reach it, so
// it does not take just any text or value: a message is a text in the source code, a value comes from
// one of the functions in values.go, and an error is reduced to what cannot hold a row (Err). This stops
// mistakes. What is written in another way, such as with fmt, does not pass here and is for a review.
package log

import (
	"context"
	"crypto/rand"
	"fmt"
	"io"
	stdlog "log"
	"log/slog"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

// message is meant for a constant in the source code of the caller: a string variable has another type
// and does not compile.
type message string

// Until Open is called, lines go to stderr.
var out atomic.Pointer[sink]

func init() {
	s := newSink(stderr{})
	s.closed = true // nobody would write the count when the program ends
	out.Store(s)
}

type stderr struct{}

func (stderr) Write(p []byte) (int, error) { return os.Stderr.Write(p) }

// Open sends every line from now on to files in folder, with a fixed limit on their total size. It does
// not fail: the shop must be able to sell without a log. Call the function that it returns at the end.
func Open(folder string) (done func()) {
	f := newFiles(folder, maxFile, maxTotal, stderr{})
	before, std, flags := slog.Default(), stdlog.Writer(), stdlog.Flags()
	s := newSink(f)
	old := out.Swap(s)
	slog.SetDefault(slog.New(outside{})) // takes over the log package too
	return func() {
		out.Store(old)
		slog.SetDefault(before)
		stdlog.SetOutput(std)
		stdlog.SetFlags(flags)
		s.close()
		f.Close()
	}
}

// Error writes what somebody has to look into.
func Error(ctx context.Context, msg message, values ...Attr) {
	write(ctx, slog.LevelError, msg, values)
}

// Warn writes what becomes an error when nobody acts.
func Warn(ctx context.Context, msg message, values ...Attr) {
	write(ctx, slog.LevelWarn, msg, values)
}

// Info writes what helps to understand the errors around it.
func Info(ctx context.Context, msg message, values ...Attr) {
	write(ctx, slog.LevelInfo, msg, values)
}

func write(ctx context.Context, level slog.Level, msg message, values []Attr) {
	attrs := make([]slog.Attr, 0, len(values))
	for _, v := range values {
		attrs = append(attrs, v.attr)
	}
	out.Load().write(level, msg, RequestID(ctx), attrs)
}

// The same line again and again would push out the history that explains it, so of each kind only the
// first ones in a minute are written. One more line says how many there were besides them.
const (
	firstOnes = 5
	period    = time.Minute
)

const repeated message = "the line in like came more often, and this many were left out"

// sink counts the lines of the last minute. Lines are of one kind when only the request differs: the
// message, the route and all that Err says are the same.
type sink struct {
	to *slog.Logger

	mu     sync.Mutex
	kinds  map[string]*kind
	timer  *time.Timer
	closed bool // every line is written, and none is counted
}

type kind struct {
	level slog.Level
	msg   message
	attrs []slog.Attr
	lines int
}

func newSink(w io.Writer) *sink {
	return &sink{to: slog.New(slog.NewJSONHandler(w, nil)), kinds: map[string]*kind{}}
}

func (s *sink) write(level slog.Level, msg message, request string, attrs []slog.Attr) {
	key := fmt.Sprint(level, msg, attrs)
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.closed {
		if len(s.kinds) == 0 {
			s.timer = time.AfterFunc(period, s.endOfPeriod)
		}
		k := s.kinds[key]
		if k == nil {
			k = &kind{level: level, msg: msg, attrs: attrs}
			s.kinds[key] = k
		}
		if k.lines++; k.lines > firstOnes {
			return
		}
	}
	if request != "" {
		attrs = append([]slog.Attr{slog.String("requestId", request)}, attrs...)
	}
	s.to.LogAttrs(context.Background(), level, string(msg), attrs...)
}

func (s *sink) endOfPeriod() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sum()
}

// sum writes what was left out and starts to count anew.
func (s *sink) sum() {
	for _, k := range s.kinds {
		if left := k.lines - firstOnes; left > 0 {
			attrs := append([]slog.Attr{slog.String("like", string(k.msg)), slog.Int("leftOut", left)}, k.attrs...)
			s.to.LogAttrs(context.Background(), k.level, string(repeated), attrs...)
		}
	}
	clear(s.kinds)
}

func (s *sink) close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sum()
	s.closed = true // nobody would write the count of a line that is still on its way
	if s.timer != nil {
		s.timer.Stop()
	}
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
func Library() io.Writer { return outside{} }

// outside takes what is written with log/slog, log or the logger of a library instead of this package.
type outside struct{}

func (outside) Write(p []byte) (int, error) {
	write(context.Background(), slog.LevelWarn, elsewhere, []Attr{at()})
	return len(p), nil
}

func (outside) Enabled(_ context.Context, l slog.Level) bool { return l >= slog.LevelInfo }
func (o outside) WithAttrs([]slog.Attr) slog.Handler         { return o }
func (o outside) WithGroup(string) slog.Handler              { return o }
func (outside) Handle(ctx context.Context, r slog.Record) error {
	write(ctx, r.Level, elsewhere, []Attr{at()})
	return nil
}
