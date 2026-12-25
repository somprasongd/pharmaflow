// Package dbaddress checks the address of a PostgreSQL before anybody is asked. serve, migrate and make dev take
// the same form, so they all check it here.
package dbaddress

import (
	"errors"
	"fmt"
	"math"
	"net"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgservicefile"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// Machine: what an address does not say comes from the variables of the machine that every program for
// PostgreSQL reads, so the address itself can be right.
const Machine = " ค่านี้อาจมาจากตัวแปรของเครื่องที่ขึ้นต้นด้วย PG เช่น PGSSLMODE"

// Format is how to write one.
const Format = ` · รูปแบบที่ถูกคือ postgres://บัญชี:รหัส@เครื่อง:พอร์ต/ฐาน ถ้าเป็นซ็อกเก็ตให้เขียนโฟลเดอร์แทนเครื่อง เช่น @%2Frun%2Fpostgresql/ฐาน · ในรหัสและในค่าของตัวเลือกให้เขียน % เป็น %25, @ เป็น %40, / เป็น %2F, : เป็น %3A, # เป็น %23, ? เป็น %3F, = เป็น %3D, & เป็น %26 และช่องว่างเป็น %20`

const plainLetters = "ใช้ได้เฉพาะ A-Z, a-z, 0-9, _ . และ - "

// What can be wrong with an address.
var (
	ErrScheme    = errors.New("ที่อยู่ต้องขึ้นต้นด้วย postgres:// หรือ postgresql://")
	ErrBlank     = errors.New("มีช่องว่าง การขึ้นบรรทัดใหม่ หรืออักขระที่มองไม่เห็น")
	ErrForm      = errors.New("อ่านที่อยู่นี้ไม่ได้ อาจมี % ในรหัส หรือ = ในค่าของตัวเลือก ที่ต้องเขียนแทน")
	ErrAt        = errors.New("มี @ หรือ ? ในที่ที่ไม่ควรมี บัญชี รหัส หรือค่าของตัวเลือกอาจมีอักขระที่ต้องเขียนแทน")
	ErrPlace     = errors.New("บัญชี รหัส เครื่อง พอร์ต และชื่อฐาน ต้องเขียนไว้หน้า ? ไม่รับเป็นตัวเลือก")
	ErrFile      = errors.New("ที่อยู่ไม่รับ service, servicefile, passfile และ sslpassword ให้ตั้งตัวแปรของเครื่องแทน คือ PGSERVICE, PGSERVICEFILE, PGPASSFILE และ PGSSLPASSWORD")
	ErrTwice     = errors.New("มีตัวเลือกเดียวกันสองครั้ง")
	ErrEmpty     = errors.New("มีตัวเลือกที่ไม่ได้ใส่ค่า")
	ErrNoAccount = errors.New("ไม่มีบัญชี ต้องเขียนไว้หน้าเครื่อง และคั่นกับเครื่องด้วย @ ที่ไม่เขียนแทน")
	ErrAccount   = errors.New("ชื่อบัญชี" + plainLetters + "คั่นบัญชีกับรหัสด้วย : ที่ไม่เขียนแทน")
	ErrDatabase  = errors.New("ชื่อฐาน" + plainLetters + "คั่นฐานกับตัวเลือกด้วย ?" + Machine)
	ErrSocket    = errors.New("ซ็อกเก็ตต้องเขียนไว้ที่เครื่อง และเขียน / ในนั้นเป็น %2F")
	ErrHost      = errors.New("ชื่อเครื่อง" + plainLetters + "หลายเครื่องคั่นด้วย ," + Machine)
	ErrBrackets  = errors.New("เลข IPv6 ต้องอยู่ใน [ ] เช่น postgres://บัญชี:รหัส@[::1]:5432/ฐาน")
	ErrPort      = errors.New("พอร์ตไม่ใช่เลข 1-65535" + Machine)
	ErrCount     = errors.New("จำนวนพอร์ตไม่เท่าจำนวนเครื่อง" + Machine)
	ErrName      = errors.New("มีชื่อตัวเลือกที่โปรแกรมไม่รู้จัก ชื่อเป็นตัวพิมพ์เล็กทั้งหมด เช่น sslmode หรือบัญชีหรือรหัสมีอักขระที่ต้องเขียนแทน" + Machine)
	ErrOption    = errors.New("ตัวเลือก เช่น sslmode หรือไฟล์ที่ตัวเลือกชี้ไป ใช้ไม่ได้" + Machine)
)

// KnownToLog lets the log say it too.
func KnownToLog() {
	log.Known(ErrScheme, "database address: it does not begin with postgres://")
	log.Known(ErrBlank, "database address: a space or a character that nobody sees")
	log.Known(ErrForm, "database address: it cannot be read")
	log.Known(ErrAt, "database address: an @ or ? too many")
	log.Known(ErrPlace, "database address: the account, the host or the database is an option")
	log.Known(ErrFile, "database address: a file or the password of a key is an option")
	log.Known(ErrTwice, "database address: an option is there twice")
	log.Known(ErrEmpty, "database address: an option has no value")
	log.Known(ErrNoAccount, "database address: no account")
	log.Known(ErrAccount, "database address: the account has a character that it may not have")
	log.Known(ErrDatabase, "database address: the database has a character that it may not have")
	log.Known(ErrSocket, "database address: a socket stands where the database is")
	log.Known(ErrHost, "database address: the host has a character that it may not have")
	log.Known(ErrBrackets, "database address: IPv6 without its brackets")
	log.Known(ErrPort, "database address: the port is wrong")
	log.Known(ErrCount, "database address: the ports do not match the hosts")
	log.Known(ErrName, "database address: an option is not known")
	log.Known(ErrOption, "database address: an option is wrong")
}

// refused says what is wrong in our own words. What the driver says holds parts of the address, and in an
// address that it read in another way than somebody meant, any part can be the password.
type refused struct {
	setting string
	why     error
	cause   error // for the log, which shows no text of it
}

func (r *refused) Error() string {
	return "ที่อยู่ฐานข้อมูลใน " + r.setting + " ใช้ไม่ได้: " + r.why.Error() + Format
}

func (r *refused) Unwrap() []error {
	if r.cause == nil {
		return []error{r.why}
	}
	return []error{r.why, r.cause}
}

// Place is what may be shown of an address. Hosts is "" when one of them may not be shown.
type Place struct {
	Hosts, Database string
	Count           int           // of the hosts
	Wait            time.Duration // for one host, or 0 when the address does not say
}

// Check finds what is wrong with the address that stands in setting. It asks nobody.
func Check(setting, address string) (Place, error) {
	at, why, cause := read(address)
	if why != nil {
		return Place{}, &refused{setting, why, cause}
	}
	return at, nil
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
	// An address says these before the ?, and only there: so nothing of a password can become one of them.
	inFront = []string{"user", "password", "host", "port", "dbname", "database"}
	// These name a file with an account or a password in it, or are one.
	files = []string{"passfile", "service", "servicefile", "sslpassword"}

	host = regexp.MustCompile(`^(/[A-Za-z0-9_./-]*|[A-Za-z0-9_.:-]+)$`)
	// Any other character in the name of an account or a database may be one that was meant to end it, and
	// what follows a password. PostgreSQL writes both names in its log.
	name = regexp.MustCompile(`^[A-Za-z0-9_.-]+$`)

	brackets = regexp.MustCompile(`^\[[^\[\]]+\](:[^\[\]]*)?$`)
)

// read: the driver reads some addresses in another way than their author meant: after a password with an @
// comes the rest of it as the host. So an address that can be read in two ways is refused, and one of the form
// key=value too: a value that is missing there takes the next key as its value.
func read(address string) (at Place, why, cause error) {
	scheme, rest, isURL := strings.Cut(address, "://")
	if !isURL || scheme != "postgres" && scheme != "postgresql" {
		return at, ErrScheme, nil
	}
	if strings.ContainsFunc(rest, func(r rune) bool { return r == ' ' || !unicode.IsPrint(r) }) {
		return at, ErrBlank, nil
	}
	account, tail := "", rest
	if i := strings.IndexAny(rest, "@/"); i >= 0 && rest[i] == '@' {
		account, tail = rest[:i], rest[i+1:]
	}
	if strings.Contains(account, "?") || strings.Contains(tail, "@") {
		return at, ErrAt, nil
	}
	_, options, _ := strings.Cut(tail, "?")
	given := map[string]bool{}
	for option := range strings.SplitSeq(options, "&") {
		key, value, whole := strings.Cut(option, "=")
		key, err := url.PathUnescape(key)
		if !whole || err != nil {
			continue // the driver refuses it
		}
		if key == "ssl" { // the driver has two names for this one
			key = "sslmode"
		}
		switch {
		case slices.Contains(inFront, key):
			return at, ErrPlace, nil
		case slices.Contains(files, key):
			return at, ErrFile, nil
		case value == "":
			return at, ErrEmpty, nil
		case given[key]:
			return at, ErrTwice, nil
		}
		given[key] = true
	}
	if account == "" || account[0] == ':' { // what looks like the host can be the account and the password
		return at, ErrNoAccount, nil
	}
	if servers, _, _ := strings.Cut(strings.ReplaceAll(tail, "?", "/"), "/"); slices.ContainsFunc(strings.Split(servers, ","), unclosed) {
		return at, ErrBrackets, nil
	}
	if tooLong(options) {
		return at, ErrOption, nil
	}
	conf, err := pgxpool.ParseConfig(address)
	if err != nil {
		switch text := err.Error(); { // only to choose, never to show
		case strings.Contains(text, "failed to parse as"):
			return at, ErrForm, err
		case strings.HasSuffix(text, ": invalid port"):
			return at, ErrPort, err
		case strings.Contains(text, "could not match"):
			return at, ErrCount, err
		}
		return at, ErrOption, err
	}
	for key := range conf.ConnConfig.RuntimeParams {
		if !slices.Contains(sent, key) {
			return at, ErrName, nil
		}
	}
	database := conf.ConnConfig.Database
	switch {
	case !name.MatchString(conf.ConnConfig.User):
		return at, ErrAccount, nil
	case strings.IndexAny(tail, "/:") == 0 && strings.Contains(database, "/"): // no host in front of it
		return at, ErrSocket, nil
	case database != "" && !name.MatchString(database): // without one, PostgreSQL takes that of the account
		return at, ErrDatabase, nil
	}
	all, shown := []*pgconn.FallbackConfig{{Host: conf.ConnConfig.Host, Port: conf.ConnConfig.Port}}, true
	var hosts []string
	for _, one := range append(all, conf.ConnConfig.Fallbacks...) { // TLS on and off are two
		if !possible(one) {
			return at, ErrHost, nil
		}
		shown = shown && host.MatchString(one.Host)
		if at := net.JoinHostPort(one.Host, fmt.Sprint(one.Port)); !slices.Contains(hosts, at) {
			hosts = append(hosts, at)
		}
	}
	at = Place{Database: database, Count: len(hosts), Wait: conf.ConnConfig.ConnectTimeout}
	if shown {
		at.Hosts = strings.Join(hosts, ", ")
	}
	return at, nil, nil
}

// tooLong reports whether connect_timeout is more seconds than the driver can hold: it would take another number,
// which can be a very short time. It is looked for where the driver finds it, in the same order.
func tooLong(options string) bool {
	const key = "connect_timeout"
	given, _ := url.ParseQuery(options) // the driver refuses what is wrong
	seconds := given.Get(key)
	if seconds == "" {
		seconds = ofService(key)
	}
	if seconds == "" {
		seconds = os.Getenv("PGCONNECT_TIMEOUT")
	}
	n, err := strconv.ParseInt(seconds, 10, 64)
	return err == nil && n > int64(math.MaxInt64/time.Second)
}

// ofService is what the file of PGSERVICE says, or "". The driver reports what is wrong with the file.
func ofService(key string) string {
	name := os.Getenv("PGSERVICE")
	if name == "" {
		return ""
	}
	path := os.Getenv("PGSERVICEFILE")
	if path == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return ""
		}
		path = filepath.Join(home, ".pg_service.conf")
	}
	file, err := pgservicefile.ReadServicefile(path)
	if err != nil {
		return ""
	}
	service, err := file.GetService(name)
	if err != nil {
		return ""
	}
	return service.Settings[key]
}

// unclosed reports whether server is IPv6 without brackets, or has a bracket too few. The driver would take a part
// of it as the port.
func unclosed(server string) bool {
	plain, err := url.PathUnescape(server)
	if err != nil {
		return false // the driver refuses it
	}
	if isSocket(plain) {
		return false
	}
	if strings.ContainsAny(plain, "[]") {
		return !brackets.MatchString(server)
	}
	if ipv6(plain) {
		return true
	}
	i := strings.LastIndex(plain, ":") // and perhaps a port
	return i >= 0 && ipv6(plain[:i])
}

func ipv6(host string) bool {
	at, err := netip.ParseAddr(host)
	return err == nil && at.Is6()
}

func isSocket(host string) bool {
	network, _ := pgconn.NetworkAddress(host, 0)
	return network == "unix"
}

// possible reports whether there can be such a host: a folder with a socket, a number or a name.
func possible(at *pgconn.FallbackConfig) bool {
	return isSocket(at.Host) || ipv6(at.Host) || name.MatchString(at.Host)
}
