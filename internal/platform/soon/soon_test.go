package soon

import (
	"fmt"
	"runtime"
	"strings"
	"testing"
	"time"
)

// failing is a test that only writes down what it fails with.
type failing struct {
	testing.TB
	said string
}

func (f *failing) Helper() {}
func (f *failing) Fatalf(format string, about ...any) {
	f.said = fmt.Sprintf(format, about...)
	runtime.Goexit() // as the real one does
}

func TestWaitThatEnds(t *testing.T) {
	old := limit
	defer func() { limit = old }()
	limit = 50 * time.Millisecond
	never := make(chan int)
	for want, wait := range map[string]func(testing.TB){
		"the answer":            func(t testing.TB) { From(t, "the answer", never) },
		"the end of both sales": func(t testing.TB) { Ended(t, "both sales", func() { <-never }) },
	} {
		t.Run("gate/S42 "+want, func(t *testing.T) {
			f, ended := &failing{TB: t}, make(chan bool)
			go func() { defer close(ended); wait(f) }()
			select {
			case <-ended:
			case <-time.After(10 * time.Second):
				t.Fatal("it waits for ever")
			}
			if !strings.Contains(f.said, want) {
				t.Errorf("it does not say what it waited for: %q", f.said)
			}
		})
	}
	t.Run("gate/S42 what comes is taken", func(t *testing.T) {
		some := make(chan int, 1)
		some <- 7
		if got := From(t, "a number", some); got != 7 {
			t.Error(got)
		}
		Ended(t, "nothing", func() {})
	})
}
