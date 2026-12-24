// Command pharmaflow is the shop server.
package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
	"github.com/somprasongd/pharmaflow/internal/server"
	"github.com/somprasongd/pharmaflow/web"
)

var version = "dev" // set by the release build

const usage = `วิธีใช้: pharmaflow <คำสั่ง>

  serve     เปิดเซิร์ฟเวอร์
  migrate   ปรับโครงฐานข้อมูลให้ตรงกับโปรแกรมรุ่นนี้
  version   แสดงรุ่นของโปรแกรม

ค่าตั้ง (ตัวแปรสภาพแวดล้อม)
  PF_DATABASE_URL         ที่อยู่ PostgreSQL ของ serve ใช้บัญชี pharmaflow_app
  PF_OWNER_DATABASE_URL   ที่อยู่เดียวกันของ migrate ใช้บัญชีเจ้าของตาราง
  PF_LISTEN               ที่อยู่ที่เปิดรับ ค่าเริ่มต้น 127.0.0.1:8080
  PF_LOG_DIR              โฟลเดอร์ของ log รวมไม่เกิน 50 MB ค่าเริ่มต้น /var/log/pharmaflow
                          หรือ %ProgramData%\PharmaFlow\logs บน Windows
`

func main() {
	if len(os.Args) != 2 {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var err error
	switch os.Args[1] {
	case "serve":
		err = serve(ctx)
	case "migrate":
		err = migrate(ctx)
	case "version":
		fmt.Println(version)
	default:
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "ผิดพลาด:", explain(err))
		os.Exit(1)
	}
}

// missing is a setting that is not there. The log shows the name of this type.
type missing string

func (m missing) Error() string { return "ยังไม่ได้ตั้ง " + string(m) }

// explain is what a person at the screen reads, and what Docker keeps. The message of PostgreSQL
// stays only for errors about the connection, the account, the structure or the machine: any other
// can quote a value from a row.
func explain(err error) string {
	pg, ok := errors.AsType[*pgconn.PgError](err)
	if !ok || len(pg.Code) == 5 && slices.Contains([]string{"08", "28", "3D", "3F", "42", "53", "55", "57", "58"}, pg.Code[:2]) {
		return err.Error()
	}
	short := "ฐานข้อมูลไม่รับข้อมูล รหัส " + pg.Code
	if pg.ConstraintName != "" {
		short += " constraint " + pg.ConstraintName
	}
	return strings.ReplaceAll(err.Error(), pg.Error(), short)
}

func logFolder() string {
	if dir := os.Getenv("PF_LOG_DIR"); dir != "" {
		return dir
	}
	if runtime.GOOS == "windows" {
		return filepath.Join(os.Getenv("ProgramData"), "PharmaFlow", "logs")
	}
	return "/var/log/pharmaflow"
}

func open(ctx context.Context, setting string) (*pgxpool.Pool, error) {
	url := os.Getenv(setting)
	if url == "" {
		return nil, missing(setting)
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return db.Open(ctx, url)
}

func migrate(ctx context.Context) error {
	pool, err := open(ctx, "PF_OWNER_DATABASE_URL")
	if err != nil {
		return err
	}
	defer pool.Close()
	n, err := db.Migrate(ctx, pool)
	if err != nil {
		return err
	}
	fmt.Printf("ฐานข้อมูลตรงกับโปรแกรมแล้ว (ปรับ %d รายการ)\n", n)
	return nil
}

func serve(ctx context.Context) (err error) {
	log.Known(db.ErrBehind, db.ErrAhead, db.ErrNoApp, db.ErrOwner, db.ErrNotApp, db.ErrNested, db.ErrNoActor, db.ErrNoShop)
	defer log.Open(logFolder())()
	defer func() {
		if err != nil {
			log.Error(ctx, "server stopped with an error", log.Err(err))
		} else {
			log.Info(ctx, "server stopped")
		}
	}()
	pool, err := open(ctx, "PF_DATABASE_URL")
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := db.Check(ctx, pool); err != nil {
		return err
	}
	listen := os.Getenv("PF_LISTEN")
	if listen == "" {
		listen = "127.0.0.1:8080"
	}
	log.Info(ctx, "server starting", log.Version(version), log.Listen(listen))
	return server.New(version, pool, web.Files()).Listen(listen, fiber.ListenConfig{
		DisableStartupMessage: true,
		GracefulContext:       ctx,
		ShutdownTimeout:       10 * time.Second,
	})
}
