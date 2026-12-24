// Package db opens PostgreSQL, brings its structure up to date and runs transactions.
package db

import (
	"context"
	"errors"
	"fmt"
	"io/fs"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	files "github.com/somprasongd/pharmaflow/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/internal/accountdb"
)

var (
	ErrBehind = errors.New("ฐานข้อมูลยังไม่ตรงกับโปรแกรมรุ่นนี้ ให้รันคำสั่ง pharmaflow migrate ก่อน")
	ErrAhead  = errors.New("ฐานข้อมูลใหม่กว่าโปรแกรมรุ่นนี้ ให้ใช้โปรแกรมรุ่นที่ใหม่กว่า")
	ErrNoApp  = errors.New("ยังไม่มีบัญชีฐานข้อมูลชื่อ pharmaflow_app ให้สร้างก่อน เซิร์ฟเวอร์ใช้บัญชีนี้")
	ErrOwner  = errors.New("บัญชีใน PF_DATABASE_URL มีสิทธิ์มากเกินไป ร้านหนึ่งอาจเห็นข้อมูลของอีกร้าน ให้ใช้บัญชี pharmaflow_app ที่ไม่ได้เป็นเจ้าของสิ่งใด ไม่มีสิทธิ์พิเศษ และไม่อยู่ในกลุ่มของบัญชีอื่น")
	ErrNotApp = errors.New("บัญชีใน PF_DATABASE_URL ต้องเป็น pharmaflow_app")

	ErrNoRights = errors.New("ฐานข้อมูลนี้กู้คืนมาโดยไม่มีสิทธิ์ของบัญชีติดมาด้วย ให้กู้จากไฟล์สำรองลงฐานใหม่อีกครั้ง โดยไม่ใส่ -x (--no-acl) และ -O (--no-owner) ทั้งใน pg_dump และ pg_restore แล้วรันคำสั่ง pharmaflow migrate")

	ErrNotOwner         = errors.New("บัญชีใน PF_OWNER_DATABASE_URL ไม่ใช่เจ้าของตาราง ให้ใช้บัญชี")
	ErrNotDatabaseOwner = errors.New("บัญชีใน PF_OWNER_DATABASE_URL ไม่ใช่เจ้าของฐานข้อมูล ให้เจ้าของคือ")
	ErrAppMigrates      = errors.New("บัญชีใน PF_OWNER_DATABASE_URL ต้องเป็นบัญชีเจ้าของตาราง ไม่ใช่ pharmaflow_app")
)

var app = "pharmaflow_app" // the account of the server. The migrations have the same name.

var migrations fs.FS = files.Migrations // a test adds its own

func Open(ctx context.Context, url string) (*pgxpool.Pool, error) {
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("connect to database: %w", err)
	}
	return pool, nil
}

// Migrate applies every migration that is missing and returns how many it applied. The account of
// pool becomes the owner of the tables, so the server must use another one: pharmaflow_app.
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
	if fix, err := account.MustBeClosed(ctx, app); err != nil {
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
	return len(done), account.CloseDatabase(ctx) // also when nothing was missing: this may be a copy
}

// Check is what the server asks before it starts. It reports ErrOwner or ErrNotApp when row security
// may not hold for this account, ErrNoRights for a backup that was restored without its rights, and
// ErrBehind or ErrAhead when the structure does not match this program. The server never changes the
// structure by itself: an upgrade does it in a copy (ADR 0016).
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
	if lost, err := account.LostRights(ctx); err != nil {
		return err
	} else if lost {
		return ErrNoRights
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
	return goose.NewProvider(goose.DialectPostgres, stdlib.OpenDBFromPool(pool), dir,
		goose.WithTableName("public.goose_db_version")) // or an account named stock would get its own in that schema
}
