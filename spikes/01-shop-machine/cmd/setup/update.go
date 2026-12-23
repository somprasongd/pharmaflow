//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/cfg"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/pg"
	"golang.org/x/sys/windows"
)

// update puts the new files beside the old ones, starts the new version and waits until it answers.
// If it does not, the old files and the old settings come back. The new version never changes the old database,
// it works in a copy (see internal/app/upgrade.go), so the old settings still point to a good one.
func update(server string) (err error) {
	exe, prog := filepath.Join(*dir, "pharmaflow.exe"), filepath.Join(*dir, "pgsql")
	conf := filepath.Join(server, "config.json")
	before, err := os.ReadFile(conf)
	if err != nil {
		return err
	}
	if _, err := os.Stat(exe); err != nil { // uninstalled earlier, only the data is here
		if err := extract(); err != nil {
			return err
		}
		return startServer(server)
	}
	have := major(filepath.Join(prog, "bin"))
	oldExe, oldProg := exe+".old", filepath.Join(*dir, "pgsql-"+have)
	if err := errors.Join(os.RemoveAll(oldProg), os.RemoveAll(oldExe)); err != nil {
		return err
	}
	if err := errors.Join(retry(func() error { return os.Rename(exe, oldExe) }), retry(func() error { return os.Rename(prog, oldProg) })); err != nil {
		return err
	}
	os.Remove(filepath.Join(server, cfg.StartError))
	err = extract()
	if err == nil {
		err = startServer(server)
	}
	if err == nil {
		var h *cfg.Helper
		if h, err = cfg.Load[cfg.Helper](filepath.Join(*data, "helper", "helper.json")); err == nil {
			err = waitReady(h.AllowedOrigins[0], *patience)
		}
	}
	if err == nil {
		if major(filepath.Join(prog, "bin")) == have {
			os.RemoveAll(oldProg) // same major version: the new files read the old data
		}
		return nil
	}
	stopService()
	stopServer(server)
	back := errors.Join(retry(func() error { return os.RemoveAll(exe) }), retry(func() error { return os.RemoveAll(prog) }))
	back = errors.Join(back, os.Rename(oldExe, exe), os.Rename(oldProg, prog), os.WriteFile(conf, before, 0o600))
	if back == nil {
		if back = startServer(server); back == nil {
			return fmt.Errorf("อัปเดตไม่สำเร็จ กลับไปใช้รุ่นเดิมแล้ว ข้อมูลไม่เปลี่ยน: %w", err)
		}
	}
	return errors.Join(errors.New("อัปเดตไม่สำเร็จ และกลับรุ่นเดิมไม่ได้ กู้คืนจากไฟล์สำรอง"), err, back)
}

func major(bin string) string {
	c := exec.Command(filepath.Join(bin, "postgres.exe"), "--version")
	c.SysProcAttr = hidden
	out, _ := c.Output()
	if f := strings.Fields(string(out)); len(f) > 2 {
		m, _, _ := strings.Cut(f[2], ".")
		return m
	}
	return "unknown"
}

// Windows and virus scanners hold on to a program file for a moment after it has ended.
func retry(f func() error) (err error) {
	for range 40 {
		if err = f(); err == nil {
			return nil
		}
		windows.SleepEx(250, false)
	}
	return err
}

// stopServer ends a server that does not run as a service (tests), and a PostgreSQL that was left alone after a crash.
func stopServer(server string) {
	stopPID(filepath.Join(server, "server.pid"))
	dirs, _ := filepath.Glob(filepath.Join(server, "pg*", "postmaster.pid"))
	for _, d := range dirs {
		d = filepath.Dir(d)
		bin := filepath.Join(*dir, "pgsql", "bin")
		if v := (&pg.Cluster{Data: d}).DataMajor(); v != major(bin) {
			bin = filepath.Join(*dir, "pgsql-"+v, "bin")
		}
		quiet(filepath.Join(bin, "pg_ctl.exe"), "stop", "-D", d, "-m", "fast", "-w", "-t", "30")
	}
}

func removeOld() error {
	old, _ := filepath.Glob(filepath.Join(*dir, "pgsql-*"))
	err := os.RemoveAll(filepath.Join(*dir, "pharmaflow.exe.old"))
	for _, o := range old {
		err = errors.Join(err, os.RemoveAll(o))
	}
	return err
}
