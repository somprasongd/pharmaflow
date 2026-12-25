package jobs

import (
	"log/slog"
	"time"
)

// Hurry makes the waits short, for a test that would need minutes.
func Hurry() { limit, rescue = time.Second, 2*time.Second }

// SetSoft gives jobs that long to finish when the program stops, until the returned function is called.
func SetSoft(d time.Duration) func() {
	old := soft
	soft = d
	return func() { soft = old }
}

// River is the log that the library gets.
func River() *slog.Logger { return slog.New(quiet{}) }
