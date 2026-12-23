// pharmaflow serve  --data DIR   shop server (console, Windows service or container)
// pharmaflow keygen              a new recovery key for backups
// pharmaflow helper --data DIR   print and drawer helper, runs in the user's session
package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"filippo.io/age"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/app"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/cfg"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/helper"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: pharmaflow serve|helper --data DIR")
		os.Exit(2)
	}
	if os.Args[1] == "keygen" { // VPS set: the first line goes to .env, the second to the owner
		k, err := age.GenerateX25519Identity()
		if err != nil {
			panic(err)
		}
		fmt.Printf("PF_BACKUP_RECIPIENT=%s\n%s\n", k.Recipient(), k)
		return
	}
	exe, _ := os.Executable()
	fs := flag.NewFlagSet(os.Args[1], flag.ExitOnError)
	data := fs.String("data", "", "data folder")
	fs.Parse(os.Args[2:])

	var run func(context.Context, func()) error
	var log string
	switch os.Args[1] {
	case "serve":
		log = filepath.Join(*data, "server", "logs", "server.log")
		run = func(ctx context.Context, ready func()) error {
			if err := containerConfig(*data); err != nil {
				return err
			}
			return app.Run(ctx, filepath.Dir(exe), *data, ready)
		}
	case "helper":
		log = filepath.Join(*data, "helper", "helper.log")
		run = func(ctx context.Context, ready func()) error { return helper.Run(ctx, *data) }
	default:
		os.Exit(2)
	}
	openLog(log)
	if runAsService(run) {
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, nil); err != nil {
		slog.Error("stopped", "err", err)
		os.Exit(1)
	}
}

func openLog(path string) {
	os.MkdirAll(filepath.Dir(path), 0o755)
	if st, err := os.Stat(path); err == nil && st.Size() > 5<<20 {
		os.Rename(path, path+".1")
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	slog.SetDefault(slog.New(slog.NewTextHandler(io.MultiWriter(f, os.Stderr), nil)))
}

// containerConfig writes a first config from the environment, for the VPS setup only.
func containerConfig(data string) error {
	p := filepath.Join(data, "server", "config.json")
	if _, err := os.Stat(p); err == nil || os.Getenv("PF_DATABASE_URL") == "" {
		return nil
	}
	return cfg.Save(p, &cfg.Server{Engine: "postgres", Port: 8480, Listen: os.Getenv("PF_LISTEN"), PublicOrigin: os.Getenv("PF_PUBLIC_ORIGIN"),
		BackupDir: os.Getenv("PF_BACKUP_DIR"), BackupRecipient: os.Getenv("PF_BACKUP_RECIPIENT"), HelperPort: 8481, HelperToken: cfg.Secret()})
}
