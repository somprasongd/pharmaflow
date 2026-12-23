//go:build windows

// Package helper runs in the Windows session at the counter: it prints labels and opens the cash drawer.
// It listens on loopback only, accepts only the shop's own page and needs the pairing token.
package helper

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	_ "image/png"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"crypto/subtle"

	"github.com/gorilla/websocket"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/cfg"
)

type request struct {
	ID      string  `json:"id"`
	Token   string  `json:"token"`
	Cmd     string  `json:"cmd"`
	Printer string  `json:"printer"`
	PNG     string  `json:"png"`
	WidthMM float64 `json:"widthMm"`
	HeighMM float64 `json:"heightMm"`
	Drawer  string  `json:"drawer"`
	Pin     int     `json:"pin"`
	Offsite string  `json:"offsite"`
}

type server struct {
	path string
	mu   sync.Mutex // one job at a time
	conf *cfg.Helper

	last, lastErr string // newest backup copied outside, and the last problem
}

func Run(ctx context.Context, dataDir string) error {
	p := filepath.Join(dataDir, "helper", "helper.json")
	conf, err := cfg.Load[cfg.Helper](p)
	if err != nil {
		return err
	}
	s := &server{path: p, conf: conf}
	up := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool {
		return slices.Contains(conf.AllowedOrigins, r.Header.Get("Origin"))
	}}
	h := &http.Server{Addr: fmt.Sprintf("127.0.0.1:%d", conf.Port), ReadHeaderTimeout: 5 * time.Second,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			c, err := up.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer c.Close()
			c.SetReadLimit(4 << 20)
			for {
				var q request
				if err := c.ReadJSON(&q); err != nil {
					return
				}
				out := map[string]any{"id": q.ID}
				if subtle.ConstantTimeCompare([]byte(q.Token), []byte(conf.Token)) != 1 {
					out["error"] = "ยังไม่ได้จับคู่กับโปรแกรมช่วยพิมพ์"
				} else if res, err := s.do(q); err != nil {
					slog.Error("job", "cmd", q.Cmd, "err", err)
					out["error"] = err.Error()
				} else {
					out["result"] = res
				}
				if err := c.WriteJSON(out); err != nil {
					return
				}
			}
		})}
	go func() { <-ctx.Done(); h.Close() }()
	go s.offsiteLoop(ctx)
	os.WriteFile(filepath.Join(dataDir, "helper", "helper.pid"), []byte(fmt.Sprint(os.Getpid())), 0o644)
	slog.Info("helper listening", "addr", h.Addr)
	if err := h.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func (s *server) do(q request) (any, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch q.Cmd {
	case "status":
		l, err := printers()
		return map[string]any{"printers": l, "labelPrinter": s.conf.LabelPrinter, "drawer": s.conf.DrawerTarget, "pin": s.conf.DrawerPin,
			"offsite": s.conf.OffsiteDir, "offsiteLast": s.last, "offsiteError": s.lastErr}, err
	case "setup":
		s.conf.LabelPrinter, s.conf.DrawerTarget, s.conf.DrawerPin, s.conf.OffsiteDir = q.Printer, q.Drawer, q.Pin, q.Offsite
		if err := cfg.Save(s.path, s.conf); err != nil {
			return nil, err
		}
		s.copyOffsite()
		return "ok", nil
	case "print":
		if s.conf.LabelPrinter == "" {
			return nil, errors.New("ยังไม่ได้เลือกเครื่องพิมพ์ฉลาก")
		}
		raw, err := base64.StdEncoding.DecodeString(q.PNG)
		if err != nil {
			return nil, err
		}
		img, _, err := image.Decode(bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		file := ""
		if s.conf.PrintToDir != "" {
			file = filepath.Join(s.conf.PrintToDir, "label-"+q.ID+".pdf")
		}
		t0 := time.Now()
		info, err := printImage(s.conf.LabelPrinter, img, q.WidthMM, q.HeighMM, file)
		if err == nil {
			slog.Info("label printed", "printer", s.conf.LabelPrinter, "ms", time.Since(t0).Milliseconds(), "page", info)
		}
		return info, err
	case "drawer":
		err := s.drawer()
		if err == nil {
			slog.Info("drawer kick sent", "target", s.conf.DrawerTarget, "pin", s.conf.DrawerPin)
		}
		return "ok", err
	}
	return nil, errors.New("ไม่รู้จักคำสั่ง " + q.Cmd)
}

// drawer sends ESC p m t1 t2: 50 ms pulse on pin 2 (m=0) or pin 5 (m=1).
func (s *server) drawer() error {
	kick := []byte{0x1B, 'p', byte(s.conf.DrawerPin & 1), 25, 250}
	switch kind, target, _ := strings.Cut(s.conf.DrawerTarget, ":"); kind {
	case "tcp":
		c, err := net.DialTimeout("tcp", target, 3*time.Second)
		if err != nil {
			return fmt.Errorf("ต่อเครื่องพิมพ์ใบเสร็จไม่ได้: %w", err)
		}
		defer c.Close()
		c.SetDeadline(time.Now().Add(3 * time.Second))
		_, err = c.Write(kick)
		return err
	case "win":
		file := ""
		if s.conf.PrintToDir != "" {
			file = filepath.Join(s.conf.PrintToDir, "drawer.bin")
			os.Remove(file)
		}
		return rawPrint(target, "PharmaFlow drawer", kick, file)
	}
	return errors.New("ยังไม่ได้ตั้งลิ้นชัก")
}
