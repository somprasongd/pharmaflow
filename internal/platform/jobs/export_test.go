package jobs

import (
	"log/slog"
	"testing"
	"time"
)

// Hurry makes the waits short until the end of t, which would need minutes.
func Hurry(t *testing.T) {
	a, b, c := limit, rescue, look
	limit, rescue, look = time.Second, 2*time.Second, time.Second
	t.Cleanup(func() { limit, rescue, look = a, b, c })
}

// SetSoft gives jobs that long to finish when the program stops, until the returned function is called.
func SetSoft(d time.Duration) func() {
	old := soft
	soft = d
	return func() { soft = old }
}

// River is the log that the library gets.
func River() *slog.Logger { return slog.New(quiet{}) }
