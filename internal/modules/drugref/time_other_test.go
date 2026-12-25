//go:build !windows

package drugref

import (
	"syscall"
	"time"
)

// timeUsed is the processor time of this process so far.
func timeUsed() time.Duration {
	var used syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &used); err != nil {
		panic(err)
	}
	return time.Duration(used.Utime.Nano() + used.Stime.Nano())
}
