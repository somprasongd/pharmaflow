// Command pharmaflow is the shop server.
package main

import (
	"cmp"
	"context"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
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
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, os.Args[1:], os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}

// run is the whole program. It returns the exit code.
func run(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	command := ""
	if len(args) == 1 {
		command = args[0]
	}
	var err error
	switch command {
	case "serve":
		err = serve(ctx, start)
	case "migrate":
		err = guarded(func() error { return migrate(ctx, stdout) })
	case "version":
		_, err = fmt.Fprintln(stdout, version)
	default:
		_, _ = fmt.Fprint(stderr, usage)
		return 2
	}
	if err != nil {
		_, _ = fmt.Fprintln(stderr, "ผิดพลาด:", explain(err))
		return 1
	}
	return 0
}

// guarded turns a panic into an error. Go would print the value, which can hold a row.
func guarded(work func() error) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = log.Caught(r)
		}
	}()
	return work()
}

// missing is a setting that is not there. The log shows the name of this type.
type missing string

func (m missing) Error() string { return "ยังไม่ได้ตั้ง " + string(m) }

// harmless are the messages of PostgreSQL that an administrator can act on and that name nothing but the
// structure: read-only, no rights, disk full, in use by something else, shut down. The code alone is not
// enough, because the same code can come with a value, such as the name of a file. The forms come from
// trials with PostgreSQL 19, and for a full disk also from its source: md.c, buffile.c, copydir.c, xlog.c.
// Any other message can quote a row: only its code is shown, also when the reason is one of these.
var harmless = map[string]*regexp.Regexp{
	"0A000": regexp.MustCompile(`^cannot alter type of a column used (by|in) [a-z ]+$`),
	"25006": regexp.MustCompile(`^cannot execute [A-Za-z_() ]+ in a read-only transaction$`),
	"2BP01": regexp.MustCompile(`^cannot drop [a-z0-9_.,() ]+ because other objects depend on it$`),
	"42501": regexp.MustCompile(`^(permission denied for|must be owner of) (database|function|schema|sequence|table|type|view) [a-z0-9_.]+$|^permission denied to [a-z ]+$`),
	"53100": regexp.MustCompile(`^could not (` +
		`(create|extend|write to|write blocks [0-9]+\.\.[0-9]+ in) file "(base|global|pg_tblspc|pg_wal)/[A-Za-z0-9_./]+"( with FileFallocate\(\))?: No space left on device|` +
		`extend file "(base|global|pg_tblspc)/[A-Za-z0-9_./]+": wrote only [0-9]+ of [0-9]+ bytes at block [0-9]+)$`),
	"57P01": regexp.MustCompile(`^terminating connection due to administrator command$`),
}

// explain is what a person at the screen reads, and what Docker keeps.
func explain(err error) string {
	text := err.Error()
	for _, pg := range refusals(err) {
		if form := harmless[pg.Code]; form != nil && form.MatchString(pg.Message) && !log.Raised(pg) {
			continue
		}
		short := "PostgreSQL แจ้งข้อผิดพลาดรหัส " + cmp.Or(log.Code(pg), "ที่ไม่รู้จัก")
		if name := log.Constraint(pg); name != "" {
			short += " constraint " + name
		}
		short += " (ไม่แสดงข้อความ เพราะอาจมีข้อมูลในแถว)"
		text = strings.ReplaceAll(text, pg.Error(), short)
		if pg.Message != "" && strings.Contains(text, pg.Message) {
			return short // somebody wrote the message in another way
		}
	}
	return text
}

// refusals returns every error of PostgreSQL inside err, but not why it refused a connection: no row was
// read by then.
func refusals(err any) (all []*pgconn.PgError) {
	switch e := err.(type) {
	case *pgconn.ConnectError:
	case *pgconn.PgError:
		all = append(all, e)
	case interface{ Unwrap() error }:
		all = refusals(e.Unwrap())
	case interface{ Unwrap() []error }:
		for _, inner := range e.Unwrap() {
			all = append(all, refusals(inner)...)
		}
	}
	return all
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

func migrate(ctx context.Context, stdout io.Writer) error {
	pool, err := open(ctx, "PF_OWNER_DATABASE_URL")
	if err != nil {
		return err
	}
	defer pool.Close()
	n, err := db.Migrate(ctx, pool)
	if err != nil {
		return err
	}
	// The work is done, also when nobody can read this.
	_, _ = fmt.Fprintf(stdout, "ฐานข้อมูลตรงกับโปรแกรมแล้ว (ปรับ %d รายการ)\n", n)
	return nil
}

// serve runs work, which is the server, with the log open until the last line.
func serve(ctx context.Context, work func(context.Context) error) error {
	log.Known(db.ErrBehind, "db: the structure is older than this program, run migrate")
	log.Known(db.ErrAhead, "db: the structure is newer than this program")
	log.Known(db.ErrOwner, "db: the account has too many rights")
	log.Known(db.ErrNotApp, "db: the account is not pharmaflow_app")
	log.Known(db.ErrNoRights, "db: the rights of the accounts are missing, restore the backup again")
	log.Known(db.ErrNoRowSecurity, "db: a table has no row security, restore the backup again")
	log.Known(db.ErrNested, "db: a transaction inside another one")
	log.Known(db.ErrNoActor, "db: no actor")
	log.Known(db.ErrNoShop, "db: no such shop")
	defer log.Open(logFolder())()
	err := guarded(func() error { return work(ctx) })
	if err != nil {
		log.Error(ctx, "server stopped with an error", log.Err(err))
	} else {
		log.Info(ctx, "server stopped")
	}
	return err
}

func start(ctx context.Context) error {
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
