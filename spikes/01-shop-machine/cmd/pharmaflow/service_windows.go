package main

import (
	"context"
	"log/slog"

	"golang.org/x/sys/windows/svc"
)

type handler struct {
	run func(context.Context, func()) error
}

func (h handler) Execute(_ []string, req <-chan svc.ChangeRequest, st chan<- svc.Status) (bool, uint32) {
	st <- svc.Status{State: svc.StartPending, WaitHint: 120000}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done, ready := make(chan error, 1), make(chan struct{})
	go func() { done <- h.run(ctx, func() { close(ready) }) }()
	for {
		select {
		case <-ready:
			ready = nil
			st <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
		case err := <-done:
			if err != nil {
				slog.Error("service stopped", "err", err)
				return true, 1 // non-zero lets Windows restart us
			}
			return false, 0
		case r := <-req:
			switch r.Cmd {
			case svc.Interrogate:
				st <- r.CurrentStatus
			case svc.Stop, svc.Shutdown:
				st <- svc.Status{State: svc.StopPending, WaitHint: 45000}
				cancel()
			}
		}
	}
}

func runAsService(run func(context.Context, func()) error) bool {
	if ok, err := svc.IsWindowsService(); err != nil || !ok {
		return false
	}
	if err := svc.Run("PharmaFlow", handler{run}); err != nil {
		slog.Error("service", "err", err)
	}
	return true
}
