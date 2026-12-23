// Package pg runs a private PostgreSQL that the shop never has to know about.
package pg

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/cfg"
)

type Cluster struct {
	Bin     string // folder with postgres.exe
	Data    string // PGDATA
	LogDir  string
	Conf    *cfg.Server
	SaveCfg func() error

	port atomic.Int32 // where it listens now; can change after a crash
}

// Port is asked for every new connection, so the pool follows PostgreSQL to a new port.
func (c *Cluster) Port() int { return int(c.port.Load()) }

func (c *Cluster) Cmd(ctx context.Context, name string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, filepath.Join(c.Bin, name+".exe"), args...)
	hideWindow(cmd)
	cmd.Env = append(os.Environ(), "PGPASSWORD="+c.Conf.PgAppPassword, "LC_MESSAGES=C", "PGCLIENTENCODING=UTF8")
	return cmd
}

func run(cmd *exec.Cmd) error {
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("%s: %w: %s", filepath.Base(cmd.Path), err, strings.TrimSpace(out.String()))
	}
	return nil
}

// Init creates the cluster next to its final place and renames it, so an interrupted first run is simply repeated.
func (c *Cluster) Init(ctx context.Context) error {
	if _, err := os.Stat(filepath.Join(c.Data, "PG_VERSION")); err == nil {
		return nil
	}
	if !ASCII(c.Bin) || !ASCII(c.Data) {
		return errors.New("PostgreSQL ใช้กับโฟลเดอร์ที่มีอักษรไทยไม่ได้ ย้ายโปรแกรมไปไว้ในโฟลเดอร์ชื่ออังกฤษก่อน")
	}
	tmp := c.Data + ".new"
	if err := os.RemoveAll(tmp); err != nil {
		return err
	}
	pw := c.Data + ".pw"
	if err := os.WriteFile(pw, []byte(c.Conf.PgSuperPassword), 0o600); err != nil {
		return err
	}
	defer os.Remove(pw)
	if err := run(c.Cmd(ctx, "initdb", "-D", tmp, "-U", "postgres", "-A", "scram-sha-256", "--pwfile="+pw,
		"-E", "UTF8", "--locale=C", "--locale-provider=builtin", "--builtin-locale=C.UTF-8")); err != nil {
		return err
	}
	conf := "\n# PharmaFlow\nlisten_addresses = '127.0.0.1'\nshared_buffers = 128MB\nmax_connections = 20\n" +
		"fsync = on\nsynchronous_commit = on\nfull_page_writes = on\n" +
		"logging_collector = on\nlog_directory = 'log'\nlog_filename = 'pg-%a.log'\nlog_truncate_on_rotation = on\nlog_rotation_age = 1d\n" +
		"timezone = 'UTC'\nlog_timezone = 'UTC'\n"
	f, err := os.OpenFile(filepath.Join(tmp, "postgresql.conf"), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	f.WriteString(conf)
	f.Close()
	return os.Rename(tmp, c.Data)
}

func (c *Cluster) Running(ctx context.Context) bool {
	return run(c.Cmd(ctx, "pg_ctl", "status", "-D", c.Data)) == nil
}

// Start adopts a cluster that is already running (left over after our program was killed) or starts it.
func (c *Cluster) Start(ctx context.Context) error {
	if c.Running(ctx) {
		if p := c.portFromPidFile(); p != 0 {
			c.Conf.PgPort = p
		}
		c.port.Store(int32(c.Conf.PgPort))
		return nil
	}
	err := os.MkdirAll(c.LogDir, 0o755)
	if err != nil {
		return err
	}
	for try := range 5 { // another program can take the port between the check and the start
		from := c.Conf.PgPort
		if try > 0 {
			from = c.port0() + rand.IntN(400)
		}
		if p := cfg.FreePort(from); p != c.Conf.PgPort {
			slog.Warn("postgres port taken, moving", "from", c.Conf.PgPort, "to", p)
			c.Conf.PgPort = p
			if err := c.SaveCfg(); err != nil {
				return err
			}
		}
		logFile := filepath.Join(c.LogDir, filepath.Base(c.Data)+"-start.log") // one each: Windows lets only one server write to it, and a move runs two
		// No pipes here: postgres would inherit them and Wait would never return.
		cmd := c.Cmd(ctx, "pg_ctl", "start", "-w", "-t", "90", "-D", c.Data, "-l", logFile, "-o", "-p "+strconv.Itoa(c.Conf.PgPort))
		if err = cmd.Run(); err == nil {
			c.port.Store(int32(c.Conf.PgPort))
			return nil
		}
		tail, _ := os.ReadFile(logFile)
		if len(tail) > 1500 {
			tail = tail[len(tail)-1500:]
		}
		err = fmt.Errorf("pg_ctl start: %w: %s", err, tail)
		time.Sleep(time.Second)
	}
	return err
}

// port0 is where the search for a port starts, below the range that Windows hands out by itself.
func (c *Cluster) port0() int { return min(c.Conf.PgPort, 48000) }

func (c *Cluster) portFromPidFile() int {
	b, err := os.ReadFile(filepath.Join(c.Data, "postmaster.pid"))
	if err != nil {
		return 0
	}
	if l := strings.Split(string(b), "\n"); len(l) > 3 {
		p, _ := strconv.Atoi(strings.TrimSpace(l[3]))
		return p
	}
	return 0
}

func (c *Cluster) Stop() error {
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	return run(c.Cmd(ctx, "pg_ctl", "stop", "-D", c.Data, "-m", "fast", "-w", "-t", "30"))
}

func (c *Cluster) URL(user, pass, db string) string {
	return fmt.Sprintf("postgres://%s:%s@127.0.0.1:%d/%s?sslmode=disable&connect_timeout=5", user, pass, c.Port(), db)
}

func (c *Cluster) AppURL(db string) string { return c.URL("pharmaflow", c.Conf.PgAppPassword, db) }

func (c *Cluster) Super(ctx context.Context) (*pgx.Conn, error) {
	return pgx.Connect(ctx, c.URL("postgres", c.Conf.PgSuperPassword, "postgres"))
}

// CreateDB makes an empty database owned by a role that is not a superuser.
func (c *Cluster) CreateDB(ctx context.Context, db string) error {
	conn, err := c.Super(ctx)
	if err != nil {
		return err
	}
	defer conn.Close(ctx)
	var ok bool
	if err := conn.QueryRow(ctx, "select exists(select 1 from pg_roles where rolname='pharmaflow')").Scan(&ok); err != nil {
		return err
	}
	if !ok {
		// The password is our own hex string, so quoting it here is safe.
		if _, err := conn.Exec(ctx, "create role pharmaflow login password '"+c.Conf.PgAppPassword+"'"); err != nil {
			return err
		}
	}
	_, err = conn.Exec(ctx, "create database "+pgx.Identifier{db}.Sanitize()+" owner pharmaflow")
	return err
}

// CopyDB copies the files of a database that nobody has open.
func (c *Cluster) CopyDB(ctx context.Context, from, to string) error {
	conn, err := c.Super(ctx)
	if err != nil {
		return err
	}
	defer conn.Close(ctx)
	_, err = conn.Exec(ctx, "create database "+pgx.Identifier{to}.Sanitize()+" template "+pgx.Identifier{from}.Sanitize()+" owner pharmaflow")
	return err
}

// Major asks the program files for their version: "18", "19".
func Major(ctx context.Context, bin string) (string, error) {
	c := exec.CommandContext(ctx, filepath.Join(bin, "postgres.exe"), "--version")
	hideWindow(c)
	out, err := c.Output()
	f := strings.Fields(string(out))
	if err != nil || len(f) < 3 {
		return "", fmt.Errorf("postgres --version: %w %s", err, out)
	}
	m, _, _ := strings.Cut(f[2], ".")
	return m, nil
}

// DataMajor is the version that made the data, or "" when there is none yet.
func (c *Cluster) DataMajor() string {
	b, _ := os.ReadFile(filepath.Join(c.Data, "PG_VERSION"))
	return strings.TrimSpace(string(b))
}

func (c *Cluster) DropDB(ctx context.Context, db string) error {
	conn, err := c.Super(ctx)
	if err != nil {
		return err
	}
	defer conn.Close(ctx)
	_, err = conn.Exec(ctx, "drop database if exists "+pgx.Identifier{db}.Sanitize()+" with (force)")
	return err
}

// Watch restarts postgres when it dies.
func (c *Cluster) Watch(ctx context.Context) {
	t := time.NewTicker(3 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if ctx.Err() == nil && !c.Running(ctx) && ctx.Err() == nil {
				slog.Error("postgres is down, restarting")
				if err := c.Start(ctx); err != nil {
					slog.Error("restart failed, will retry", "err", err)
				} else {
					slog.Info("postgres is back")
				}
			}
		}
	}
}

// ASCII reports whether PostgreSQL can live in this path: its Windows tools use the ANSI code page.
func ASCII(p string) bool {
	return !strings.ContainsFunc(p, func(r rune) bool { return r > 126 })
}
