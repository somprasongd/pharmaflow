// Package db opens PostgreSQL, brings its structure up to date and runs transactions.
package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	files "github.com/somprasongd/pharmaflow/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/internal/accountdb"
	"github.com/somprasongd/pharmaflow/internal/platform/jobs/schema"
)

var (
	ErrBehind = errors.New("ฐานข้อมูลยังไม่ตรงกับโปรแกรมรุ่นนี้ ให้รันคำสั่ง pharmaflow migrate ก่อน")
	ErrAhead  = errors.New("ฐานข้อมูลใหม่กว่าโปรแกรมรุ่นนี้ ให้ใช้โปรแกรมรุ่นที่ใหม่กว่า")
	ErrNoApp  = errors.New("ยังไม่มีบัญชีฐานข้อมูลชื่อ pharmaflow_app ให้สร้างก่อน เซิร์ฟเวอร์ใช้บัญชีนี้")
	ErrOwner  = errors.New("บัญชีใน PF_DATABASE_URL มีสิทธิ์มากเกินไป ร้านหนึ่งอาจเห็นข้อมูลของอีกร้าน ให้ใช้บัญชี pharmaflow_app ที่ไม่ได้เป็นเจ้าของสิ่งใด ไม่มีสิทธิ์พิเศษ และไม่อยู่ในกลุ่มของบัญชีอื่น")
	ErrNotApp = errors.New("บัญชีใน PF_DATABASE_URL ต้องเป็น pharmaflow_app")

	ErrNoRights      = errors.New("ฐานข้อมูลนี้ไม่มีสิทธิ์ของบัญชีครบ มักเกิดจากการกู้คืน " + restore)
	ErrNoRowSecurity = errors.New("ฐานข้อมูลนี้มีตารางที่ไม่ได้เปิดสิทธิ์รายแถว ร้านหนึ่งอาจเห็นข้อมูลของอีกร้าน มักเกิดจากการกู้คืน " + restore + " ตารางที่พบคือ")

	ErrNotOwner         = errors.New("บัญชีใน PF_OWNER_DATABASE_URL ไม่ใช่เจ้าของตาราง ให้ใช้บัญชี")
	ErrNotDatabaseOwner = errors.New("บัญชีใน PF_OWNER_DATABASE_URL ไม่ใช่เจ้าของฐานข้อมูล ให้เจ้าของคือ")
	ErrAppMigrates      = errors.New("บัญชีใน PF_OWNER_DATABASE_URL ต้องเป็นบัญชีเจ้าของตาราง ไม่ใช่ pharmaflow_app")
)

const restore = "ให้กู้จากไฟล์สำรองลงฐานใหม่อีกครั้ง โดยไม่ใส่ -x (--no-acl), -O (--no-owner) และ --no-policies ทั้งใน pg_dump และ pg_restore แล้วรันคำสั่ง pharmaflow migrate"

var app = "pharmaflow_app" // the account of the server. The migrations have the same name.

// needsCreate names the versions after the first migrate that need the right to create in the database: those that add
// a schema or an extension. The owner of the tables may have had it only that once. A version that only adds extensions
// names them, because it needs no right for those that the owner of the database already added. PostgreSQL itself
// tells the test of db/S24 what belongs here.
var needsCreate = map[int64][]string{29: {"pg_trgm"}}

var migrations fs.FS = files.Migrations // a test adds its own

// Open connects to the database. Each step may take wait: to find a name, to be let in at one address of it, and to get
// a first answer. The first two also later, when a connection is opened again.
func Open(ctx context.Context, url string, wait time.Duration, lookup pgconn.LookupFunc) (*pgxpool.Pool, error) {
	conf, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	conf.ConnConfig.ConnectTimeout = wait
	conf.ConnConfig.LookupFunc = func(ctx context.Context, host string) ([]string, error) {
		ctx, cancel := context.WithTimeout(ctx, wait)
		defer cancel()
		return lookup(ctx, host)
	}
	pool, err := pgxpool.NewWithConfig(ctx, conf)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	if err := pool.AcquireFunc(ctx, func(conn *pgxpool.Conn) error {
		ctx, cancel := context.WithTimeout(ctx, wait)
		defer cancel()
		return conn.Ping(ctx)
	}); err != nil {
		go pool.Close() // it waits long for a connection that says nothing
		return nil, fmt.Errorf("connect to database: %w", err)
	}
	return pool, nil
}

// Migrate applies every migration that is missing and returns how many it applied, or 0 when one of them
// fails: those before it stay applied, and the next run goes on from there. The account of
// pool becomes the owner of the tables, so the server must use another one: pharmaflow_app. It returns
// ErrNoRights or ErrNoRowSecurity, as Check does, for a database that the server would refuse for that.
func Migrate(ctx context.Context, pool *pgxpool.Pool) (int, error) {
	account := accountdb.New(pool)
	if exists, err := account.HasAccount(ctx, app); err != nil {
		return 0, err
	} else if !exists {
		return 0, ErrNoApp
	}
	if isApp, err := account.IsAccount(ctx, app); err != nil {
		return 0, err
	} else if isApp {
		return 0, ErrAppMigrates
	}
	p, err := provider(pool)
	if err != nil {
		return 0, err
	}
	defer p.Close()
	if other, err := account.OtherOwner(ctx); err != nil {
		return 0, err
	} else if len(other) > 0 {
		if pending, err := p.HasPending(ctx); err != nil || pending { // an ordinary account cannot read the version
			return 0, errors.Join(fmt.Errorf("%w %s", ErrNotOwner, other[0]), err)
		}
	}
	creates, err := mustCreate(ctx, account, p)
	if err != nil {
		return 0, err
	}
	if fix, err := account.OwnerMustRun(ctx, accountdb.OwnerMustRunParams{App: app, Creates: creates}); err != nil {
		return 0, err
	} else if len(fix) > 0 {
		return 0, fmt.Errorf("%w %s", ErrNotDatabaseOwner, fix[0])
	}
	if err := notAhead(ctx, p); err != nil {
		return 0, err
	}
	done, err := p.Up(ctx)
	if err != nil {
		return len(done), err
	}
	if err := account.CloseDatabase(ctx); err != nil { // also when nothing was missing: this may be a copy
		return len(done), err
	}
	return len(done), whole(ctx, account) // or this says that all is well and the server does not start
}

// mustCreate reports whether a missing migration needs the right to create in the database.
func mustCreate(ctx context.Context, account *accountdb.Queries, p *goose.Provider) (bool, error) {
	if old, err := account.HasVersions(ctx); err != nil || !old {
		return true, err
	}
	all, err := p.Status(ctx)
	if err != nil {
		return false, err
	}
	for _, one := range all {
		extensions, listed := needsCreate[one.Source.Version]
		if !listed || one.State != goose.StatePending {
			continue
		}
		if there, err := account.HasExtensions(ctx, extensions); err != nil || !there {
			return true, err
		}
	}
	return false, nil
}

// whole asks for what a backup can lose when it is restored, and what migrate does not bring back.
func whole(ctx context.Context, account *accountdb.Queries) error {
	if lost, err := account.LostRights(ctx); err != nil {
		return err
	} else if lost {
		return ErrNoRights
	}
	if tables, err := account.WithoutRowSecurity(ctx); err != nil {
		return err
	} else if len(tables) > 0 {
		return fmt.Errorf("%w %s", ErrNoRowSecurity, tables[0])
	}
	return nil
}

// Check is what the server asks before it starts. It reports ErrOwner or ErrNotApp when row security
// may not hold for this account, ErrNoRights or ErrNoRowSecurity for a backup that was restored without
// its rights or its row security, and ErrBehind or ErrAhead when the structure does not match this program.
// The server never changes the structure by itself: an upgrade does it in a copy (ADR 0016).
func Check(ctx context.Context, pool *pgxpool.Pool) error {
	account := accountdb.New(pool)
	if strong, err := account.IsTooStrong(ctx); err != nil {
		return err
	} else if strong {
		return ErrOwner
	}
	if isApp, err := account.IsAccount(ctx, app); err != nil {
		return err
	} else if !isApp {
		return ErrNotApp
	}
	// before IsMigrated: migrate does not bring the rights back
	if err := whole(ctx, account); err != nil {
		return err
	}
	// goose would try to create its table, which this account may not
	if migrated, err := account.IsMigrated(ctx); err != nil {
		return err
	} else if !migrated {
		return ErrBehind
	}
	p, err := provider(pool)
	if err != nil {
		return err
	}
	defer p.Close()
	if err := notAhead(ctx, p); err != nil {
		return err
	}
	pending, err := p.HasPending(ctx)
	if err != nil {
		return err
	}
	if pending {
		return ErrBehind
	}
	return nil
}

// Older reports whether a migration of this program is missing. Check does not look at that when the account may
// create temporary things.
func Older(ctx context.Context, pool *pgxpool.Pool) (bool, error) {
	p, err := provider(pool)
	if err != nil {
		return false, err
	}
	defer p.Close()
	return p.HasPending(ctx)
}

func notAhead(ctx context.Context, p *goose.Provider) error {
	current, newest, err := p.GetVersions(ctx)
	if err != nil {
		return err
	}
	if current > newest {
		return ErrAhead
	}
	return nil
}

func provider(pool *pgxpool.Pool) (*goose.Provider, error) {
	dir, err := fs.Sub(migrations, "migrations")
	if err != nil {
		return nil, err
	}
	options := []goose.ProviderOption{goose.WithTableName("public.goose_db_version")} // or an account named stock would get its own in that schema
	if migrations == fs.FS(files.Migrations) {                                        // the files of a test have a version 7 of their own
		// River uses its own connection. The transaction is for goose, which writes the version down: without one it
		// waits for a second connection, and the pool may have only one.
		queue := func(ctx context.Context, _ *sql.Tx) error { return schema.First(ctx, pool) }
		options = append(options, goose.WithGoMigrations(goose.NewGoMigration(7, &goose.GoFunc{RunTx: queue}, nil)))
	}
	return goose.NewProvider(goose.DialectPostgres, stdlib.OpenDBFromPool(pool), dir, options...)
}
