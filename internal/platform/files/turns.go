package files

import (
	"context"
	"sync"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// most is how many pieces of work a storage does at the same time, with those that nobody waits for anymore. On a disk
// that hangs each one holds a thread, and Go ends the program when there are too many.
const most = 64

// turns does the work on one name after the other. What a caller gave up on may still happen later, such as removing a
// file: until it has ended, nobody else can store or check a file with that name.
type turns struct {
	why  error         // of the trouble when it is given up
	wait time.Duration // for work that does not say it is going on, and for a turn

	mu   sync.Mutex
	busy map[string]chan struct{} // closed when the work on this name has ended
}

// in does work when it is the turn of this name, and waits no longer than t.wait after it began or last called going.
// Work that is given up may still end later, so nobody may look at what it leaves in variables.
func (t *turns) in(ctx context.Context, name string, work func(going func()) error) error {
	if err := t.begin(ctx, name); err != nil {
		return err
	}
	step, done := make(chan struct{}, 1), make(chan error, 1)
	going := func() {
		select {
		case step <- struct{}{}:
		default:
		}
	}
	go func() {
		var err error
		defer func() { // nobody else catches a panic here
			if r := recover(); r != nil {
				err = &trouble{t.why, log.Caught(r)}
			}
			t.end(name)
			done <- err
		}()
		err = work(going)
	}()
	for {
		select {
		case err := <-done:
			return err
		case <-step:
		case <-ctx.Done():
			return &trouble{t.why, ctx.Err()}
		case <-time.After(t.wait):
			return &trouble{t.why, context.DeadlineExceeded}
		}
	}
}

func (t *turns) begin(ctx context.Context, name string) error {
	late := time.After(t.wait)
	for {
		if err := ctx.Err(); err != nil {
			return &trouble{t.why, err}
		}
		before, err := t.take(name)
		if before == nil {
			return err
		}
		select {
		case <-before:
		case <-ctx.Done():
		case <-late:
			return &trouble{t.why, context.DeadlineExceeded}
		}
	}
}

// take gives the turn, or what to wait for before asking again.
func (t *turns) take(name string) (before chan struct{}, err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if before = t.busy[name]; before != nil {
		return before, nil
	}
	if len(t.busy) >= most {
		return nil, &trouble{errCrowded, nil}
	}
	if t.busy == nil {
		t.busy = map[string]chan struct{}{}
	}
	t.busy[name] = make(chan struct{})
	return nil, nil
}

func (t *turns) end(name string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	close(t.busy[name])
	delete(t.busy, name)
}
