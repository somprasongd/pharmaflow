// Command pharmaflow is the shop server.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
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
		fmt.Fprintln(os.Stderr, "ผิดพลาด:", err)
		os.Exit(1)
	}
}

func open(ctx context.Context, setting string) (*pgxpool.Pool, error) {
	url := os.Getenv(setting)
	if url == "" {
		return nil, errors.New("ยังไม่ได้ตั้ง " + setting)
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

func serve(ctx context.Context) error {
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
	slog.Info("server starting", "version", version, "listen", listen)
	return server.New(version, pool, web.Files()).Listen(listen, fiber.ListenConfig{
		DisableStartupMessage: true,
		GracefulContext:       ctx,
		ShutdownTimeout:       10 * time.Second,
	})
}
