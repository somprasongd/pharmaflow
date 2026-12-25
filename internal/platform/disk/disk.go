// Package disk warns in the log before a disk is full. PostgreSQL stops when it cannot write, and then the shop.
//
// It looks at the disk of one folder of ours. Where PostgreSQL keeps its data only an administrator of the database
// may ask, so nothing here says anything about that disk when it is another one.
package disk

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// The limits, with the reasons for them, are in docs/design/07-self-hosting.md section 10.
const (
	gb = 1 << 30

	low        = 5 * gb
	almostFull = 2 * gb
	margin     = gb / 2 // more than the limit by this much, before it is better again
)

const (
	every = time.Minute     // is how often it looks
	soon  = 2 * time.Second // is how long a look may take: also the first one, which the start of the server waits for
)

// again is how long a state lasts before the log says it once more. Enough is said once.
var again = map[State]time.Duration{Unknown: 24 * time.Hour, Low: 24 * time.Hour, AlmostFull: time.Hour}

// State is how much space there is. The first one is what holds when nobody looked.
type State int

// The states of a disk.
const (
	Unknown State = iota
	Enough
	Low
	AlmostFull
)

// Space is what the last look found.
type Space struct {
	State State
	Free  *uint64 // bytes that a program may still use, or nil when State is Unknown
}

// Watch looks at the disk of one folder.
type Watch struct {
	folder string
	free   func(folder string) (uint64, error)

	asked chan measured // of a look that still runs
	last  State         // that could be measured
	told  time.Time

	mu     sync.Mutex
	space  Space
	looked time.Time
}

type measured struct {
	left uint64
	err  error
}

// Start looks at the disk of the folder of the log, now and until ctx ends.
func Start(ctx context.Context, folder string) *Watch { return start(ctx, folder, free) }

func start(ctx context.Context, folder string, free func(string) (uint64, error)) *Watch {
	log.Known(errNoSize, "disk: this file system does not tell its size")
	log.Known(errSlow, "disk: this file system does not answer")
	log.Info(ctx, "only the disk with the folder of this log is watched for free space. PostgreSQL may keep its data on another disk or another machine, which is not looked at")
	w := &Watch{folder: folder, free: free}
	w.look(ctx)
	go func() {
		tick := time.NewTicker(every)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				w.look(ctx)
			}
		}
	}()
	return w
}

// Space is what is known now, for the page with the health of the system (OPS-04). When nobody looked for a while,
// whatever the reason, that is nothing.
func (w *Watch) Space() Space {
	w.mu.Lock()
	defer w.mu.Unlock()
	if time.Since(w.looked) > 3*every {
		return Space{}
	}
	return w.space
}

func (w *Watch) look(ctx context.Context) {
	left, err := w.measure()
	var space Space
	if err == nil {
		w.last = next(w.last, left)
		space = Space{State: w.last, Free: &left}
	}
	w.mu.Lock()
	was, state, now := w.space.State, space.State, time.Now()
	w.space, w.looked = space, now
	w.mu.Unlock() // the log can be on a disk that hangs
	wait, repeats := again[state]
	if !w.told.IsZero() && state == was && (!repeats || now.Sub(w.told) < wait) {
		return
	}
	w.told = now
	switch state {
	case Enough:
		log.Info(ctx, "the disk with the folder of this log has enough free space", log.Free(left))
	case Low:
		log.Warn(ctx, "the disk with the folder of this log is filling up: make room. PostgreSQL stops when its disk is full", log.Free(left))
	case AlmostFull:
		log.Error(ctx, "the disk with the folder of this log is almost full: make room now. PostgreSQL stops when its disk is full", log.Free(left))
	default:
		log.Warn(ctx, "the free space of the disk with the folder of this log is unknown, so nothing warns before it is full", log.Err(err))
	}
}

// measure does not wait for a disk that hangs, and does not ask it again before it answers.
func (w *Watch) measure() (uint64, error) {
	if w.asked == nil {
		asked := make(chan measured, 1)
		w.asked = asked
		go func() {
			var m measured
			defer func() { // nobody else catches a panic here
				if r := recover(); r != nil {
					m.err = log.Caught(r)
				}
				asked <- m
			}()
			m.left, m.err = w.free(w.folder)
		}()
	}
	select {
	case m := <-w.asked:
		w.asked = nil
		return m.left, m.err
	case <-time.After(soon):
		return 0, errSlow
	}
}

// next keeps a disk near a limit from changing its state again and again.
func next(was State, left uint64) State {
	toLow, toFull := uint64(low), uint64(almostFull)
	switch was {
	case AlmostFull:
		toFull, toLow = toFull+margin, toLow+margin
	case Low:
		toLow += margin
	}
	switch {
	case left < toFull:
		return AlmostFull
	case left < toLow:
		return Low
	}
	return Enough
}

// errNoSize is a file system that does not say how large it is, as some of another machine. What it says of free space,
// often 0, means nothing.
var errNoSize = errors.New("disk: this file system does not tell its size")

var errSlow = errors.New("disk: this file system does not answer")
