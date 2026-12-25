package main

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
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
	errForm   = errors.New("อ่านที่อยู่นี้ไม่ได้")
	errAt     = errors.New("มี @ หรือ ? ในที่ที่ไม่ควรมี บัญชีหรือรหัสอาจมีอักขระที่ต้องเขียนแทน")
	errPort   = errors.New("พอร์ตไม่ใช่เลข 1-65535" + machine)
	errName   = errors.New("มีชื่อตัวเลือกที่โปรแกรมไม่รู้จัก ชื่อเป็นตัวพิมพ์เล็กทั้งหมด เช่น password หรือบัญชีหรือรหัสมีอักขระที่ต้องเขียนแทน")
	errOption = errors.New("ตัวเลือก เช่น sslmode หรือไฟล์ที่ตัวเลือกชี้ไป ใช้ไม่ได้" + machine)

	errNoHost     = errors.New("หาเครื่องชื่อนี้ไม่พบ")
	errNoAnswer   = errors.New("เครื่องนั้นไม่รับการเชื่อมต่อ ดูว่า PostgreSQL เปิดอยู่ และเครื่องกับพอร์ตถูก")
	errLate       = errors.New("ไม่มีคำตอบในเวลาที่กำหนด")
	errLogin      = errors.New("PostgreSQL ไม่ให้บัญชีนี้เข้า บัญชีหรือรหัสอาจผิด หรือฐานไม่รับบัญชีนี้จากเครื่องนี้")
	errRight      = errors.New("บัญชีนี้ไม่มีสิทธิ์เข้าฐานนี้ หรือไม่มีสิทธิ์ใช้ตัวเลือกในที่อยู่")
	errNoDatabase = errors.New("ไม่มีฐานชื่อนี้")
	errBusy       = errors.New("PostgreSQL ยังไม่พร้อม กำลังเปิด กำลังปิด หรือมีผู้ใช้เต็ม ให้ลองใหม่")
	errSetting    = errors.New("PostgreSQL ไม่รับตัวเลือกในที่อยู่นี้" + machine)
	errTalk       = errors.New("เริ่มคุยกับ PostgreSQL ไม่ได้ ดูว่าพอร์ตเป็นของ PostgreSQL และ sslmode ถูก")
)

// knownAddress lets the log say it too.
func knownAddress() {
	log.Known(errForm, "database address: it cannot be read")
	log.Known(errAt, "database address: an @ or ? too many")
	log.Known(errPort, "database address: the port is wrong")
	log.Known(errName, "database address: an option is not known")
	log.Known(errOption, "database address: an option is wrong")
	log.Known(errNoHost, "database: no such host")
	log.Known(errNoAnswer, "database: the host refuses the connection")
	log.Known(errLate, "database: no answer in time")
	log.Known(errLogin, "database: the account may not enter")
	log.Known(errRight, "database: the account has no right to enter or to an option in the address")
	log.Known(errNoDatabase, "database: no such database")
	log.Known(errBusy, "database: not ready")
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

// sent are the options that go to PostgreSQL. All others that an address may have are the driver's own, such as
// sslmode and pool_max_conns: it keeps those to itself. Any other name is refused before anything is sent, as
// it can be a misspelt password, or a part of one, and the driver would send it as it is.
var sent = []string{
	"application_name", // tells this program from others in the list of connections. PGAPPNAME sets it too
	"options",          // any other setting of the server, as -c name=value. PGOPTIONS sets it too
	"timezone",         // PGTZ of the machine sets it
}

var (
	placeSetting  = regexp.MustCompile(`(host|port|dbname|database|user)\s*=`)
	plainHost     = regexp.MustCompile(`^(/[A-Za-z0-9_./-]*|[A-Za-z0-9_.:-]+)$`)
	plainDatabase = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
)

// inspect finds what is wrong with an address before anything is sent. The driver reads some addresses in
// another way than their author meant: after a password with an @ comes the rest of it as the host.
func inspect(address string) (at place, why, cause error) {
	begin, rest, isURL := strings.Cut(address, "://")
	if isURL && begin != "postgres" && begin != "postgresql" {
		if !strings.Contains(begin, "=") {
			return at, errForm, nil
		}
		isURL = false // it stands in the value of an option
	}
	account, tail, options := "", rest, ""
	if isURL {
		if i := strings.IndexAny(rest, "@/"); i >= 0 && rest[i] == '@' {
			account, tail = rest[:i], rest[i+1:]
		}
		tail, options, _ = strings.Cut(tail, "?")
		if strings.Contains(account, "?") || strings.Contains(tail, "@") || strayAt(options) {
			return at, errAt, nil
		}
	}
	conf, err := pgxpool.ParseConfig(address)
	if err != nil {
		switch text := err.Error(); { // only to choose, never to show
		case strings.Contains(text, "failed to parse as"):
			return at, errForm, err
		case strings.HasSuffix(text, ": invalid port"):
			return at, errPort, err
		}
		return at, errOption, err
	}
	if !isURL && swallowed(address) {
		return at, errForm, nil
	}
	for name := range conf.ConnConfig.RuntimeParams {
		if !slices.Contains(sent, name) {
			return at, errName, nil
		}
	}
	hosts, name := true, true // that these are what they seem
	if isURL {
		twice := strings.Contains(options, "host") && tail != "" && !strings.HasPrefix(tail, "/")
		nobody := account == "" && !strings.Contains(options, "user") // then the host can be the account
		secret := strings.Contains(strings.ToLower(options), "pass")  // it can hold an & and what looks like another option
		if strings.Contains(options, "@") || twice || nobody || secret {
			hosts, name = false, false
		}
	} else if i := strings.Index(strings.ToLower(address), "pass"); i >= 0 {
		// A password with a space ends there, and the rest can look like a host. So only what comes first counts.
		first, err := pgxpool.ParseConfig(address[:i])
		hosts = err == nil && list(first) == list(conf)
		name = err == nil && first.ConnConfig.Database == conf.ConnConfig.Database
	}
	said := map[string]bool{}
	for _, m := range placeSetting.FindAllStringSubmatch(address, -1) {
		if said[m[1]] { // the last one counts, and it can be a part of the account
			hosts, name = false, false
		}
		said[m[1]] = true
	}
	if hosts {
		at.hosts = list(conf)
	}
	if name && plainDatabase.MatchString(conf.ConnConfig.Database) {
		at.database = conf.ConnConfig.Database
	}
	return at, nil, nil
}

var written = regexp.MustCompile(`(?:^|\s)(host|port)\s*=`)

// swallowed reports whether host or port stands in an address without URL and the driver did not find it: a
// value before it is empty or ends in \, so it became a part of that. The driver would ask this machine.
func swallowed(address string) bool {
	for _, m := range written.FindAllStringSubmatch(address, -1) {
		one, err := pgx.ParseConfig(m[1] + "=1 " + address)
		two, failed := pgx.ParseConfig(m[1] + "=2 " + address)
		if err == nil && failed == nil && (one.Host != two.Host || one.Port != two.Port) { // what stands later counts, if it is found
			return true
		}
	}
	return false
}

// strayAt reports whether an @ stands somewhere else than in the value of user or password. Then the options
// are a part of the password, and what comes before them is not the host.
func strayAt(options string) bool {
	for option := range strings.SplitSeq(options, "&") {
		name, _, _ := strings.Cut(option, "=")
		if strings.Contains(option, "@") && name != "user" && name != "password" {
			return true
		}
	}
	return false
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
