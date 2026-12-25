package main

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/dbaddress"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// Why the database did not let us in.
var (
	errNoHost     = errors.New("หาเครื่องชื่อนี้ไม่พบ")
	errNoAnswer   = errors.New("เครื่องนั้นไม่รับการเชื่อมต่อ ดูว่า PostgreSQL เปิดอยู่ และเครื่องกับพอร์ตถูก")
	errLate       = errors.New("ไม่มีคำตอบในเวลาที่กำหนด")
	errLogin      = errors.New("PostgreSQL ไม่ให้บัญชีนี้เข้า บัญชีหรือรหัสอาจผิด หรือฐานไม่รับบัญชีนี้จากเครื่องนี้")
	errRight      = errors.New("บัญชีนี้ไม่มีสิทธิ์เข้าฐานนี้ หรือไม่มีสิทธิ์ใช้ตัวเลือกในที่อยู่")
	errNoDatabase = errors.New("ไม่มีฐานชื่อนี้")
	errBusy       = errors.New("PostgreSQL ยังไม่พร้อม กำลังเปิด กำลังปิด หรือมีผู้ใช้เต็ม ให้ลองใหม่")
	errKind       = errors.New("ไม่มีเครื่องใดตรงกับ target_session_attrs เช่น ต้องการเครื่องที่เขียนได้ แต่เครื่องนั้นอ่านได้อย่างเดียว" + dbaddress.Machine)
	errSetting    = errors.New("PostgreSQL ไม่รับตัวเลือกในที่อยู่นี้" + dbaddress.Machine)
	errOther      = errors.New("PostgreSQL ตอบแล้วแต่ไม่ให้เข้า ดูรหัสนี้และเหตุใน log ของ PostgreSQL")
	errTalk       = errors.New("เริ่มคุยกับ PostgreSQL ไม่ได้ ดูว่าพอร์ตเป็นของ PostgreSQL และ sslmode ถูก")
)

// knownAddress lets the log say it too.
func knownAddress() {
	dbaddress.KnownToLog()
	log.Known(errNoHost, "database: no such host")
	log.Known(errNoAnswer, "database: the host refuses the connection")
	log.Known(errLate, "database: no answer in time")
	log.Known(errLogin, "database: the account may not enter")
	log.Known(errRight, "database: the account has no right to enter or to an option in the address")
	log.Known(errNoDatabase, "database: no such database")
	log.Known(errBusy, "database: not ready")
	log.Known(errKind, "database: no host of the kind that the address asks for")
	log.Known(errSetting, "database: an option in the address is refused")
	log.Known(errOther, "database: PostgreSQL refuses for another reason, look in its own log")
	log.Known(errTalk, "database: the connection cannot begin")
}

// refused says why in our own words, as the driver names the account.
type refused struct {
	setting string
	at      dbaddress.Place
	why     error
	cause   error // for the log, which shows no text of it
}

func (r *refused) Unwrap() []error {
	if pg := answer(r.cause); pg != nil {
		return []error{r.why, pg, r.cause} // the log shows the code of the first one
	}
	return []error{r.why, r.cause}
}

func (r *refused) Error() string {
	text := "เข้าฐานข้อมูลที่ตั้งใน " + r.setting + " ไม่ได้ (failed to connect): " + r.why.Error()
	if pg := answer(r.cause); pg != nil {
		text += " (รหัส " + cmp.Or(log.Code(pg), "ที่ไม่รู้จัก") + ")"
	}
	if r.at.Hosts != "" {
		text += " · เครื่อง " + r.at.Hosts
	}
	if r.at.Database != "" {
		text += " · ฐาน " + r.at.Database
		if errors.Is(r.why, errNoDatabase) {
			text += fmt.Sprintf(" (database %q does not exist)", r.at.Database)
		}
	}
	return text + dbaddress.Format
}

// reach is how long each step may take when the address does not say: to find a name, to be let in at one address of
// it, and to get a first answer there.
var reach = 10 * time.Second

// The driver tries every address of a name, with TLS and then all of them again without, and gives each its own time.
// So these only end what is not a normal setup. They are in docs/design/07-self-hosting.md section 8.
const (
	longest = time.Hour // for one step
	steps   = 20        // for one host: twice to find the name, and twice for each of nine addresses
)

// starting is how long all questions to the database may take before the server listens. A database can let us in and
// go silent after that.
var starting = time.Minute

var lookup pgconn.LookupFunc = net.DefaultResolver.LookupHost

// within opens the database in the setting for work, and closes it.
func within(ctx context.Context, setting string, work func(*pgxpool.Pool) error) error {
	address := os.Getenv(setting)
	if address == "" {
		return missing(setting)
	}
	at, err := dbaddress.Check(setting, address)
	if err != nil {
		return err
	}
	wait := min(cmp.Or(at.Wait, reach), longest)
	soon, cancel := context.WithTimeout(ctx, steps*wait*time.Duration(at.Count))
	defer cancel()
	pool, err := db.Open(soon, address, wait, lookup)
	if err == nil {
		defer shut(ctx, pool)
		err = work(pool)
	}
	if errors.Is(err, errLate) { // it let us in, and then a question got no answer
		return &refused{setting, at, errLate, err}
	}
	// also later: a connection that was lost is opened again
	if connect, failed := errors.AsType[*pgconn.ConnectError](err); failed {
		return &refused{setting, at, reason(connect, at.Count > 1), err}
	}
	if pool == nil && errors.Is(err, context.DeadlineExceeded) { // the pool gave up, without a reason of the driver
		return &refused{setting, at, errLate, err}
	}
	return err
}

// answer is what PostgreSQL said when it did not let us in, or nil. When several did, it is one that does not get
// better by itself.
func answer(err error) (first *pgconn.PgError) {
	connect, ok := errors.AsType[*pgconn.ConnectError](err)
	if !ok {
		return nil
	}
	for _, one := range outcomes(connect) {
		pg, ok := errors.AsType[*pgconn.PgError](one)
		if ok && !errors.Is(said(pg), errBusy) {
			return pg
		}
		first = cmp.Or(first, pg)
	}
	return first
}

func said(pg *pgconn.PgError) error {
	switch pg.Code {
	case "3D000":
		return errNoDatabase
	case "28000", "28P01":
		return errLogin
	case "42501":
		return errRight
	case "53300", "57P03", "57P01":
		return errBusy
	case "42704", "22023", "55P02":
		return errSetting
	}
	return errOther
}

// reason is why no connection was made. The driver tried every address of every host.
func reason(err error, manyHosts bool) error {
	if pg := answer(err); pg != nil {
		return said(pg)
	}
	for _, kind := range []error{pgconn.ErrReadOnlyConnection, pgconn.ErrReadWriteConnection, pgconn.ErrPrimaryConnection, pgconn.ErrStandbyConnection} {
		if errors.Is(err, kind) {
			return errKind
		}
	}
	// Who was reached says more than who was not. The name localhost can be two addresses, and PostgreSQL often
	// listens on one of them: that the other is closed says nothing. With many hosts it does.
	order := []error{errTalk, errNoHost, errLate, errNoAnswer}
	if manyHosts {
		order = []error{errTalk, errNoHost, errNoAnswer, errLate}
	}
	var found []error
	for _, one := range outcomes(err) {
		found = append(found, missed(one))
	}
	return order[slices.IndexFunc(order, func(why error) bool { return slices.Contains(found, why) })]
}

// outcomes is why each address failed in the end. The driver asks first with TLS and then without, unless the address
// wants only one of them: that there is no TLS is then no reason, but what came after it. What PostgreSQL itself said
// stays, unless it only said that nobody may enter in that way, which is 28000.
func outcomes(err error) (last []error) {
	all := each(err)
	if len(all) == 0 {
		return []error{err}
	}
	at := map[string]int{}
	for _, one := range all {
		i, before := at[place(one)]
		if !before {
			at[place(one)] = len(last)
			last = append(last, one)
			continue
		}
		pg, answered := errors.AsType[*pgconn.PgError](one)
		if old, ok := errors.AsType[*pgconn.PgError](last[i]); !ok || answered && (old.Code == "28000" || pg.Code != "28000") {
			last[i] = one
		}
	}
	return last
}

// each is why each try failed, which the driver joins into one error.
func each(err any) []error {
	switch e := err.(type) {
	case interface{ Unwrap() []error }:
		return slices.Clone(e.Unwrap())
	case interface{ Unwrap() error }:
		return each(e.Unwrap())
	}
	return nil
}

// place is the address that the driver tried. It says it only in its text, which is not for showing.
func place(err error) string {
	at, _, _ := strings.Cut(err.Error(), "): ")
	return at
}

// missed is why one address failed.
func missed(err error) error {
	if _, ok := errors.AsType[*net.DNSError](err); ok {
		return errNoHost
	}
	if late, ok := errors.AsType[net.Error](err); ok && late.Timeout() || errors.Is(err, context.DeadlineExceeded) {
		return errLate
	}
	if dial, ok := errors.AsType[*net.OpError](err); ok && dial.Op == "dial" {
		return errNoAnswer
	}
	return errTalk
}
