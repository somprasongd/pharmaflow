package app

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"path/filepath"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/google/uuid"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/lan"
)

func (a *App) lanOrigin() string { return fmt.Sprintf("https://%s:%d", a.conf.LanHost, a.conf.LanPort) }

// startLAN opens the shop to the other counters, and keeps trying: the network may come later than Windows,
// or the old server may still be switched on. A problem here never stops the counter on this computer.
func (a *App) startLAN(ctx context.Context) {
	a.lanMu.Lock()
	defer a.lanMu.Unlock()
	if a.lanStop != nil {
		a.lanStop()
		a.lanStop = nil
	}
	if a.conf.LanPort == 0 {
		return
	}
	c, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	a.lanStop = func() { cancel(); <-done }
	go func() {
		defer close(done)
		for c.Err() == nil {
			err := a.serveLAN(c)
			if err == nil {
				return
			}
			a.lan.Store(&lanState{err: err.Error()})
			slog.Error("lan", "err", err)
			select {
			case <-c.Done():
			case <-time.After(10 * time.Second):
			}
		}
	}()
}

type lanState struct {
	ca  *x509.Certificate
	err string
}

func (a *App) serveLAN(ctx context.Context) error {
	if a.conf.LanHost == "" {
		a.conf.LanHost = lan.NewHost()
		if err := a.saveConf(); err != nil {
			return err
		}
	}
	tc, ca, err := lan.Certs(filepath.Join(a.dir, "tls"), a.conf.LanHost)
	if err != nil {
		return err
	}
	stop, err := lan.Announce(a.conf.LanHost)
	if err != nil {
		return err
	}
	defer stop()
	ln, err := net.Listen("tcp", fmt.Sprintf(":%d", a.conf.LanPort))
	if err != nil {
		return err
	}
	a.lan.Store(&lanState{ca: ca})
	defer a.lan.Store(&lanState{})
	s := a.routes()
	go func() { <-ctx.Done(); s.ShutdownWithTimeout(3 * time.Second) }()
	slog.Info("listening for other counters", "url", a.lanOrigin())
	err = s.Listener(tls.NewListener(ln, tc), fiber.ListenConfig{DisableStartupMessage: true})
	if ctx.Err() != nil {
		return nil
	}
	return errors.Join(errors.New("หยุดรับเครื่องอื่น"), err)
}

// identity is nil when this shop has only one computer.
func (a *App) identity() *lan.Identity {
	ca, key, err := lan.Export(filepath.Join(a.dir, "tls"))
	if err != nil || a.conf.LanHost == "" {
		return nil
	}
	return &lan.Identity{Host: a.conf.LanHost, Port: a.conf.LanPort, CA: ca, Key: key}
}

// takeOver gives this computer the address and certificate of the server that made the backup, so that the counters
// find it by themselves and their waiting bills arrive.
func (a *App) takeOver(id *lan.Identity) error {
	if id == nil || a.conf.DatabaseURL != "" {
		return nil
	}
	if err := lan.Import(filepath.Join(a.dir, "tls"), id); err != nil {
		return err
	}
	a.conf.LanHost = id.Host
	if a.conf.LanPort != 0 {
		a.conf.LanPort = id.Port
	}
	return a.saveConf()
}

// joinCode is shown on the server's own screen and works for 15 minutes.
func (a *App) joinCode(c fiber.Ctx) error {
	if a.lan.Load().ca == nil {
		return fiber.NewError(409, "ยังไม่ได้เปิดให้เครื่องอื่นในร้านต่อ "+a.lan.Load().err)
	}
	a.joinMu.Lock()
	defer a.joinMu.Unlock()
	a.joinSecret, a.joinUntil, a.joinTries = lan.NewSecret(), time.Now().Add(15*time.Minute), 0
	return c.JSON(fiber.Map{"server": fmt.Sprintf("%s:%d", a.conf.LanHost, a.conf.LanPort), "code": lan.Code(a.lan.Load().ca, a.joinSecret)})
}

// mayJoin accepts a machine with the current code, or one that this server already knows.
// The machine id is random and never shown, so here it serves as the machine's password.
func (a *App) mayJoin(ctx context.Context, device, secret string) bool {
	if _, err := uuid.Parse(device); err == nil {
		var n int
		if a.db.Load().QueryRow(ctx, "select count(*) from device where id=$1", device).Scan(&n) == nil && n == 1 {
			return true
		}
	}
	a.joinMu.Lock()
	defer a.joinMu.Unlock()
	if a.joinSecret == "" || time.Now().After(a.joinUntil) || a.joinTries >= 10 {
		return false
	}
	if subtle.ConstantTimeCompare([]byte(secret), []byte(a.joinSecret)) != 1 {
		a.joinTries++
		return false
	}
	return true
}
