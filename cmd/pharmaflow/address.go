package main

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// machine: what an address does not say comes from the variables of the machine that every program for
// PostgreSQL reads, so the address itself can be right.
const machine = " ค่านี้อาจมาจากตัวแปรของเครื่องที่ขึ้นต้นด้วย PG เช่น PGSSLMODE"

// What can be wrong with the address of the database.
var (
	errScheme = errors.New("ที่อยู่ต้องขึ้นต้นด้วย postgres:// หรือ postgresql://")
	errBlank  = errors.New("มีช่องว่าง การขึ้นบรรทัดใหม่ หรืออักขระที่มองไม่เห็น")
	errForm   = errors.New("อ่านที่อยู่นี้ไม่ได้")
	errAt     = errors.New("มี @ หรือ ? ในที่ที่ไม่ควรมี บัญชีหรือรหัสอาจมีอักขระที่ต้องเขียนแทน")
	errTwice  = errors.New("บอกค่าเดียวกันไว้สองที่ เช่น เครื่องหรือรหัสอยู่ทั้งก่อนและหลัง ? หรือบัญชีหรือรหัสมีอักขระที่ต้องเขียนแทน")
	errLast   = errors.New("รหัสที่อยู่หลัง ? ต้องเป็นค่าสุดท้าย ถ้ารหัสมี & ให้เขียนเป็น %26 หรือย้ายรหัสไปไว้หน้า @")
	errEmpty  = errors.New("มีตัวเลือกที่ไม่ได้ใส่ค่า")
	errPort   = errors.New("พอร์ตไม่ใช่เลข 1-65535" + machine)
	errCount  = errors.New("จำนวนพอร์ตไม่เท่าจำนวนเครื่อง" + machine)
	errName   = errors.New("มีชื่อตัวเลือกที่โปรแกรมไม่รู้จัก ชื่อเป็นตัวพิมพ์เล็กทั้งหมด เช่น password หรือบัญชีหรือรหัสมีอักขระที่ต้องเขียนแทน" + machine)
	errOption = errors.New("ตัวเลือก เช่น sslmode หรือไฟล์ที่ตัวเลือกชี้ไป ใช้ไม่ได้" + machine)

	errNoHost     = errors.New("หาเครื่องชื่อนี้ไม่พบ")
	errNoAnswer   = errors.New("เครื่องนั้นไม่รับการเชื่อมต่อ ดูว่า PostgreSQL เปิดอยู่ และเครื่องกับพอร์ตถูก")
	errLate       = errors.New("ไม่มีคำตอบในเวลาที่กำหนด")
	errLogin      = errors.New("PostgreSQL ไม่ให้บัญชีนี้เข้า บัญชีหรือรหัสอาจผิด หรือฐานไม่รับบัญชีนี้จากเครื่องนี้")
	errRight      = errors.New("บัญชีนี้ไม่มีสิทธิ์เข้าฐานนี้ หรือไม่มีสิทธิ์ใช้ตัวเลือกในที่อยู่")
	errNoDatabase = errors.New("ไม่มีฐานชื่อนี้")
	errBusy       = errors.New("PostgreSQL ยังไม่พร้อม กำลังเปิด กำลังปิด หรือมีผู้ใช้เต็ม ให้ลองใหม่")
	errKind       = errors.New("ไม่มีเครื่องใดตรงกับ target_session_attrs เช่น ต้องการเครื่องที่เขียนได้ แต่เครื่องนั้นอ่านได้อย่างเดียว" + machine)
	errSetting    = errors.New("PostgreSQL ไม่รับตัวเลือกในที่อยู่นี้" + machine)
	errTalk       = errors.New("เริ่มคุยกับ PostgreSQL ไม่ได้ ดูว่าพอร์ตเป็นของ PostgreSQL และ sslmode ถูก")
)

// knownAddress lets the log say it too.
func knownAddress() {
	log.Known(errScheme, "database address: it does not begin with postgres://")
	log.Known(errBlank, "database address: a space or a character that nobody sees")
	log.Known(errForm, "database address: it cannot be read")
	log.Known(errAt, "database address: an @ or ? too many")
	log.Known(errTwice, "database address: something is there twice")
	log.Known(errLast, "database address: something follows the password")
	log.Known(errEmpty, "database address: an option has no value")
	log.Known(errPort, "database address: the port is wrong")
	log.Known(errCount, "database address: the ports do not match the hosts")
	log.Known(errName, "database address: an option is not known")
	log.Known(errOption, "database address: an option is wrong")
	log.Known(errNoHost, "database: no such host")
	log.Known(errNoAnswer, "database: the host refuses the connection")
	log.Known(errLate, "database: no answer in time")
	log.Known(errLogin, "database: the account may not enter")
	log.Known(errRight, "database: the account has no right to enter or to an option in the address")
	log.Known(errNoDatabase, "database: no such database")
	log.Known(errBusy, "database: not ready")
	log.Known(errKind, "database: no host of the kind that the address asks for")
	log.Known(errSetting, "database: an option in the address is refused")
	log.Known(errTalk, "database: the connection cannot begin")
}

const format = ` · รูปแบบที่ถูกคือ postgres://บัญชี:รหัส@เครื่อง:พอร์ต/ฐาน · ในบัญชีและรหัสให้เขียน % เป็น %25, @ เป็น %40, / เป็น %2F, : เป็น %3A, # เป็น %23, ? เป็น %3F และช่องว่างเป็น %20`

// refused says what is wrong in our own words. What the driver says holds parts of the address, and in an
// address that it read in another way than somebody meant, any part can be the password.
type refused struct {
	setting string
	at      place
	why     error
	cause   error // for the log, which shows no text of it
	tried   bool  // the address could be read, so somebody was asked
}

func (r *refused) Unwrap() []error {
	if r.cause == nil {
		return []error{r.why}
	}
	return []error{r.why, r.cause}
}

func (r *refused) Error() string {
	if !r.tried {
		return "ที่อยู่ฐานข้อมูลใน " + r.setting + " ใช้ไม่ได้: " + r.why.Error() + format
	}
	text := "เข้าฐานข้อมูลที่ตั้งใน " + r.setting + " ไม่ได้ (failed to connect): " + r.why.Error()
	if connect, ok := errors.AsType[*pgconn.ConnectError](r.cause); ok {
		if pg, ok := errors.AsType[*pgconn.PgError](connect); ok {
			text += " (รหัส " + cmp.Or(log.Code(pg), "ที่ไม่รู้จัก") + ")"
		}
	}
	if r.at.hosts != "" {
		text += " · เครื่อง " + r.at.hosts
	}
	if r.at.database != "" {
		text += " · ฐาน " + r.at.database
		if errors.Is(r.why, errNoDatabase) {
			text += fmt.Sprintf(" (database %q does not exist)", r.at.database)
		}
	}
	return text + format
}

// place is what may be shown of an address. A part that could be something else than it seems is "".
type place struct{ hosts, database string }

// reach is how long the database may take to let us in.
var reach = 10 * time.Second

// within opens the database in the setting for work, and closes it.
func within(ctx context.Context, setting string, work func(*pgxpool.Pool) error) error {
	address := os.Getenv(setting)
	if address == "" {
		return missing(setting)
	}
	at, why, cause := inspect(address)
	if why != nil {
		return &refused{setting: setting, why: why, cause: cause}
	}
	soon, cancel := context.WithTimeout(ctx, reach)
	defer cancel()
	pool, err := db.Open(soon, address)
	if err == nil {
		defer pool.Close()
		err = work(pool)
	}
	// also later: a connection that was lost is opened again
	if connect, failed := errors.AsType[*pgconn.ConnectError](err); failed {
		return &refused{setting: setting, at: at, why: reason(connect), cause: err, tried: true}
	}
	if pool == nil && errors.Is(err, context.DeadlineExceeded) { // the pool gave up, without a reason of the driver
		return &refused{setting: setting, at: at, why: errLate, cause: err, tried: true}
	}
	return err
}

// reason is why no connection was made.
func reason(err error) error {
	if pg, ok := errors.AsType[*pgconn.PgError](err); ok {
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
		return errTalk
	}
	for _, kind := range []error{pgconn.ErrReadOnlyConnection, pgconn.ErrReadWriteConnection, pgconn.ErrPrimaryConnection, pgconn.ErrStandbyConnection} {
		if errors.Is(err, kind) {
			return errKind
		}
	}
	if _, ok := errors.AsType[*net.DNSError](err); ok {
		return errNoHost
	}
	if closed(err) { // also when another host was silent
		return errNoAnswer
	}
	if late, ok := errors.AsType[net.Error](err); ok && late.Timeout() || errors.Is(err, context.DeadlineExceeded) {
		return errLate
	}
	return errTalk
}

// closed reports whether one of the hosts refused the connection. There is an error for each host, and
// errors.As stops at the first.
func closed(err any) bool {
	switch e := err.(type) {
	case *net.OpError:
		return e.Op == "dial" && !e.Timeout()
	case interface{ Unwrap() error }:
		return closed(e.Unwrap())
	case interface{ Unwrap() []error }:
		return slices.ContainsFunc(e.Unwrap(), func(one error) bool { return closed(one) })
	}
	return false
}

// sent are the options that go to PostgreSQL. All others that an address may have are the driver's own, such as
// sslmode and pool_max_conns: it keeps those to itself. Any other name is refused before anything is sent, as
// it can be a misspelt password, or a part of one, and the driver would send it as it is.
var sent = []string{
	"application_name", // tells this program from others in the list of connections. PGAPPNAME sets it too
	"options",          // any other setting of the server, as -c name=value. PGOPTIONS sets it too
	"timezone",         // PGTZ of the machine sets it
}

// alias are the two options with another name.
var alias = map[string]string{"dbname": "database", "ssl": "sslmode"}

var (
	plainHost     = regexp.MustCompile(`^(/[A-Za-z0-9_./-]*|[A-Za-z0-9_.:-]+)$`)
	plainDatabase = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	inBrackets    = regexp.MustCompile(`\[[^\]]*\]`) // a host with its number of IPv6
)

// inspect finds what is wrong with an address before anything is sent. The driver reads some addresses in
// another way than their author meant: after a password with an @ comes the rest of it as the host. So an
// address that can be read in two ways is refused, and one of the form key=value too: a value that is
// missing there takes the next key as its value.
func inspect(address string) (at place, why, cause error) {
	scheme, rest, isURL := strings.Cut(address, "://")
	if !isURL || scheme != "postgres" && scheme != "postgresql" {
		return at, errScheme, nil
	}
	if strings.ContainsFunc(rest, func(r rune) bool { return r == ' ' || !unicode.IsPrint(r) }) {
		return at, errBlank, nil
	}
	account, tail := "", rest
	if i := strings.IndexAny(rest, "@/"); i >= 0 && rest[i] == '@' {
		account, tail = rest[:i], rest[i+1:]
	}
	if strings.Contains(account, "?") || strings.Contains(tail, "@") {
		return at, errAt, nil
	}
	tail, options, _ := strings.Cut(tail, "?")
	given := inFront(account, tail)
	secret := false // the option before was a password. What looks like the next option can be the rest of it, after an &
	for option := range strings.SplitSeq(options, "&") {
		if secret {
			return at, errLast, nil
		}
		name, value, whole := strings.Cut(option, "=")
		name, err := url.PathUnescape(name)
		if !whole || err != nil {
			continue // the driver refuses it
		}
		name = cmp.Or(alias[name], name)
		if value == "" {
			return at, errEmpty, nil
		}
		if given[name] {
			return at, errTwice, nil
		}
		given[name] = true
		secret = name == "password" || name == "sslpassword"
	}
	conf, err := pgxpool.ParseConfig(address)
	if err != nil {
		switch text := err.Error(); { // only to choose, never to show
		case strings.Contains(text, "failed to parse as"):
			return at, errForm, err
		case strings.HasSuffix(text, ": invalid port"):
			return at, errPort, err
		case strings.Contains(text, "could not match"):
			return at, errCount, err
		}
		return at, errOption, err
	}
	for name := range conf.ConnConfig.RuntimeParams {
		if !slices.Contains(sent, name) {
			return at, errName, nil
		}
	}
	if account == "" && !given["user"] { // without an account, what looks like the host can be it
		return at, nil, nil
	}
	at.hosts = list(conf)
	if plainDatabase.MatchString(conf.ConnConfig.Database) {
		at.database = conf.ConnConfig.Database
	}
	return at, nil, nil
}

// inFront is what an address says before the ?, by the names that the options have.
func inFront(account, tail string) map[string]bool {
	user, password, _ := strings.Cut(account, ":")
	servers, database, _ := strings.Cut(tail, "/")
	given := map[string]bool{"user": user != "", "password": password != "", "database": database != ""}
	for server := range strings.SplitSeq(inBrackets.ReplaceAllString(servers, "x"), ",") {
		host, port, _ := strings.Cut(server, ":")
		given["host"] = given["host"] || host != ""
		given["port"] = given["port"] || port != ""
	}
	return given
}

// list is every host with its port, or "" when one of them does not look like a host.
func list(conf *pgxpool.Config) string {
	all := []*pgconn.FallbackConfig{{Host: conf.ConnConfig.Host, Port: conf.ConnConfig.Port}}
	var found []string
	for _, one := range append(all, conf.ConnConfig.Fallbacks...) { // TLS on and off are two
		if !plainHost.MatchString(one.Host) {
			return ""
		}
		if host := net.JoinHostPort(one.Host, fmt.Sprint(one.Port)); !slices.Contains(found, host) {
			found = append(found, host)
		}
	}
	return strings.Join(found, ", ")
}
