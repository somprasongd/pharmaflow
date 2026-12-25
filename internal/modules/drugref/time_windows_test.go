package drugref

import (
	"syscall"
	"time"
)

// timeUsed is the processor time of this process so far.
func timeUsed() time.Duration {
	process, err := syscall.GetCurrentProcess()
	if err != nil {
		panic(err)
	}
	var created, ended, kernel, user syscall.Filetime
	if err := syscall.GetProcessTimes(process, &created, &ended, &kernel, &user); err != nil {
		panic(err)
	}
	used := func(t syscall.Filetime) time.Duration { // in steps of 100 ns
		return (time.Duration(t.HighDateTime)<<32 + time.Duration(t.LowDateTime)) * 100
	}
	return used(kernel) + used(user)
}
