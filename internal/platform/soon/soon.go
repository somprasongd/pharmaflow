// Package soon is for tests that wait for another goroutine. One that waits for ever holds up every gate on the
// machine until go test gives up after twenty minutes, and then nobody knows what it waited for.
package soon

import (
	"testing"
	"time"
)

var limit = time.Minute // a busy machine is slow, and what comes is taken at once

// From returns the next value of the channel, or fails and says what did not come. That ends the goroutine that calls it.
func From[T any](t testing.TB, what string, from <-chan T) (one T) {
	t.Helper()
	select {
	case one = <-from:
	case <-time.After(limit):
		t.Fatalf("it does not come: %s, after %s", what, limit)
	}
	return one
}

// Ended waits until wait returns, such as that of a sync.WaitGroup, or fails and says what did not end.
func Ended(t testing.TB, what string, wait func()) {
	t.Helper()
	ended := make(chan struct{})
	go func() { wait(); close(ended) }()
	From(t, "the end of "+what, ended)
}
