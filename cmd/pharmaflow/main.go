// Command pharmaflow is the shop server.
package main

import (
	"cmp"
	"context"
	"errors"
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

	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/disk"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/jobs"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
	"github.com/somprasongd/pharmaflow/internal/server"
	"github.com/somprasongd/pharmaflow/web"
)

var version = "dev" // set by the release build

const usage = `วิธีใช้: pharmaflow <คำสั่ง>

  serve         เปิดเซิร์ฟเวอร์
  migrate       ปรับโครงฐานข้อมูลให้ตรงกับโปรแกรมรุ่นนี้
  create-shop   สร้างร้านแรกพร้อมเจ้าของ ถามชื่อและรหัสผ่านทีละข้อ
  version       แสดงรุ่นของโปรแกรม

ค่าตั้ง (ตัวแปรสภาพแวดล้อม)
  PF_DATABASE_URL         ที่อยู่ PostgreSQL ของ serve และ create-shop ใช้บัญชี pharmaflow_app
  PF_OWNER_DATABASE_URL   ที่อยู่เดียวกันของ migrate ใช้บัญชีเจ้าของตาราง
  PF_LISTEN               ที่อยู่ที่เปิดรับ ค่าเริ่มต้น 127.0.0.1:8080
  PF_LOG_DIR              โฟลเดอร์ของ log รวมไม่เกิน 50 MB ค่าเริ่มต้น /var/log/pharmaflow
                          หรือ %ProgramData%\PharmaFlow\logs บน Windows
  PF_FILES_DIR            โฟลเดอร์ของรูปและไฟล์แนบ ต้องมีอยู่แล้ว ค่าเริ่มต้น /var/lib/pharmaflow/files
                          หรือ %ProgramData%\PharmaFlow\files บน Windows
  PF_FILES_S3_URL         ใช้ที่เก็บแบบ S3 แทนโฟลเดอร์ เขียน https://เครื่อง:พอร์ต/ชื่อ-bucket
  PF_FILES_S3_KEY_ID      บัญชีของ S3 (access key ID)
  PF_FILES_S3_SECRET      รหัสของบัญชีนั้น (secret access key)
  PF_FILES_S3_REGION      region ของ S3 ค่าเริ่มต้น us-east-1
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
	case "create-shop":
		err = guarded(func() error { return createShop(ctx, stdout) })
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
		if form := harmless[pg.Code]; form != nil && form.MatchString(pg.Message) && !log.Raised(pg) && !closing(pg) {
			continue
		}
		short := inShort(pg)
		text = strings.ReplaceAll(text, pg.Error(), short)
		if pg.Message != "" && strings.Contains(text, pg.Message) {
			return short // somebody wrote the message in another way
		}
	}
	return text
}

// inShort says what may be known of an error whose own message is not shown.
func inShort(pg *pgconn.PgError) string {
	switch {
	case log.SharedMemoryFull(pg):
		return "หน่วยความจำร่วมของ PostgreSQL เต็ม ไม่ใช่ดิสก์เต็ม (รหัส 53100) ถ้าใช้ Docker ให้เพิ่ม shm_size ของ PostgreSQL แล้วรันใหม่"
	case closing(pg):
		return "ถอนสิทธิ์สร้างของชั่วคราวของบัญชี pharmaflow_app ไม่สำเร็จ (รหัส " + cmp.Or(log.Code(pg), "ที่ไม่รู้จัก") + ") เซิร์ฟเวอร์จึงยังเปิดไม่ได้ ให้ PF_OWNER_DATABASE_URL ใช้บัญชีเจ้าของฐาน และให้ทุกบัญชีที่เคยให้สิทธิ์ TEMPORARY ต่อ รวมถึง pharmaflow_app ถอนสิทธิ์นั้น บัญชี pharmaflow_app ต้องไม่อยู่ในกลุ่มของบัญชีอื่นและไม่มีสิทธิ์พิเศษ แล้วรัน pharmaflow migrate ใหม่"
	}
	short := "PostgreSQL แจ้งข้อผิดพลาดรหัส " + cmp.Or(log.Code(pg), "ที่ไม่รู้จัก")
	if name := log.Constraint(pg); name != "" {
		short += " constraint " + name
	}
	return short + " (ไม่แสดงข้อความ เพราะอาจมีข้อมูลในแถว)"
}

var inClose = regexp.MustCompile(`(?m)^PL/pgSQL function platform\.close_database\(\) line [0-9]+ at `)

// closing reports whether the right to create temporary things could not be taken away because of the rights of
// an account. Any other reason, such as a full disk, says itself what to do. A row can at most make somebody
// read that advice for nothing.
func closing(pg *pgconn.PgError) bool {
	if pg.Code == "42501" && pg.Message == "permission denied for function close_database" {
		return true
	}
	return inClose.MatchString(pg.Where) && (pg.Code == "42501" || pg.Code == "2BP01" || log.Raised(pg))
}

// refusals returns every error of PostgreSQL inside err, but not why it refused a connection: no row was
// read by then.
func refusals(err any) (all []*pgconn.PgError) {
	switch e := err.(type) {
	case *pgconn.ConnectError, *refused:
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

func migrate(ctx context.Context, stdout io.Writer) error {
	return within(ctx, "PF_OWNER_DATABASE_URL", func(pool *pgxpool.Pool) error {
		n, err := db.Migrate(ctx, pool)
		if err != nil {
			return err
		}
		// The work is done, also when nobody can read this.
		_, _ = fmt.Fprintf(stdout, "ฐานข้อมูลตรงกับโปรแกรมแล้ว (ปรับ %d รายการ)\n", n)
		return nil
	})
}

// What db.ErrBehind means when the account may create temporary things: that, or that too.
var (
	errReopened      = errors.New("บัญชี pharmaflow_app สร้างของชั่วคราวในฐานนี้ได้ มักเกิดหลังกู้ข้อมูลหรือคัดลอกฐาน ให้รันคำสั่ง pharmaflow migrate ก่อน")
	errReopenedOlder = errors.New("ฐานข้อมูลเก่ากว่าโปรแกรมรุ่นนี้ และบัญชี pharmaflow_app สร้างของชั่วคราวในฐานนี้ได้ มักเกิดหลังกู้ข้อมูลเก่า ให้รันคำสั่ง pharmaflow migrate ก่อน")
)

// behind says which of them it is. When a question fails it says no more than what is known.
func behind(err error, reopened, older func() (bool, error)) error {
	if open, failed := reopened(); failed != nil || !open {
		return err
	}
	if old, failed := older(); failed == nil && old {
		return errReopenedOlder
	}
	return errReopened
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
	log.Known(jobs.ErrJob, "jobs: a job needs a kind such as sale.sold, listed once with who does it and no limit below 0, and the id of a row")
	log.Known(errReopened, "db: the account may create temporary things, as after a restore, run migrate")
	log.Known(errReopenedOlder, "db: the structure is older than this program and the account may create temporary things, run migrate")
	knownAddress()
	audit.KnownToLog()
	knownFiles()
	defer log.Open(logFolder())()
	err := guarded(func() error { return work(ctx) })
	if err != nil {
		log.Error(ctx, "server stopped with an error", log.Err(err))
	} else {
		log.Info(ctx, "server stopped")
	}
	return err
}

// patience is how long the server waits for its last requests and jobs. Fiber closes a connection that did not
// send the whole header of its first request after 5 seconds, so it is longer than that. Docker kills the program
// after 10, and the last lines of the log must be written before.
var patience = 7 * time.Second

// probing is how long after the stop the server waits until the check of the storage has removed its file. It counts
// from the stop, so nothing takes longer than patience because of it.
var probing = 5 * time.Second

func start(ctx context.Context) error {
	disk.Start(ctx, logFolder()) // first, because a full disk can be why the database does not answer
	store, err := storage()
	if err != nil {
		return err
	}
	return within(ctx, "PF_DATABASE_URL", func(pool *pgxpool.Pool) error { return listen(ctx, pool, store) })
}

// stopped says whether a request was still running. Fiber gives another error than that the time was over
// only when nothing was running any more. Half a header on a connection that had an answer before counts as
// running: Fiber does not tell the two apart.
func stopped(ctx context.Context, err error) {
	if errors.Is(err, context.DeadlineExceeded) {
		log.Error(ctx, "a request was not finished when the server stopped", log.Err(err))
		return
	}
	log.Info(ctx, "every request was finished when the server stopped")
	if err != nil {
		log.Error(ctx, "the server could not close its port", log.Err(err))
	}
}

// kinds is the list of jobs. A test has its own.
var kinds = server.Jobs

// shut closes the pool. That waits for every connection that is in use, and by now only what did not listen has one:
// PostgreSQL undoes its transaction when the program ends.
func shut(ctx context.Context, pool *pgxpool.Pool) {
	closed := make(chan struct{})
	go func() { pool.Close(); close(closed) }()
	select {
	case <-closed:
	case <-time.After(500 * time.Millisecond):
		log.Error(ctx, "a connection to the database was still in use when the server stopped")
	}
}

func listen(ctx context.Context, pool *pgxpool.Pool, store *files.Store) (err error) {
	ctx, giveUp := context.WithCancelCause(ctx)
	defer giveUp(nil)
	answers := time.AfterFunc(starting, func() { giveUp(errLate) })
	defer func() {
		if err != nil && errors.Is(context.Cause(ctx), errLate) && !errors.Is(err, db.ErrBehind) {
			err = fmt.Errorf("%w: %w", errLate, err)
		}
	}()
	if err := db.Check(ctx, pool); err != nil {
		if errors.Is(err, db.ErrBehind) {
			return behind(err, func() (bool, error) { return audit.Reopened(ctx, pool) }, func() (bool, error) { return db.Older(ctx, pool) })
		}
		return err
	}
	listen := os.Getenv("PF_LISTEN")
	if listen == "" {
		listen = "127.0.0.1:8080"
	}
	log.Info(ctx, "server starting", log.Version(version), log.Listen(listen))
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	late, wait := make(chan struct{}), patience // late is when the server waited as long as it may
	context.AfterFunc(ctx, func() { time.AfterFunc(wait, func() { close(late) }) })
	queue, err := jobs.Start(ctx, pool, kinds(pool, store)...)
	if err != nil {
		return err
	}
	defer func() {
		stop() // also when the port is in use
		select {
		case <-queue.Stopped():
		case <-late: // also when only the requests took all the time, or PostgreSQL does not answer
		}
		for _, kind := range queue.Running() {
			log.Error(ctx, "a job was not finished when the server stopped, and begins again after the next start", log.Job(string(kind)))
		}
	}()
	if !answers.Stop() {
		return errLate
	}
	defer tryStorage(ctx, store)(stop) // nobody waits for the check before the stop: the shop sells without pictures
	app := server.New(version, pool, web.Files(), store)
	app.Hooks().OnPostShutdown(func(err error) error { // the only place where Fiber tells it
		stopped(ctx, err)
		return nil
	})
	return app.Listen(listen, fiber.ListenConfig{
		DisableStartupMessage: true,
		GracefulContext:       ctx,
		ShutdownTimeout:       wait,
	})
}
