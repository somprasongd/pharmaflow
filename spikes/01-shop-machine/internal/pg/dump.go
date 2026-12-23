package pg

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// tool runs a PostgreSQL client program. The password goes through the environment: other users can read command lines.
func tool(ctx context.Context, bin, name, url string, args ...string) error {
	c, err := pgconn.ParseConfig(url)
	if err != nil {
		return err
	}
	path := name // VPS image: from PATH
	if runtime.GOOS == "windows" {
		path = filepath.Join(bin, name+".exe")
	}
	cmd := exec.CommandContext(ctx, path, append(args, "-h", c.Host, "-p", strconv.Itoa(int(c.Port)), "-U", c.User, "-d", c.Database, "-w")...)
	hideWindow(cmd)
	cmd.Env = append(os.Environ(), "PGPASSWORD="+c.Password, "LC_MESSAGES=C")
	if c.TLSConfig == nil {
		cmd.Env = append(cmd.Env, "PGSSLMODE=disable")
	}
	return run(cmd)
}

// Dump writes everything as it was at the exported snapshot. It is not compressed, because the backup file is.
func Dump(ctx context.Context, bin, url, snapshot, file string) error {
	return tool(ctx, bin, "pg_dump", url, "-Fc", "-Z0", "--no-owner", "--no-acl", "--snapshot="+snapshot, "-f", file)
}

// Restore replaces everything in the database with the dump.
func Restore(ctx context.Context, bin, url, file string) error {
	if _, err := os.Stat(file); err != nil {
		return fmt.Errorf("dump: %w", err)
	}
	// Tables that are not in the dump, from a newer version of the program, must go too.
	c, err := pgx.Connect(ctx, url)
	if err != nil {
		return err
	}
	_, err = c.Exec(ctx, "drop schema public cascade; create schema public")
	c.Close(ctx)
	if err != nil {
		return err
	}
	return tool(ctx, bin, "pg_restore", url, "--no-owner", "--no-acl", "--single-transaction", "--exit-on-error", file)
}
