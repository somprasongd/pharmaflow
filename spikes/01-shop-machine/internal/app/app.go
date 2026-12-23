// Package app is the shop server: it owns PostgreSQL, the API, the web files and the backups.
package app

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/gofiber/fiber/v3/middleware/static"
	"github.com/google/uuid"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/cfg"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/pg"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/store"
)

//go:embed all:web
var webFS embed.FS

type App struct {
	dir     string // <data>/server
	conf    *cfg.Server
	pg      *pg.Cluster
	db      atomic.Pointer[store.DB]
	gate    sync.RWMutex // requests hold it for reading; replacing the database holds it for writing
	closing atomic.Bool  // true while the database is being replaced: answer 503, sales stay in the browser queue
	job     sync.Mutex   // backup, restore and switch never overlap
	stopPG  context.CancelFunc
	ctx     context.Context

	failReplace bool // tests only
	upgradeErr  string

	lan        atomic.Pointer[lanState]
	lanMu      sync.Mutex
	lanStop    func()
	joinMu     sync.Mutex
	joinSecret string
	joinUntil  time.Time
	joinTries  int
}

func (a *App) saveConf() error { return cfg.Save(filepath.Join(a.dir, "config.json"), a.conf) }

func Run(ctx context.Context, appDir, dataDir string, ready func()) (err error) {
	dir := filepath.Join(dataDir, "server")
	started, why := false, filepath.Join(dir, cfg.StartError)
	os.Remove(why)
	defer func() {
		if err != nil && !started {
			os.WriteFile(why, []byte(err.Error()), 0o644) // setup shows this at once instead of waiting
		}
	}()
	conf, err := cfg.Load[cfg.Server](filepath.Join(dir, "config.json"))
	if err != nil {
		return err
	}
	if v := os.Getenv("PF_DATABASE_URL"); v != "" {
		conf.DatabaseURL, conf.Engine = v, store.Postgres
	}
	logDir := filepath.Join(dir, "logs")
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		return err
	}
	// The port is also the lock: a second copy must stop before it touches the database.
	addr := conf.Listen
	if addr == "" {
		addr = fmt.Sprintf("127.0.0.1:%d", conf.Port)
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return fmt.Errorf("another copy is running or the port is taken: %w", err)
	}
	os.WriteFile(filepath.Join(dir, "server.pid"), []byte(fmt.Sprint(os.Getpid())), 0o644)
	a := &App{dir: dir, conf: conf, ctx: ctx}
	a.lan.Store(&lanState{})
	if conf.DatabaseURL != "" {
		a.pg = &pg.Cluster{Bin: filepath.Join(appDir, "pgsql", "bin"), Conf: conf} // only pg_dump and pg_restore
	} else if err := a.preparePostgres(ctx, appDir); err != nil {
		return err
	}
	t0 := time.Now()
	if err := a.openCurrent(ctx); err != nil {
		a.stopPostgres()
		return err
	}
	defer func() {
		a.db.Load().Close()
		a.stopPostgres()
	}()
	if Break != "" {
		return errors.New("this test version always stops here")
	}
	slog.Info("database ready", "engine", conf.Engine, "ms", time.Since(t0).Milliseconds())
	go a.backupLoop(ctx)

	srv := a.routes()
	go func() { <-ctx.Done(); srv.ShutdownWithTimeout(5 * time.Second) }()
	a.startLAN(ctx)
	started = true
	if ready != nil {
		ready()
	}
	slog.Info("listening", "addr", ln.Addr().String())
	return srv.Listener(ln, fiber.ListenConfig{DisableStartupMessage: true})
}

func (a *App) openCurrent(ctx context.Context) error {
	c := a.conf
	if c.DatabaseURL != "" {
		db, err := store.OpenPostgres(ctx, c.DatabaseURL, nil)
		if err != nil {
			return err
		}
		if _, err := os.Stat(a.pendingFile()); err == nil {
			if err := afterRestore(ctx, db); err != nil {
				return err
			}
			os.Remove(a.pendingFile())
		}
		a.db.Store(db)
		return nil
	}
	first := c.DBName == ""
	name := c.DBName
	if first {
		name = "shop_1"
	}
	db, err := a.openTarget(ctx, c.Engine, name, first)
	if err != nil {
		return err
	}
	a.db.Store(db)
	if first {
		c.DBName = name
		return a.saveConf()
	}
	return nil
}

func (a *App) sqlitePath(name string) string { return filepath.Join(a.dir, "db", name+".sqlite") }

// openTarget opens (create = false) or creates a database for the given engine.
func (a *App) openTarget(ctx context.Context, engine, name string, create bool) (*store.DB, error) {
	if engine == store.SQLite {
		p := a.sqlitePath(name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return nil, err
		}
		if _, err := os.Stat(p); !create && err != nil {
			return nil, fmt.Errorf("ไม่พบไฟล์ฐานข้อมูล %s: %w", p, err) // never start an empty shop by accident
		}
		return store.OpenSQLite(ctx, p)
	}
	if err := a.startPostgres(ctx); err != nil {
		return nil, err
	}
	if create {
		if err := a.pg.DropDB(ctx, name); err != nil { // left over from an interrupted first run
			return nil, err
		}
		if err := a.pg.CreateDB(ctx, name); err != nil {
			return nil, err
		}
		return store.OpenPostgres(ctx, a.pg.AppURL(name), a.pg.Port)
	}
	return a.migrateCopy(ctx, name)
}

func (a *App) startPostgres(ctx context.Context) error {
	if a.stopPG != nil {
		return nil
	}
	if err := a.pg.Init(ctx); err != nil {
		return err
	}
	if err := a.pg.Start(ctx); err != nil {
		return err
	}
	wctx, cancel := context.WithCancel(a.ctx)
	a.stopPG = cancel
	go a.pg.Watch(wctx)
	return nil
}

func (a *App) stopPostgres() {
	if a.stopPG == nil {
		return
	}
	a.stopPG()
	a.stopPG = nil
	if err := a.pg.Stop(); err != nil {
		slog.Error("stop postgres", "err", err)
	}
}

func (a *App) routes() *fiber.App {
	s := fiber.New(fiber.Config{BodyLimit: 512 << 20, ErrorHandler: func(c fiber.Ctx, err error) error {
		code := 500
		var fe *fiber.Error
		if errors.As(err, &fe) {
			code = fe.Code
		}
		if code >= 500 && code != 503 {
			slog.Error("request", "path", c.Path(), "err", err)
		}
		return c.Status(code).JSON(fiber.Map{"error": err.Error()})
	}})
	// Only our own page may change data; other web sites open in the same browser may not.
	s.Use("/api", func(c fiber.Ctx) error {
		o := c.Get("Origin")
		if c.Method() != "GET" && o != fmt.Sprintf("http://localhost:%d", a.conf.Port) && o != fmt.Sprintf("http://127.0.0.1:%d", a.conf.Port) &&
			(a.conf.PublicOrigin == "" || o != a.conf.PublicOrigin) && (!c.RequestCtx().IsTLS() || o != a.lanOrigin()) {
			return fiber.NewError(403, "origin not allowed")
		}
		c.Set("Cache-Control", "no-store")
		return c.Next()
	})
	// Counters on the network sell. Owner work is done at the server itself, until there are real logins.
	s.Use("/api", func(c fiber.Ctx) error {
		if c.RequestCtx().IsTLS() && !slices.Contains([]string{"/api/health", "/api/enroll", "/api/catalog", "/api/sync", "/api/drugs"}, c.Path()) {
			return fiber.NewError(403, "ทำได้ที่เครื่องเซิร์ฟเวอร์เท่านั้น")
		}
		return c.Next()
	})
	s.Get("/ca.crt", func(c fiber.Ctx) error {
		ca := a.lan.Load().ca
		if ca == nil {
			return fiber.ErrNotFound
		}
		c.Set("Content-Type", "application/x-x509-ca-cert")
		return c.Send(ca.Raw)
	})
	s.Post("/api/join-code", a.joinCode)
	s.Post("/api/restore", a.restoreHTTP)
	s.Post("/api/switch", a.switchHTTP)
	s.Use("/api", func(c fiber.Ctx) error {
		if a.closing.Load() {
			return fiber.NewError(503, "กำลังย้ายฐานข้อมูล ขายต่อได้ บิลรออยู่ในเครื่อง")
		}
		a.gate.RLock()
		defer a.gate.RUnlock()
		return c.Next()
	})
	s.Get("/api/health", a.health)
	s.Post("/api/claim", func(c fiber.Ctx) error {
		_, err := a.db.Load().Exec(c.Context(), "update meta set value='1' where key='claimed'")
		if err != nil {
			return err
		}
		return c.JSON("ok")
	})
	// Until the owner chooses "new shop" or "restore", counters that are still switched on must not fill this empty database.
	s.Use("/api", func(c fiber.Ctx) error {
		if ok, err := a.claimed(c.Context()); err != nil {
			return err
		} else if !ok {
			return fiber.NewError(503, "เซิร์ฟเวอร์นี้ยังไม่ได้ตั้งร้าน")
		}
		return c.Next()
	})
	s.Post("/api/enroll", a.enroll)
	s.Get("/api/catalog", a.catalog)
	s.Post("/api/sync", a.sync)
	s.Get("/api/drugs", a.drugs)
	s.Post("/api/staff", a.staffHTTP)
	s.Get("/api/review", a.review)
	s.Post("/api/backup", func(c fiber.Ctx) error {
		r, err := a.Backup(c.Context(), c.Query("verify") != "")
		if err != nil {
			return err
		}
		return c.JSON(r)
	})
	sub, _ := fs.Sub(webFS, "web")
	s.Use("/", static.New("", static.Config{FS: sub, ModifyResponse: func(c fiber.Ctx) error {
		if !strings.HasPrefix(c.Path(), "/assets/") {
			c.Set("Cache-Control", "no-cache")
		}
		return nil
	}}))
	return s
}

type Totals struct {
	Bills     int64 `json:"bills"`
	Satang    int64 `json:"satang"`
	Lines     int64 `json:"lines"`
	Stock     int64 `json:"stock"`
	Moves     int64 `json:"moves"`
	Backorder int64 `json:"backorder"`
}

func totals(ctx context.Context, d *store.DB) (t Totals, err error) {
	err = d.QueryRow(ctx, `select (select count(*) from sale), (select cast(coalesce(sum(total_satang),0) as bigint) from sale),
	 (select count(*) from sale_line), (select cast(coalesce(sum(qty),0) as bigint) from stock_balance),
	 (select cast(coalesce(sum(qty_delta),0) as bigint) from stock_movement), (select cast(coalesce(sum(qty),0) as bigint) from backorder)`).
		Scan(&t.Bills, &t.Satang, &t.Lines, &t.Stock, &t.Moves, &t.Backorder)
	return
}

func (a *App) epoch(ctx context.Context) (e string, err error) {
	err = a.db.Load().QueryRow(ctx, "select value from meta where key='epoch'").Scan(&e)
	return
}

func (a *App) claimed(ctx context.Context) (bool, error) {
	var v string
	err := a.db.Load().QueryRow(ctx, "select value from meta where key='claimed'").Scan(&v)
	return v == "1", err
}

func (a *App) health(c fiber.Ctx) error {
	ctx, cancel := context.WithTimeout(c.Context(), 3*time.Second)
	defer cancel()
	e, err := a.epoch(ctx)
	if err != nil {
		return fiber.NewError(503, "ฐานข้อมูลยังไม่พร้อม")
	}
	t, err := totals(ctx, a.db.Load())
	if err != nil {
		return err
	}
	claimed, err := a.claimed(ctx)
	if err != nil {
		return err
	}
	var okID, badID sql.NullInt64
	var msg sql.NullString
	var file sql.NullString
	db := a.db.Load()
	db.QueryRow(ctx, "select id, file from backup_log where ok = $1 order by id desc limit 1", true).Scan(&okID, &file)
	db.QueryRow(ctx, "select id, message from backup_log where ok = $1 order by id desc limit 1", false).Scan(&badID, &msg)
	if badID.Int64 < okID.Int64 {
		msg.String = ""
	}
	drugs, _ := drugList()
	return c.JSON(fiber.Map{"version": Version, "drugs": drugs, "upgradeError": a.upgradeErr, "epoch": e, "claimed": claimed, "engine": db.Engine, "external": a.conf.DatabaseURL != "", "totals": t,
		"lastBackup": file.String, "backupError": msg.String, "backupDir": a.conf.BackupDir,
		"remote": c.RequestCtx().IsTLS(), "lan": a.lan.Load().ca != nil, "lanHost": a.conf.LanHost, "lanError": a.lan.Load().err})
}

func code(n int) string { // 1=A .. 26=Z, 27=AA
	s := ""
	for ; n > 0; n = (n - 1) / 26 {
		s = string(rune('A'+(n-1)%26)) + s
	}
	return s
}

func (a *App) enroll(c fiber.Ctx) error {
	ctx := c.Context()
	// A machine that already has a code asks to keep it, for example after this server was restored from a backup.
	var old struct{ DeviceID, DeviceCode, Join string }
	if err := json.Unmarshal(c.Body(), &old); err != nil {
		return fiber.NewError(400, err.Error())
	}
	lan := c.RequestCtx().IsTLS()
	if lan && !a.mayJoin(ctx, old.DeviceID, old.Join) {
		return fiber.NewError(403, "เครื่องนี้ยังไม่ได้รับอนุญาต ขอรหัสเพิ่มเครื่องที่เซิร์ฟเวอร์")
	}
	id, cd := uuid.NewString(), ""
	err := a.db.Load().Tx(ctx, func(tx *store.Tx) error {
		if _, err := uuid.Parse(old.DeviceID); err == nil && old.DeviceCode != "" {
			if _, err := tx.Exec(ctx, "insert into device(id,code,created_at) values($1,$2,$3) on conflict do nothing", old.DeviceID, old.DeviceCode, store.Time(time.Now())); err != nil {
				return err
			}
			var n int
			if err := tx.QueryRow(ctx, "select count(*) from device where id=$1 and code=$2", old.DeviceID, old.DeviceCode).Scan(&n); err != nil {
				return err
			}
			if n == 1 {
				id, cd = old.DeviceID, old.DeviceCode
				return nil
			}
			// Another machine owns this code: give a new one, or two machines would print the same bill number.
		}
		var n int
		if err := tx.QueryRow(ctx, "update meta set value=cast(cast(value as integer)+1 as text) where key='device_seq' returning cast(value as integer)").Scan(&n); err != nil {
			return err
		}
		cd = code(n)
		_, err := tx.Exec(ctx, "insert into device(id,code,created_at) values($1,$2,$3)", id, cd, store.Time(time.Now()))
		return err
	})
	if err != nil {
		return err
	}
	if lan { // the helper of this server belongs to the counter beside it
		return c.JSON(fiber.Map{"deviceId": id, "code": cd})
	}
	return c.JSON(fiber.Map{"deviceId": id, "code": cd, "helperPort": a.conf.HelperPort, "helperToken": a.conf.HelperToken})
}

type product struct {
	ID         int    `json:"id"`
	Code       string `json:"code"`
	Name       string `json:"name"`
	Generic    string `json:"generic"`
	Strength   string `json:"strength"`
	Unit       string `json:"unit"`
	Price      int64  `json:"price"`
	Indication string `json:"indication"`
	Usage      string `json:"usage"`
	Warning    string `json:"warning"`
	NeedsRx    bool   `json:"needsRx"`
}
type lot struct {
	ID        int    `json:"id"`
	ProductID int    `json:"productId"`
	LotNo     string `json:"lotNo"`
	Exp       string `json:"exp"`
	Qty       int    `json:"qty"`
}

func (a *App) catalog(c fiber.Ctx) error {
	ctx, db := c.Context(), a.db.Load()
	ps, ls := []product{}, []lot{}
	rows, err := db.Query(ctx, "select id,code,name,generic,strength,unit,price_satang,indication,usage,warning,needs_rx from product order by id")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var p product
		if err := rows.Scan(&p.ID, &p.Code, &p.Name, &p.Generic, &p.Strength, &p.Unit, &p.Price, &p.Indication, &p.Usage, &p.Warning, &p.NeedsRx); err != nil {
			return err
		}
		ps = append(ps, p)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows, err = db.Query(ctx, "select l.id,l.product_id,l.lot_no,cast(l.exp_date as text),b.qty from lot l join stock_balance b on b.lot_id=l.id order by l.exp_date,l.id")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var l lot
		if err := rows.Scan(&l.ID, &l.ProductID, &l.LotNo, &l.Exp, &l.Qty); err != nil {
			return err
		}
		ls = append(ls, l)
	}
	staff, pub, err := a.staffForCounters(ctx)
	if err != nil {
		return err
	}
	return c.JSON(fiber.Map{"products": ps, "lots": ls, "staff": staff, "approvalKey": pub})
}

type line struct {
	ProductID int   `json:"productId"`
	LotID     int   `json:"lotId"`
	Qty       int   `json:"qty"`
	Price     int64 `json:"price"`
}
type bill struct {
	ID     string    `json:"id"`
	BillNo string    `json:"billNo"`
	Total  int64     `json:"total"`
	Pay    string    `json:"pay"`
	SoldAt time.Time `json:"soldAt"`
	Lines  []line    `json:"lines"`

	Approval *approval `json:"approval,omitempty"` // counters of the previous version do not send it
}
type syncReq struct {
	DeviceID   string `json:"deviceId"`
	DeviceCode string `json:"deviceCode"`
	Bills      []bill `json:"bills"`
}
type rejected struct {
	ID     string `json:"id"`
	Reason string `json:"reason"`
}

func (a *App) sync(c fiber.Ctx) error {
	ctx := c.Context()
	var r syncReq
	if err := json.Unmarshal(c.Body(), &r); err != nil {
		return fiber.NewError(400, err.Error())
	}
	e, err := a.epoch(ctx)
	if err != nil {
		return fiber.NewError(503, "ฐานข้อมูลยังไม่พร้อม")
	}
	var known int
	if err := a.db.Load().QueryRow(ctx, "select count(*) from device where id=$1", r.DeviceID).Scan(&known); err != nil {
		return err
	}
	if known == 0 {
		return fiber.NewError(409, "เซิร์ฟเวอร์ยังไม่รู้จักเครื่องนี้ กำลังลงทะเบียนใหม่")
	}
	acked, rej := []string{}, []rejected{}
	for _, b := range r.Bills {
		if err := a.saveBill(ctx, r.DeviceID, b); err != nil {
			if ctx.Err() != nil || a.db.Load().Ping(ctx) != nil {
				return fiber.NewError(503, "ฐานข้อมูลหยุดกลางทาง")
			}
			slog.Error("bill not saved", "bill", b.BillNo, "err", err)
			rej = append(rej, rejected{b.ID, err.Error()})
			continue
		}
		acked = append(acked, b.ID)
	}
	return c.JSON(fiber.Map{"epoch": e, "acked": acked, "rejected": rej})
}

// saveBill never refuses a bill because of stock: the medicine has already left the shop.
func (a *App) saveBill(ctx context.Context, device string, b bill) error {
	return SaveBill(ctx, a.db.Load(), device, b)
}

func needsRx(ctx context.Context, db *store.DB, b bill) (bool, error) {
	for _, l := range b.Lines {
		var v bool
		if err := db.QueryRow(ctx, "select needs_rx from product where id=$1", l.ProductID).Scan(&v); err != nil {
			return false, err
		}
		if v {
			return true, nil
		}
	}
	return false, nil
}

func SaveBill(ctx context.Context, db *store.DB, device string, b bill) error {
	if _, err := uuid.Parse(b.ID); err != nil {
		return err
	}
	rx, err := needsRx(ctx, db, b)
	if err != nil {
		return err
	}
	var approved, by any
	if rx {
		s, err := checkApproval(ctx, db, b)
		if err != nil {
			return err
		}
		approved = s
		if s == "ok" || s == "old-pin" {
			by = b.Approval.StaffID
		}
	}
	return db.Tx(ctx, func(tx *store.Tx) error {
		var sum int64
		need := map[int]int{}
		for _, l := range b.Lines {
			sum += l.Price * int64(l.Qty)
			need[l.LotID] += l.Qty
		}
		var review *string
		if sum != b.Total || len(b.Lines) == 0 {
			m := fmt.Sprintf("ยอดรวม %d ไม่ตรงกับรายการ %d", b.Total, sum)
			review = &m
		}
		if approved != nil && approved != "ok" && review == nil {
			m := "การอนุมัติของเภสัชกร: " + approved.(string)
			review = &m
		}
		now := store.Time(time.Now())
		n, err := tx.Exec(ctx, `insert into sale(id,device_id,bill_no,total_satang,pay_method,sold_at,received_at,needs_review,approved_by,approval) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (id) do nothing`,
			b.ID, device, b.BillNo, b.Total, b.Pay, store.Time(b.SoldAt), now, review, by, approved)
		if err != nil {
			return err
		}
		if n == 0 {
			return nil // already have it
		}
		for i, l := range b.Lines {
			if _, err := tx.Exec(ctx, "insert into sale_line(sale_id,line_no,product_id,lot_id,qty,price_satang) values($1,$2,$3,$4,$5,$6)", b.ID, i+1, l.ProductID, l.LotID, l.Qty, l.Price); err != nil {
				return err
			}
		}
		ids := make([]int, 0, len(need))
		for id := range need {
			ids = append(ids, id)
		}
		sort.Ints(ids) // always lock in the same order, so two sales cannot deadlock
		for _, id := range ids {
			have, err := tx.LockQty(ctx, id)
			if err != nil {
				return err
			}
			take := min(need[id], have)
			if take > 0 {
				if _, err := tx.Exec(ctx, "update stock_balance set qty=qty-$2 where lot_id=$1", id, take); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, "insert into stock_movement(lot_id,qty_delta,type,sale_id,at) values($1,$2,'sale',$3,$4)", id, -take, b.ID, now); err != nil {
					return err
				}
			}
			if short := need[id] - take; short > 0 {
				if _, err := tx.Exec(ctx, "insert into backorder(sale_id,lot_id,qty) values($1,$2,$3)", b.ID, id, short); err != nil {
					return err
				}
			}
		}
		return nil
	})
}
