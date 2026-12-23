package app

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"github.com/google/uuid"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/pg"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/store"
)

func dataName(major string) string { return "pg-" + major }

// cluster finds the program files and the data of one PostgreSQL version.
// Setup keeps the previous version in pgsql-<major> beside the new one.
func (a *App) cluster(bin, data string) *pg.Cluster {
	return &pg.Cluster{Bin: bin, Data: filepath.Join(a.dir, data), LogDir: filepath.Join(a.dir, "logs"), Conf: a.conf, SaveCfg: a.saveConf}
}

// preparePostgres chooses the cluster and moves the shop to a new major version when setup brought one.
// The old data is only read. If anything goes wrong the shop opens with the old version, as before.
func (a *App) preparePostgres(ctx context.Context, appDir string) error {
	bin := filepath.Join(appDir, "pgsql", "bin")
	want, err := pg.Major(ctx, bin)
	if err != nil {
		return err
	}
	if a.conf.PgData == "" {
		a.conf.PgData = "pg" // first version of this program
		if _, err := os.Stat(filepath.Join(a.dir, "pg", "PG_VERSION")); err != nil {
			a.conf.PgData = dataName(want)
		}
	}
	a.pg = a.cluster(bin, a.conf.PgData)
	have := a.pg.DataMajor()
	if have == "" || have == want {
		return nil
	}
	old := a.cluster(filepath.Join(appDir, "pgsql-"+have, "bin"), a.conf.PgData)
	t0 := time.Now()
	if err := a.moveCluster(ctx, old, bin, want); err != nil {
		a.upgradeErr = fmt.Sprintf("ย้ายจาก PostgreSQL %s ไป %s ไม่สำเร็จ ยังใช้รุ่นเดิมอยู่: %v", have, want, err)
		slog.Error("postgres upgrade", "from", have, "to", want, "err", err)
		a.pg = old
		return nil
	}
	slog.Info("postgres upgraded", "from", have, "to", want, "ms", time.Since(t0).Milliseconds())
	return nil
}

func (a *App) moveCluster(ctx context.Context, old *pg.Cluster, bin, want string) error {
	if _, err := os.Stat(old.Bin); err != nil {
		return fmt.Errorf("ไม่พบโปรแกรมรุ่นเดิม: %w", err)
	}
	tmp, err := os.MkdirTemp(a.dir, "upgrade-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err := old.Start(ctx); err != nil {
		return err
	}
	defer old.Stop()
	src, err := store.OpenRaw(ctx, old.AppURL(a.conf.DBName), old.Port)
	if err != nil {
		return err
	}
	defer src.Close()
	file := filepath.Join(tmp, "data")
	want0, err := src.SumsWith(ctx, func(s string) error { return pg.Dump(ctx, bin, old.AppURL(a.conf.DBName), s, file) }) // the new pg_dump reads old servers
	if err != nil {
		return err
	}
	data := dataName(want)
	if err := os.RemoveAll(filepath.Join(a.dir, data)); err != nil { // left over from an interrupted move
		return err
	}
	n := a.cluster(bin, data)
	conf := *a.conf // its own port; saved only when everything is right
	n.Conf, n.SaveCfg = &conf, func() error { return nil }
	if err := n.Init(ctx); err != nil {
		return err
	}
	if err := n.Start(ctx); err != nil {
		return err
	}
	defer n.Stop()
	if err := n.CreateDB(ctx, conf.DBName); err != nil {
		return err
	}
	if err := pg.Restore(ctx, bin, n.AppURL(conf.DBName), file); err != nil {
		return err
	}
	dst, err := store.OpenRaw(ctx, n.AppURL(conf.DBName), n.Port)
	if err != nil {
		return err
	}
	got, err := dst.SumsLike(ctx, want0)
	dst.Close()
	if err != nil {
		return err
	}
	if d := want0.Diff(got); d != "" {
		return fmt.Errorf("ข้อมูลหลังย้ายไม่ตรง: %s", d)
	}
	if a.failReplace {
		return errors.New("จำลองความล้มเหลวก่อนสลับรุ่น")
	}
	before := a.conf.PgData
	a.conf.PgData = data
	if err := a.saveConf(); err != nil { // the moment the shop uses the new version
		a.conf.PgData = before
		return err
	}
	a.pg = a.cluster(bin, data)
	return nil
}

// migrateCopy brings the tables up to date in a copy, so that the previous program can still open the old database.
func (a *App) migrateCopy(ctx context.Context, name string) (*store.DB, error) {
	raw, err := store.OpenRaw(ctx, a.pg.AppURL(name), a.pg.Port)
	if err != nil {
		return nil, err
	}
	have, want, err := raw.Versions(ctx)
	if err != nil {
		raw.Close()
		return nil, err
	}
	if have > want {
		raw.Close()
		return nil, fmt.Errorf("ฐานข้อมูลเป็นรุ่น %d ใหม่กว่าโปรแกรมนี้ (%d)", have, want)
	}
	if have == want {
		return raw, raw.Ready(ctx)
	}
	raw.Close()
	t0 := time.Now()
	next := "shop_" + time.Now().UTC().Format("20060102150405") + "_" + uuid.NewString()[:4]
	if err := a.pg.CopyDB(ctx, name, next); err != nil {
		return nil, err
	}
	d, err := store.OpenPostgres(ctx, a.pg.AppURL(next), a.pg.Port)
	if err == nil {
		a.conf.DBName = next
		if err = a.saveConf(); err == nil {
			slog.Info("tables updated in a copy", "from", have, "to", want, "ms", time.Since(t0).Milliseconds())
			return d, nil
		}
		a.conf.DBName = name
		d.Close()
	}
	return nil, errors.Join(err, a.pg.DropDB(context.WithoutCancel(ctx), next))
}
