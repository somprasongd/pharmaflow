package app

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"filippo.io/age"
	"github.com/gofiber/fiber/v3"
	"github.com/google/uuid"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/lan"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/pg"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/store"
)

// A backup is a tar inside gzip+age. Format 2 holds a pg_dump archive (PostgreSQL, what the real program will use).
// Format 1 holds a SQLite file (from the SQLite experiment); it can be restored into either engine.
type manifest struct {
	Format  int           `json:"format"`
	Engine  string        `json:"engine"` // where it came from, for information only
	Created time.Time     `json:"created"`
	Sums    store.Sums    `json:"sums"`
	Lan     *lan.Identity `json:"lan,omitempty"`
}

type BackupResult struct {
	File  string `json:"file"`
	Bytes int64  `json:"bytes"`
	Ms    int64  `json:"ms"`
	Bills int64  `json:"bills"`
}

func (a *App) backupLoop(ctx context.Context) {
	if a.conf.BackupEveryMin <= 0 {
		return
	}
	t := time.NewTicker(time.Duration(a.conf.BackupEveryMin) * time.Minute)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if _, err := a.Backup(ctx, false); err != nil {
				slog.Error("backup", "err", err)
			}
		}
	}
}

// Backup makes one encrypted file. With verify it first restores the dump into a scratch database and compares every table:
// afterwards nobody on this machine can open the file, because only the owner has the recovery key.
func (a *App) Backup(ctx context.Context, verify bool) (*BackupResult, error) {
	a.job.Lock()
	defer a.job.Unlock()
	t0, db := time.Now(), a.db.Load()
	r, err := a.backup(ctx, db, verify)
	msg, file, size := any(nil), any(nil), any(nil)
	if err != nil {
		msg = err.Error()
	} else {
		r.Ms = time.Since(t0).Milliseconds()
		file, size = r.File, r.Bytes
	}
	if _, e := db.Exec(context.WithoutCancel(ctx), "insert into backup_log(at,file,bytes,ok,message) values($1,$2,$3,$4,$5)", store.Time(t0), file, size, err == nil, msg); e != nil {
		slog.Error("backup log", "err", e)
	}
	return r, err
}

func (a *App) backup(ctx context.Context, db *store.DB, verify bool) (*BackupResult, error) {
	if a.conf.BackupDir == "" || a.conf.BackupRecipient == "" {
		return nil, errors.New("ยังไม่ได้ตั้งที่เก็บสำรอง")
	}
	to, err := age.ParseX25519Recipient(a.conf.BackupRecipient)
	if err != nil {
		return nil, err
	}
	tmp, err := os.MkdirTemp(a.dir, "backup-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmp)
	plain, m := filepath.Join(tmp, "data"), manifest{Engine: db.Engine, Created: time.Now(), Lan: a.identity()}
	if db.Engine == store.SQLite {
		m.Format = 1
		if err := db.VacuumInto(ctx, plain); err != nil {
			return nil, err
		}
		if m.Sums, err = checkFile(ctx, plain); err != nil {
			return nil, err
		}
	} else {
		m.Format = 2
		// The sums and the dump see the same moment, although the shop keeps selling.
		m.Sums, err = db.SumsWith(ctx, func(snapshot string) error { return pg.Dump(ctx, a.pg.Bin, a.pgURL(a.conf.DBName), snapshot, plain) })
		if err != nil {
			return nil, err
		}
		if verify {
			if err := a.verifyDump(ctx, plain, m.Sums); err != nil {
				return nil, fmt.Errorf("ทดสอบกู้ไม่ผ่าน: %w", err)
			}
		}
	}
	if err := os.MkdirAll(a.conf.BackupDir, 0o755); err != nil {
		return nil, err
	}
	final := filepath.Join(a.conf.BackupDir, "pharmaflow-"+time.Now().Format("20060102-150405.000")+".pfbak")
	part := final + ".part" // a sync program must never see a half-written backup under its final name
	if err := pack(part, plain, m, to); err != nil {
		os.Remove(part)
		return nil, err
	}
	if err := os.Rename(part, final); err != nil {
		return nil, err
	}
	a.prune()
	st, err := os.Stat(final)
	if err != nil {
		return nil, err
	}
	return &BackupResult{File: final, Bytes: st.Size(), Bills: m.Sums["sale"].Rows}, nil
}

// prune keeps the newest 48 files; the real program needs hourly/daily/monthly tiers.
func (a *App) prune() {
	l, _ := filepath.Glob(filepath.Join(a.conf.BackupDir, "pharmaflow-*.pfbak"))
	sort.Strings(l)
	for len(l) > 48 {
		os.Remove(l[0])
		l = l[1:]
	}
}

func checkFile(ctx context.Context, path string) (store.Sums, error) {
	d, err := store.OpenSQLite(ctx, path)
	if err != nil {
		return nil, err
	}
	defer d.Close()
	if err := d.IntegrityCheck(ctx); err != nil {
		return nil, err
	}
	return d.Sums(ctx)
}

func pack(dst, src string, m manifest, to age.Recipient) (err error) {
	f, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer func() {
		if e := f.Sync(); err == nil {
			err = e
		}
		if e := f.Close(); err == nil {
			err = e
		}
	}()
	enc, err := age.Encrypt(f, to)
	if err != nil {
		return err
	}
	gz, _ := gzip.NewWriterLevel(enc, gzip.BestSpeed)
	tw := tar.NewWriter(gz)
	mb, _ := json.Marshal(m)
	if err := tw.WriteHeader(&tar.Header{Name: "manifest.json", Mode: 0o600, Size: int64(len(mb))}); err != nil {
		return err
	}
	if _, err := tw.Write(mb); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	st, err := in.Stat()
	if err != nil {
		return err
	}
	if err := tw.WriteHeader(&tar.Header{Name: "data", Mode: 0o600, Size: st.Size()}); err != nil {
		return err
	}
	if _, err := io.Copy(tw, in); err != nil {
		return err
	}
	return errors.Join(tw.Close(), gz.Close(), enc.Close())
}

func unpack(r io.Reader, key, dst string) (*manifest, error) {
	id, err := age.ParseX25519Identity(strings.ToUpper(strings.Join(strings.Fields(key), "")))
	if err != nil {
		return nil, errors.New("กุญแจกู้คืนไม่ถูกต้อง")
	}
	dec, err := age.Decrypt(r, id)
	if err != nil {
		return nil, fmt.Errorf("เปิดไฟล์สำรองไม่ได้ กุญแจไม่ตรงหรือไฟล์เสีย: %w", err)
	}
	gz, err := gzip.NewReader(dec)
	if err != nil {
		return nil, err
	}
	tr := tar.NewReader(gz)
	var m manifest
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		switch h.Name { // names are matched, never used as paths
		case "manifest.json":
			if err := json.NewDecoder(tr).Decode(&m); err != nil {
				return nil, err
			}
		case "data", "data.sqlite":
			f, err := os.Create(dst)
			if err != nil {
				return nil, err
			}
			_, err = io.Copy(f, tr)
			if err := errors.Join(err, f.Close()); err != nil {
				return nil, err
			}
		}
	}
	if m.Format != 1 && m.Format != 2 {
		return nil, errors.New("ไฟล์สำรองคนละรูปแบบ")
	}
	return &m, nil
}

// Restore replaces an empty shop with a backup.
func (a *App) Restore(ctx context.Context, r io.Reader, key string) (*Totals, error) {
	a.job.Lock()
	defer a.job.Unlock()
	if t, err := totals(ctx, a.db.Load()); err != nil {
		return nil, err
	} else if t.Bills > 0 {
		return nil, fiber.NewError(409, "ร้านนี้มีบิลอยู่แล้ว กู้ทับไม่ได้")
	}
	tmp, err := os.MkdirTemp(a.dir, "restore-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmp)
	file := filepath.Join(tmp, "data")
	m, err := unpack(r, key, file)
	if err != nil {
		return nil, fiber.NewError(400, err.Error())
	}
	if m.Format == 2 {
		err = a.restoreDump(ctx, file, tmp, m.Sums)
	} else {
		err = a.restoreSQLite(ctx, file, tmp, m.Sums)
	}
	if err != nil {
		return nil, err
	}
	if err := a.takeOver(m.Lan); err != nil {
		return nil, fmt.Errorf("กู้ข้อมูลแล้ว แต่ใช้ที่อยู่เดิมของเซิร์ฟเวอร์ไม่ได้: %w", err)
	}
	a.startLAN(a.ctx)
	t, err := totals(ctx, a.db.Load())
	return &t, err
}

// afterRestore changes the epoch, which tells every sale machine to send again whatever it sold after this backup.
// Machines added after the backup are unknown here, so it also leaves a gap to keep their codes unused.
func afterRestore(ctx context.Context, d *store.DB) error {
	return d.Tx(ctx, func(tx *store.Tx) error {
		if _, err := tx.Exec(ctx, "update meta set value=$1 where key='epoch'", uuid.NewString()); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "update meta set value=cast(cast(value as integer)+10 as text) where key='device_seq'")
		return err
	})
}

func claim(ctx context.Context, d *store.DB) error {
	_, err := d.Exec(ctx, "update meta set value='1' where key='claimed'")
	return err
}

func (a *App) restoreSQLite(ctx context.Context, file, tmp string, want store.Sums) error {
	src, err := store.OpenSQLite(ctx, file) // also brings an older backup up to the current schema
	if err != nil {
		return err
	}
	defer src.Close()
	sums, err := src.Sums(ctx)
	if err != nil {
		return err
	}
	if d := want.Diff(sums); d != "" {
		return fmt.Errorf("ไฟล์สำรองไม่ครบ: %s", d)
	}
	// src is our own temporary copy, so these go in with the data and are committed together with it.
	if err := afterRestore(ctx, src); err != nil {
		return err
	}
	if err := claim(ctx, src); err != nil {
		return err
	}
	if a.conf.DatabaseURL != "" {
		return a.fillExternal(ctx, src, tmp)
	}
	return a.replace(ctx, a.conf.Engine, copyFrom(ctx, src))
}

func (a *App) pgURL(name string) string {
	if a.conf.DatabaseURL != "" {
		return a.conf.DatabaseURL
	}
	return a.pg.AppURL(name)
}

// loadDump restores into an existing database in one transaction, reopens it and compares every table.
func (a *App) loadDump(ctx context.Context, file, name string, want store.Sums) (*store.DB, error) {
	if err := pg.Restore(ctx, a.pg.Bin, a.pgURL(name), file); err != nil {
		return nil, err
	}
	var port func() int
	if a.conf.DatabaseURL == "" {
		port = a.pg.Port
	}
	d, err := store.OpenRaw(ctx, a.pgURL(name), port)
	if err != nil {
		return nil, err
	}
	got, err := d.SumsLike(ctx, want) // before the tables are brought up to date
	if err == nil {
		if x := want.Diff(got); x != "" {
			err = fmt.Errorf("ข้อมูลหลังกู้ไม่ตรง: %s", x)
		}
	}
	if err != nil {
		d.Close()
		return nil, err
	}
	return d, d.Ready(ctx)
}

func (a *App) verifyDump(ctx context.Context, file string, want store.Sums) error {
	if a.conf.DatabaseURL != "" {
		return errors.New("ชุดนี้ใช้ PostgreSQL ภายนอก ให้เครื่องมือของชุด VPS ทดสอบกู้แทน")
	}
	const name = "verify"
	if err := errors.Join(a.pg.DropDB(ctx, name), a.pg.CreateDB(ctx, name)); err != nil {
		return err
	}
	defer a.pg.DropDB(context.WithoutCancel(ctx), name)
	d, err := a.loadDump(ctx, file, name, want)
	if err != nil {
		return err
	}
	return d.Close()
}

func (a *App) restoreDump(ctx context.Context, file, tmp string, want store.Sums) error {
	if a.conf.Engine != store.Postgres {
		return fiber.NewError(409, "ไฟล์นี้มาจาก PostgreSQL ต้องกู้ลงร้านที่ใช้ PostgreSQL")
	}
	if a.conf.DatabaseURL == "" {
		return a.replace(ctx, store.Postgres, func(dst *store.DB, name string) (*store.DB, error) {
			dst.Close()
			d, err := a.loadDump(ctx, file, name, want)
			if err == nil {
				err = errors.Join(afterRestore(ctx, d), claim(ctx, d))
			}
			return d, err
		})
	}
	// We may not create a second database here, so restore in place. pg_restore itself is all or nothing.
	before := filepath.Join(tmp, "before")
	a.closing.Store(true)
	defer a.closing.Store(false)
	a.gate.Lock()
	defer a.gate.Unlock()
	old := a.db.Load()
	beforeSums, err := old.SumsWith(ctx, func(s string) error { return pg.Dump(ctx, a.pg.Bin, a.pgURL(""), s, before) })
	if err != nil {
		return err
	}
	// If we are killed between the restore and the new epoch, openCurrent finishes the job.
	if err := os.WriteFile(a.pendingFile(), nil, 0o600); err != nil {
		return err
	}
	d, err := a.loadDump(ctx, file, "", want)
	if err == nil && a.failReplace {
		d.Close()
		err = errors.New("จำลองความล้มเหลวหลังกู้")
	}
	if err == nil {
		err = errors.Join(afterRestore(ctx, d), claim(ctx, d))
	}
	if err != nil {
		undone, undo := a.loadDump(context.WithoutCancel(ctx), before, "", beforeSums)
		if undo == nil {
			a.db.Store(undone)
			old.Close()
			os.Remove(a.pendingFile())
		}
		return errors.Join(err, undo)
	}
	a.db.Store(d)
	old.Close()
	return os.Remove(a.pendingFile())
}

func (a *App) pendingFile() string { return filepath.Join(a.dir, "restore-pending") }

// Switch moves the shop to the other engine. Until the last step nothing about the old database changes.
func (a *App) Switch(ctx context.Context, engine string) error {
	a.job.Lock()
	defer a.job.Unlock()
	if a.conf.DatabaseURL != "" {
		return fiber.NewError(409, "ชุดนี้ใช้ PostgreSQL ภายนอก เปลี่ยนจากหน้านี้ไม่ได้")
	}
	if engine != store.SQLite && engine != store.Postgres {
		return fiber.NewError(400, "ไม่รู้จักฐานข้อมูลนี้")
	}
	if engine == a.conf.Engine {
		return fiber.NewError(409, "ใช้ฐานนี้อยู่แล้ว")
	}
	return a.replace(ctx, engine, copyFrom(ctx, a.db.Load()))
}

// fillExternal restores into a database we did not create (the VPS set) and may not replace.
// It is still empty, but keep a copy of what is there so that a failed restore can be tried again.
func (a *App) fillExternal(ctx context.Context, src *store.DB, tmp string) error {
	a.closing.Store(true)
	defer a.closing.Store(false)
	a.gate.Lock()
	defer a.gate.Unlock()
	db := a.db.Load()
	before, err := store.OpenSQLite(ctx, filepath.Join(tmp, "before.sqlite"))
	if err != nil {
		return err
	}
	defer before.Close()
	if _, err := db.CopyTo(ctx, before); err != nil {
		return err
	}
	_, err = src.CopyTo(ctx, db)
	if err == nil && a.failReplace {
		err = errors.New("จำลองความล้มเหลวหลังคัดลอก")
	}
	if err != nil {
		_, undo := before.CopyTo(context.WithoutCancel(ctx), db)
		return errors.Join(err, undo)
	}
	return nil
}

func copyFrom(ctx context.Context, src *store.DB) func(*store.DB, string) (*store.DB, error) {
	return func(dst *store.DB, _ string) (*store.DB, error) {
		_, err := src.CopyTo(ctx, dst)
		return dst, err
	}
}

// replace prepares a new database, lets fill put the data in, and switches to it by renaming the config file.
func (a *App) replace(ctx context.Context, engine string, fill func(dst *store.DB, name string) (*store.DB, error)) (err error) {
	name := "shop_" + time.Now().UTC().Format("20060102150405000")[:14] + "_" + uuid.NewString()[:4]
	// Slow preparation (first start of PostgreSQL) happens while the shop is still open.
	dst, err := a.openTarget(ctx, engine, name, true)
	if err != nil {
		return err
	}
	oldEngine, oldName, old := a.conf.Engine, a.conf.DBName, a.db.Load()
	defer func() {
		if err != nil {
			if dst != nil {
				dst.Close()
			}
			if engine == store.SQLite {
				os.Remove(a.sqlitePath(name))
			} else {
				a.pg.DropDB(context.WithoutCancel(ctx), name)
				if oldEngine == store.SQLite {
					a.stopPostgres()
				}
			}
		}
	}()
	a.closing.Store(true)
	defer a.closing.Store(false)
	a.gate.Lock()
	defer a.gate.Unlock()
	t0 := time.Now()
	if dst, err = fill(dst, name); err != nil {
		return err
	}
	if a.failReplace {
		return errors.New("จำลองความล้มเหลวก่อนสลับฐาน")
	}
	a.conf.Engine, a.conf.DBName = engine, name
	if err = a.saveConf(); err != nil { // this rename is the moment the switch happens
		a.conf.Engine, a.conf.DBName = oldEngine, oldName
		return err
	}
	a.db.Store(dst)
	old.Close()
	if oldEngine == store.Postgres && engine == store.SQLite {
		a.stopPostgres()
	}
	slog.Info("database replaced", "from", oldEngine+":"+oldName, "to", engine+":"+name, "closedMs", time.Since(t0).Milliseconds())
	return nil
}

func (a *App) switchHTTP(c fiber.Ctx) error {
	var r struct {
		Engine string `json:"engine"`
	}
	if err := json.Unmarshal(c.Body(), &r); err != nil {
		return fiber.NewError(400, err.Error())
	}
	t0 := time.Now()
	if err := a.Switch(c.Context(), r.Engine); err != nil {
		return err
	}
	return c.JSON(fiber.Map{"engine": a.conf.Engine, "ms": time.Since(t0).Milliseconds()})
}

func (a *App) restoreHTTP(c fiber.Ctx) error {
	fh, err := c.FormFile("file")
	if err != nil {
		return fiber.NewError(400, "ไม่ได้เลือกไฟล์")
	}
	f, err := fh.Open()
	if err != nil {
		return err
	}
	defer f.Close()
	t, err := a.Restore(c.Context(), f, c.FormValue("key"))
	if err != nil {
		return err
	}
	return c.JSON(t)
}
