package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgproto3"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/dbaddress"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// The account and the two halves of the password of no database at all.
const who, left, right = "madeupwho", "madeupleft", "madeupright"

// commands are all that read an address.
var commands = map[string]string{"serve": "PF_DATABASE_URL", "migrate": "PF_OWNER_DATABASE_URL"}

// tried runs the command, which must fail, and returns what is on the screen and in the log. The log of
// migrate is its screen.
func tried(t *testing.T, command, address string) (screen, logged string) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("PF_LOG_DIR", dir)
	t.Setenv(commands[command], address)
	var stdout, stderr bytes.Buffer
	if code := run(aMinute(t), []string{command}, &stdout, &stderr); code != 1 || stdout.Len() > 0 {
		t.Errorf("exit code %d, stdout %s", code, &stdout)
	}
	if command == "serve" {
		logged = read(t, dir)
	}
	for _, part := range []string{who, left, right, "madeup"} {
		if strings.Contains(stderr.String()+logged, part) {
			t.Errorf("%s is in %s %s", part, &stderr, logged)
		}
	}
	return stderr.String(), logged
}

// answering is a server of our own, and the only one that a wrong address of these tests can reach.
func answering(t *testing.T, answer func(net.Conn)) (port string, calls *atomic.Int32) {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	calls = &atomic.Int32{}
	go func() {
		for {
			conn, err := l.Accept()
			if err != nil {
				return
			}
			calls.Add(1)
			go func() { defer conn.Close(); answer(conn) }()
		}
	}()
	_, port, _ = net.SplitHostPort(l.Addr().String())
	t.Setenv("PGHOST", "127.0.0.1")
	t.Setenv("PGPORT", port)
	return port, calls
}

func TestAddressThatCannotBeRead(t *testing.T) {
	port, calls := answering(t, func(net.Conn) {})
	at := "127.0.0.1:" + port
	good := "postgres://" + who + ":" + left + "@" + at + "/shop"
	words := "host=127.0.0.1 port=" + port + " " // the other form that the driver knows, and we do not
	for _, c := range []struct {
		name, address string
		why           error
	}{
		{"@ in the password", "postgres://" + who + ":" + left + "@" + right + "@" + at + "/shop", dbaddress.ErrAt},
		{"/ in the password", "postgres://" + who + ":" + left + "/" + right + "@" + at + "/shop", dbaddress.ErrAt},
		{"/ in a password that begins as a number", "postgres://" + who + ":12/" + right + "@" + at + "/shop", dbaddress.ErrAt},
		{"% in the password", "postgres://" + who + ":" + left + "%" + right + "@" + at + "/shop", dbaddress.ErrForm},
		{"@ in the account", "postgres://" + who + "@" + left + ":" + right + "@" + at + "/shop", dbaddress.ErrAt},
		// A part of the password names the host here, and it would have been asked.
		{"@ and ? and = in the password", "postgres://" + who + ":" + left + "@" + at + "?wo=" + right + "@db.invalid/shop", dbaddress.ErrAt},
		{"@ and / and ? and = in the password", "postgres://" + who + ":" + left + "@" + at + "/" + right + "?wo=" + right + "@db.invalid/shop", dbaddress.ErrAt},
		{"/ and ? and = in the password", "postgres://" + at + "/" + left + "?wo=" + right + "@db.invalid/shop", dbaddress.ErrAt},
		{"@ and a known option in the password", "postgres://" + who + ":" + left + "@" + at + "?options=" + right + "@db.invalid/shop", dbaddress.ErrAt},
		{"@ and an option without = in the password", "postgres://" + who + ":" + left + "@" + at + "?" + right + "@db.invalid/shop", dbaddress.ErrAt},
		{"/ and ?user= in the password", "postgres://" + at + "/" + left + "?user=" + right + "@db.invalid/shop", dbaddress.ErrAt},
		{"@ and ?user= in the password", "postgres://" + who + ":" + left + "@" + at + "/x?user=" + right + "@db.invalid/shop", dbaddress.ErrAt},
		{"@ and ?password= in the password", "postgres://" + who + ":" + left + "@" + at + "/x?password=" + right + "@db.invalid/shop", dbaddress.ErrAt},
		{"@ in the name of an option", good + "?" + right + "@user=x", dbaddress.ErrAt},
		{"@ in the password as an option", "postgres://" + at + "/shop?user=" + who + "&password=" + left + "@" + right, dbaddress.ErrAt},
		{"? in the password", "postgres://" + who + ":" + left + "?" + right + "@" + at + "/shop", dbaddress.ErrAt},
		{"@ in the account as an option", "postgres://db.invalid?user=" + who + "@" + at, dbaddress.ErrAt},

		{"another scheme", "postgre://" + who + ":" + left + "@" + at + "/shop", dbaddress.ErrScheme},
		{"another scheme with an option", "postgre://" + who + ":" + left + "@" + at + "/shop?sslmode=disable", dbaddress.ErrScheme},
		{"capital letters", "Postgres://" + who + ":" + left + "@" + at + "/shop", dbaddress.ErrScheme},
		{"a space before it", " " + good, dbaddress.ErrScheme},
		{"a quotation mark before it", `"` + good + `"`, dbaddress.ErrScheme},
		{"the name of the setting before it", "PF_DATABASE_URL=" + good + "?sslmode=disable", dbaddress.ErrScheme},
		{"only words", who + " " + left, dbaddress.ErrScheme},
		{"the other form", words + "user=" + who + " password=" + left + " dbname=shop", dbaddress.ErrScheme},
		{"the other form with quotation marks", words + "user=" + who + " password='" + left + "' dbname=shop", dbaddress.ErrScheme},
		{"the other form with a URL in it", words + "user=" + who + " password=postgres://" + left, dbaddress.ErrScheme},
		{"the other form, a space in the password", words + "user=" + who + " password = " + left + " " + right + " dbname=shop", dbaddress.ErrScheme},
		{"the other form, PASSWORD=", words + "user=" + who + " PASSWORD=" + left + " dbname=shop", dbaddress.ErrScheme},
		{"the other form, no account", words + "user= password=" + left + " dbname=shop", dbaddress.ErrScheme},
		{"the other form, an account that ends in a backslash", words + "user=" + who + `\ password=` + left + " dbname=shop", dbaddress.ErrScheme},
		{"the other form, no name of the program", words + "application_name= sslmode=verify-full user=" + who + " password=" + left, dbaddress.ErrScheme},
		{"the other form, no name of the program before the password", words + "user=" + who + " application_name= password=" + left, dbaddress.ErrScheme},
		{"the other form, no database before the account", words + "dbname= user=" + who + " password=" + left, dbaddress.ErrScheme},
		{"the other form, no database before the password", words + "user=" + who + " dbname= password=" + left, dbaddress.ErrScheme},
		{"the other form, no host", "user=" + who + " host= password=" + left, dbaddress.ErrScheme},
		{"the other form, no password", "user=" + who + " password= host=db.invalid port=" + port, dbaddress.ErrScheme},
		{"the other form, a host in the password", "host=db.invalid port=" + port + " user=" + who + " password=" + left + " host=127.0.0.1", dbaddress.ErrScheme},

		{"a space in the password", "postgres://" + who + ":" + left + " " + right + "@" + at + "/shop", dbaddress.ErrBlank},
		{"a space at the end", good + " ", dbaddress.ErrBlank},
		{"a new line at the end", good + "\n", dbaddress.ErrBlank},
		{"a new line of Windows at the end", good + "?sslmode=disable\r\n", dbaddress.ErrBlank},
		{"a tab in an option", good + "?sslmode=\tdisable", dbaddress.ErrBlank},
		{"a character that does nothing", good + "\x7f", dbaddress.ErrBlank},
		{"a space that does not break", good + "\u00a0", dbaddress.ErrBlank},
		{"a space without width", good + "\u200b", dbaddress.ErrBlank},

		{"no account", "postgres://" + at + "/shop", dbaddress.ErrNoAccount},
		{"no account, but a password", "postgres://:" + left + "@" + at + "/shop", dbaddress.ErrNoAccount},
		{"no account before the @", "postgres://@" + at + "/shop", dbaddress.ErrNoAccount},
		{"the account, the password and the host as one", "postgres://" + who + "%3A" + left + "%40" + at + "/shop", dbaddress.ErrNoAccount},
		{"a comma for the : and the @", "postgres://" + who + "," + left + "," + at + "/shop", dbaddress.ErrNoAccount},
		{"the account and the password as one", "postgres://" + who + "%3A" + left + "@" + at + "/shop", dbaddress.ErrAccount},
		{"; for the :", "postgres://" + who + ";" + left + "@" + at + "/shop", dbaddress.ErrAccount},
		{", for the :", "postgres://" + who + "," + left + "@" + at + "/shop", dbaddress.ErrAccount},
		{"= for the :", "postgres://" + who + "=" + left + "@" + at + "/shop", dbaddress.ErrAccount},
		{"a backslash for the :", "postgres://" + who + `\` + left + "@" + at + "/shop", dbaddress.ErrAccount},
		{"an account that is not English", "postgres://" + who + "ร้าน:" + left + "@" + at + "/shop", dbaddress.ErrAccount},
		{"& for the ?", good + "&password=" + right, dbaddress.ErrDatabase},
		{"& for the ?, with no name", good + "&" + right, dbaddress.ErrDatabase},
		{"; for the ?", good + ";password=" + right, dbaddress.ErrDatabase},
		{"another / after the database", good + "/" + right, dbaddress.ErrDatabase},
		{"a socket where the database is", "postgres://" + who + ":" + left + "@/run/" + right + "/shop", dbaddress.ErrSocket},
		{"a socket where the database is, after a port", "postgres://" + who + ":" + left + "@:" + port + "/run/" + right, dbaddress.ErrSocket},
		{"= in the value of an option", good + "?options=-c%20work_mem=" + right, dbaddress.ErrForm},
		{"@ in the value of an option", good + "?application_name=a@" + right, dbaddress.ErrAt},

		{"an option twice", good + "?sslmode=disable&sslmode=disable", dbaddress.ErrTwice},
		{"an option twice, once in code", good + "?sslmode=disable&%73slmode=disable", dbaddress.ErrTwice},
		{"both names of TLS", good + "?sslmode=verify-full&ssl=true", dbaddress.ErrTwice},

		{"an option without a value", good + "?application_name=&sslmode=disable", dbaddress.ErrEmpty},
		{"an option without =", good + "?" + right, dbaddress.ErrForm},

		{"user=", "postgres://" + at + "/shop?user=" + who, dbaddress.ErrPlace},
		{"password=", "postgres://" + who + "@" + at + "/shop?password=" + left, dbaddress.ErrPlace},
		{"password= in code", "postgres://" + who + "@" + at + "/shop?pass%77ord=" + left, dbaddress.ErrPlace},
		{"password= after another option", "postgres://" + who + "@" + at + "/shop?sslmode=disable&password=" + left, dbaddress.ErrPlace},
		{"password= without a value", "postgres://" + who + "@" + at + "/shop?password=", dbaddress.ErrPlace},
		{"host=", "postgres://" + who + ":" + left + "@db.invalid/shop?host=127.0.0.1", dbaddress.ErrPlace},
		{"port=", "postgres://" + who + ":" + left + "@127.0.0.1/shop?port=" + port, dbaddress.ErrPlace},
		{"dbname=", "postgres://" + who + ":" + left + "@" + at + "?dbname=" + right, dbaddress.ErrPlace},
		{"database=", "postgres://" + who + ":" + left + "@" + at + "?database=" + right, dbaddress.ErrPlace},
		{"passfile=", "postgres://" + who + "@" + at + "/shop?passfile=/no/" + right, dbaddress.ErrFile},
		{"service=", good + "?service=" + right, dbaddress.ErrFile},
		{"servicefile=", good + "?servicefile=/no/" + right, dbaddress.ErrFile},
		{"sslpassword=", good + "?sslpassword=" + right, dbaddress.ErrFile},
		{"hostaddr=", "postgres://" + who + ":" + left + "@/shop?hostaddr=127.0.0.1", dbaddress.ErrName}, // the driver does not know it

		{"Password=", "postgres://" + who + "@" + at + "/shop?Password=" + left, dbaddress.ErrName},
		{"PGPASSWORD=", "postgres://" + who + "@" + at + "/shop?PGPASSWORD=" + left, dbaddress.ErrName},
		{"pw=", "postgres://" + who + "@" + at + "/shop?pw=" + left, dbaddress.ErrName},
		{"pasword=", "postgres://" + who + "@" + at + "/shop?pasword=" + left, dbaddress.ErrName},
		{"passwor=", "postgres://" + who + "@" + at + "/shop?passwor=" + left, dbaddress.ErrName},
		{"an option that PostgreSQL knows and we do not", good + "?work_mem=1MB", dbaddress.ErrName},
		{"ssl=false", good + "?ssl=false", dbaddress.ErrName},

		{"a port that is a word", "postgres://" + who + ":" + left + "@127.0.0.1:" + right + "/shop", dbaddress.ErrPort},
		{"a port that is too high", "postgres://" + who + ":" + left + "@127.0.0.1:99999/shop", dbaddress.ErrPort},
		{"more ports than hosts", "postgres://" + who + ":" + left + "@127.0.0.1:" + port + "%2C2/shop", dbaddress.ErrCount},
		{"a bad option", good + "?sslmode=" + right, dbaddress.ErrOption},
		{"a bad option of the pool", good + "?pool_max_conns=" + right, dbaddress.ErrOption},
		{"a file that is not there", good + "?sslrootcert=/no/" + right, dbaddress.ErrOption},
	} {
		for command, setting := range commands {
			t.Run("log/S16 "+command+" "+c.name, func(t *testing.T) {
				screen, logged := tried(t, command, c.address)
				if want := "ผิดพลาด: ที่อยู่ฐานข้อมูลใน " + setting + " ใช้ไม่ได้: " + c.why.Error() + dbaddress.Format + "\n"; screen != want {
					t.Errorf("got %s, want %s", screen, want)
				}
				if command == "serve" && !strings.Contains(logged, `"texts":["database address: `) {
					t.Error(logged)
				}
			})
		}
	}
	if n := calls.Load(); n > 0 {
		t.Errorf("log/S16 %d of these addresses were used", n)
	}
}

func TestHostThatCannotBe(t *testing.T) {
	port, calls := answering(t, func(net.Conn) {})
	first := "postgres://" + who + ":" + left + "@"
	for _, c := range []struct {
		name, address string
		why           error
	}{
		{"log/S24 a character that a host may not have", first + right + "%3B127.0.0.1:" + port + "/shop", dbaddress.ErrHost},
		{"log/S24 the second of two hosts", first + "127.0.0.1:" + port + "," + right + "%21/shop", dbaddress.ErrHost},
		{"log/S24 a name in the brackets of IPv6", first + "[" + right + ":x]:" + port + "/shop", dbaddress.ErrHost},
		{"log/S27 no brackets", first + "::1/shop", dbaddress.ErrBrackets},
		{"log/S27 no brackets, and a port", first + "::1:" + port + "/shop", dbaddress.ErrBrackets},
		{"log/S27 no brackets, and it ends in a number", first + "2001:db8::1:5432?sslmode=disable", dbaddress.ErrBrackets},
		{"log/S27 no brackets in the second host", first + "127.0.0.1:" + port + ",fe80::1%25lo0/shop", dbaddress.ErrBrackets},
		{"log/S27 the last bracket is missing", first + "[::1:" + port + "/shop", dbaddress.ErrBrackets},
		{"log/S27 the first bracket is missing", first + "::1]:" + port + "/shop", dbaddress.ErrBrackets},
		{"log/S27 no : before the port", first + "[::1]" + port + "/shop", dbaddress.ErrBrackets},
		{"log/S27 the brackets are in code", first + "%5B::1%5D:" + port + "/shop", dbaddress.ErrBrackets},
		{"log/S27 IPv4 with two ports is not IPv6", first + "127.0.0.1:" + port + ":5433/shop", dbaddress.ErrPort},
		{"log/S27 a short name with two ports is not IPv6", first + "db:" + port + ":5433/shop", dbaddress.ErrPort},
		{"log/S27 nothing in the brackets", first + "[]:" + port + "/shop", dbaddress.ErrBrackets},
	} {
		for command, setting := range commands {
			t.Run(c.name+", "+command, func(t *testing.T) {
				screen, logged := tried(t, command, c.address)
				if want := "ผิดพลาด: ที่อยู่ฐานข้อมูลใน " + setting + " ใช้ไม่ได้: " + c.why.Error() + dbaddress.Format + "\n"; screen != want {
					t.Errorf("got %s, want %s", screen, want)
				}
				if command == "serve" && !strings.Contains(logged, `"texts":["database address: `) {
					t.Error(logged)
				}
			})
		}
	}
	if n := calls.Load(); n > 0 {
		t.Errorf("log/S24 %d of these addresses were used", n)
	}
}

// refusing is a server that says no in the words of PostgreSQL, with the account in them.
func refusing(code, message string) func(net.Conn) {
	return func(conn net.Conn) {
		b := pgproto3.NewBackend(conn, conn)
		for {
			start, err := b.ReceiveStartupMessage()
			if err != nil {
				return
			}
			if _, asked := start.(*pgproto3.StartupMessage); asked {
				break
			}
			if _, err := conn.Write([]byte("N")); err != nil { // no TLS
				return
			}
		}
		b.Send(&pgproto3.ErrorResponse{Severity: "FATAL", SeverityUnlocalized: "FATAL", Code: code, Message: message})
		_ = b.Flush()
	}
}

// The answer of a server that does not let us in is not shown, and may not change what is shown either.
func TestAnswerThatIsPartOfOurText(t *testing.T) {
	for command, setting := range commands {
		t.Run("log/S16 "+command, func(t *testing.T) {
			port, _ := answering(t, refusing("08P01", "shop"))
			screen, _ := tried(t, command, "postgres://"+who+":"+left+"@127.0.0.1:"+port+"/shop?sslmode=disable")
			if !strings.Contains(screen, setting) || !strings.Contains(screen, "127.0.0.1:"+port) || !strings.Contains(screen, "08P01") {
				t.Error(screen)
			}
		})
	}
}

func TestDatabaseThatDoesNotLetUsIn(t *testing.T) {
	silent := func(conn net.Conn) { _, _ = io.Copy(io.Discard, conn) }
	for _, c := range []struct {
		name, host, more string
		answer           func(net.Conn)
		why              error
		code             string
	}{
		{"nobody there", "127.0.0.1:1", "", silent, errNoAnswer, ""},
		{"no answer", "", "?connect_timeout=1", silent, errLate, ""},
		{"it is not PostgreSQL", "", "", func(conn net.Conn) { _, _ = io.WriteString(conn, "hello") }, errTalk, ""},
		{"wrong password", "", "", refusing("28P01", `password authentication failed for user "`+who+`"`), errLogin, "28P01"},
		{"not from here", "", "", refusing("28000", `no pg_hba.conf entry for host "x", user "`+who+`"`), errLogin, "28000"},
		{"no right to enter", "", "", refusing("42501", `permission denied for database "shop" `+who), errRight, "42501"},
		{"it is stopping", "", "", refusing("57P01", "terminating connection due to administrator command "+who), errBusy, "57P01"},
		{"no such database", "", "", refusing("3D000", `database "shop" does not exist `+who), errNoDatabase, "3D000"},
		{"it is starting", "", "", refusing("57P03", "the database system is starting up "+who), errBusy, "57P03"},
		{"too many", "", "", refusing("53300", `too many connections for role "`+who+`"`), errBusy, "53300"},
		{"an option that nobody knows", "", "?options=-c%20" + right + "%3D1", refusing("42704", `unrecognized configuration parameter "`+right+`"`), errSetting, "42704"},
		{"an option with a wrong value", "", "?options=-c%20work_mem%3D" + right, refusing("22023", `invalid value for parameter "work_mem": "`+right+`"`), errSetting, "22023"},
		{"an option that cannot change now", "", "?options=-c%20ssl%3Doff", refusing("55P02", `parameter "ssl" cannot be changed now `+who), errSetting, "55P02"},
		{"something else", "", "", refusing("XX000", who), errOther, "XX000"},
	} {
		for command, setting := range commands {
			t.Run("log/S16 "+command+" "+c.name, func(t *testing.T) {
				port, _ := answering(t, c.answer)
				host := c.host
				if host == "" {
					host = "127.0.0.1:" + port
				}
				screen, logged := tried(t, command, "postgres://"+who+":"+left+"%40"+right+"@"+host+"/shop"+c.more)
				for _, want := range []string{"เข้าฐานข้อมูลที่ตั้งใน " + setting + " ไม่ได้", c.why.Error(), " · เครื่อง " + host + " · ฐาน shop", dbaddress.Format} {
					if !strings.Contains(screen, want) {
						t.Errorf("%s is not in %s", want, screen)
					}
				}
				if strings.Contains(screen, "(รหัส "+c.code+")") != (c.code != "") {
					t.Error(screen)
				}
				if command == "serve" && (!strings.Contains(logged, `"texts":[`) || !strings.Contains(logged, `"database: `) || !strings.Contains(logged, "ConnectError") || !strings.Contains(logged, c.code)) {
					t.Error(logged)
				}
			})
		}
	}
}

func TestDatabaseThatNeverAnswers(t *testing.T) {
	old := reach
	reach = 300 * time.Millisecond
	defer func() { reach = old }()
	for command, setting := range commands {
		t.Run("log/S16 "+command, func(t *testing.T) {
			port, _ := answering(t, func(conn net.Conn) { _, _ = io.Copy(io.Discard, conn) })
			begin := time.Now()
			screen, logged := tried(t, command, "postgres://"+who+":"+left+"@127.0.0.1:"+port+"/shop")
			if took := time.Since(begin); took > 5*time.Second {
				t.Error(took)
			}
			if want := "ผิดพลาด: เข้าฐานข้อมูลที่ตั้งใน " + setting + " ไม่ได้ (failed to connect): " + errLate.Error() + " · เครื่อง 127.0.0.1:" + port + " · ฐาน shop" + dbaddress.Format + "\n"; screen != want {
				t.Errorf("got %s, want %s", screen, want)
			}
			if command == "serve" && !strings.Contains(logged, "database: no answer in time") {
				t.Error(logged)
			}
		})
	}
}

// These are read as somebody meant, so the database is asked and its answer is shown without them.
func TestPasswordThatCanBeRead(t *testing.T) {
	for _, c := range []struct{ name, address, place string }{
		{": in the password", "postgres://" + who + ":" + left + ":" + right + "@127.0.0.1:%s/shop", " · เครื่อง 127.0.0.1:%s · ฐาน shop"},
		{"# in the password", "postgres://" + who + ":" + left + "#" + right + "@127.0.0.1:%s/shop", " · เครื่อง 127.0.0.1:%s · ฐาน shop"},
		{"what looks like options in the password", "postgres://" + who + ":" + left + "&host=" + right + "&user=x@127.0.0.1:%s/shop", " · เครื่อง 127.0.0.1:%s · ฐาน shop"},
	} {
		for command, setting := range commands {
			t.Run("log/S16 "+command+" "+c.name, func(t *testing.T) {
				port, calls := answering(t, refusing("28P01", `password authentication failed for user "`+who+`"`))
				screen, _ := tried(t, command, strings.ReplaceAll(c.address, "%s", port))
				want := "ผิดพลาด: เข้าฐานข้อมูลที่ตั้งใน " + setting + " ไม่ได้ (failed to connect): " + errLogin.Error() + " (รหัส 28P01)" + strings.ReplaceAll(c.place, "%s", port) + dbaddress.Format + "\n"
				if screen != want || calls.Load() == 0 {
					t.Errorf("got %s, want %s, %d calls", screen, want, calls.Load())
				}
			})
		}
	}
}

func TestOneHostAnswersAndOneDoesNot(t *testing.T) {
	quiet, _ := answering(t, func(conn net.Conn) { _, _ = io.Copy(io.Discard, conn) })
	no, _ := answering(t, refusing("28P01", `password authentication failed for user "`+who+`"`))
	other, _ := answering(t, func(conn net.Conn) { _, _ = io.WriteString(conn, "hello") })
	for _, c := range []struct {
		name, hosts string
		why         error
	}{
		{"it may not enter the second", "127.0.0.1:" + quiet + ",127.0.0.1:" + no, errLogin},
		{"the second is closed", "127.0.0.1:" + quiet + ",127.0.0.1:1", errNoAnswer},
		{"the first is closed", "127.0.0.1:1,127.0.0.1:" + quiet, errNoAnswer},
		{"the first is not PostgreSQL and the second is closed", "127.0.0.1:" + other + ",127.0.0.1:1", errTalk},
		{"the first is closed and the second is not PostgreSQL", "127.0.0.1:1,127.0.0.1:" + other, errTalk},
		{"the first is silent and the second is not PostgreSQL", "127.0.0.1:" + quiet + ",127.0.0.1:" + other, errTalk},
		// One name, and on most machines two addresses. The other one is closed.
		{"localhost is not PostgreSQL", "localhost:" + other, errTalk},
		{"localhost is silent", "localhost:" + quiet, errLate},
	} {
		for command := range commands {
			t.Run("log/S16 "+command+" "+c.name, func(t *testing.T) {
				screen, _ := tried(t, command, "postgres://"+who+":"+left+"@"+c.hosts+"/shop?connect_timeout=1&sslmode=disable")
				if !strings.Contains(screen, "(failed to connect): "+c.why.Error()+" ") {
					t.Error(screen)
				}
			})
		}
	}
}

// named makes one name lead to these ports of this machine, each as an address of its own. The driver takes a port from
// a lookup too. Not every machine has two addresses that a test can listen on.
func named(t *testing.T, name string, ports ...string) {
	t.Helper()
	old := lookup
	t.Cleanup(func() { lookup = old })
	lookup = func(ctx context.Context, host string) (found []string, err error) {
		if host != name {
			return old(ctx, host)
		}
		for _, port := range ports {
			found = append(found, "127.0.0.1:"+port)
		}
		return found, nil
	}
}

// Without sslmode the driver tries every address with TLS, and then every address again without.
func TestNameWithTwoAddresses(t *testing.T) {
	old := reach
	defer func() { reach = old }()
	conf := dbtest.New(t).Owner.Config().ConnConfig
	ours := changed(t, asServer(t, conf.Database), func(at *url.URL) {
		more := at.Query()
		more.Del("sslmode")
		at.RawQuery = more.Encode()
	})
	silent := func(conn net.Conn) { _, _ = io.Copy(io.Discard, conn) }
	quiet, _ := answering(t, silent)
	quiet2, _ := answering(t, silent)
	noTLS, _ := answering(t, saysNoTLS)
	noTLS2, _ := answering(t, saysNoTLS)
	real, _ := answering(t, leadsTo(conf))

	reach = 2 * time.Second
	for name, c := range map[string]struct {
		ports []string
		hosts string
	}{
		"both are silent, and the next host lets us in":  {[]string{quiet, quiet2}, "two.invalid,127.0.0.1:" + real},
		"the first is silent, and the second lets us in": {[]string{quiet, real}, "two.invalid"},
	} {
		t.Run("log/S25 "+name, func(t *testing.T) {
			named(t, "two.invalid", c.ports...)
			at, _ := cutServers(ours)
			t.Setenv("PF_DATABASE_URL", at[0]+c.hosts+at[1])
			if err := within(t.Context(), "PF_DATABASE_URL", func(pool *pgxpool.Pool) error { return pool.Ping(t.Context()) }); err != nil {
				t.Error(explain(err))
			}
		})
	}
	for name, ports := range map[string][]string{"both": {noTLS, noTLS2}, "the first": {noTLS, "1"}, "the second": {"1", noTLS}} {
		for command := range commands {
			t.Run("log/S26 "+command+" "+name, func(t *testing.T) {
				named(t, "two.invalid", ports...)
				if screen, _ := tried(t, command, "postgres://"+who+":"+left+"@two.invalid/shop?connect_timeout=1"); !strings.Contains(screen, "(failed to connect): "+errLate.Error()+" ") {
					t.Error(screen)
				}
			})
		}
	}
}

// Whoever asks for the address of a name may wait for ever too.
func TestStepsThatHang(t *testing.T) {
	old, oldLookup := reach, lookup
	defer func() { reach, lookup = old, oldLookup }()
	reach = 200 * time.Millisecond
	no, _ := answering(t, refusing("28P01", "no"))
	t.Run("log/S25 nobody says where the first host is", func(t *testing.T) {
		lookup = func(ctx context.Context, host string) ([]string, error) {
			if host == "slow.invalid" {
				<-ctx.Done()
				return nil, &net.DNSError{Err: "timeout", Name: host, IsTimeout: true}
			}
			return oldLookup(ctx, host)
		}
		begin := time.Now()
		screen, _ := tried(t, "serve", "postgres://"+who+":"+left+"@slow.invalid,127.0.0.1:"+no+"/shop")
		if took := time.Since(begin); took > 5*time.Second || !strings.Contains(screen, errLogin.Error()) {
			t.Error(took, screen)
		}
	})
	t.Run("log/S25 nine addresses are silent", func(t *testing.T) { // as many as document 07 promises
		reach = 300 * time.Millisecond
		var ports []string
		var tries []*atomic.Int32
		for range 9 {
			port, calls := answering(t, func(conn net.Conn) { _, _ = io.Copy(io.Discard, conn) })
			ports, tries = append(ports, port), append(tries, calls)
		}
		named(t, "nine.invalid", ports...)
		if screen, _ := tried(t, "serve", "postgres://"+who+":"+left+"@nine.invalid/shop"); !strings.Contains(screen, errLate.Error()) {
			t.Error(screen)
		}
		for i, calls := range tries {
			if n := calls.Load(); n != 2 {
				t.Errorf("address %d was tried %d times", i+1, n)
			}
		}
	})
	t.Run("log/S25 it lets us in, and then says nothing", func(t *testing.T) {
		port, _ := answering(t, func(conn net.Conn) {
			b := pgproto3.NewBackend(conn, conn)
			if _, err := b.ReceiveStartupMessage(); err != nil {
				return
			}
			b.Send(&pgproto3.AuthenticationOk{})
			b.Send(&pgproto3.ReadyForQuery{TxStatus: 'I'})
			_ = b.Flush()
			_, _ = io.Copy(io.Discard, conn)
		})
		begin := time.Now()
		screen, _ := tried(t, "serve", "postgres://"+who+":"+left+"@127.0.0.1:"+port+"/shop?sslmode=disable")
		if took := time.Since(begin); took > 3*time.Second || !strings.Contains(screen, errLate.Error()) {
			t.Error(took, screen)
		}
	})
	for _, seconds := range []string{"2147483647", "4700000000", "9223372036"} {
		t.Run("log/S25 connect_timeout="+seconds, func(t *testing.T) {
			if screen, _ := tried(t, "migrate", "postgres://"+who+":"+left+"@127.0.0.1:1,127.0.0.1:2,127.0.0.1:3/shop?connect_timeout="+seconds); !strings.Contains(screen, errNoAnswer.Error()) {
				t.Error(screen)
			}
		})
	}
}

// overTLS does with a connection what PostgreSQL does before the first message, and says who enters.
func overTLS(conn net.Conn, web *httptest.Server) (b *pgproto3.Backend, secret bool, who string) {
	b = pgproto3.NewBackend(conn, conn)
	start, err := b.ReceiveStartupMessage()
	if _, asked := start.(*pgproto3.SSLRequest); err == nil && asked {
		_, _ = conn.Write([]byte("S"))
		conn = tls.Server(conn, &tls.Config{Certificates: web.TLS.Certificates, MinVersion: tls.VersionTLS12})
		b, secret = pgproto3.NewBackend(conn, conn), true
		start, err = b.ReceiveStartupMessage()
	}
	if message, ok := start.(*pgproto3.StartupMessage); err == nil && ok {
		who = message.Parameters["user"]
	}
	return b, secret, who
}

// The names are looked up by us, and the certificate still has to be that of the name in the address.
func TestCertificateOfAnotherHost(t *testing.T) {
	web := httptest.NewTLSServer(nil) // its certificate is for example.com and 127.0.0.1
	defer web.Close()
	file := t.TempDir() + "/root.pem"
	if err := os.WriteFile(file, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: web.Certificate().Raw}), 0o600); err != nil {
		t.Fatal(err)
	}
	entered := make(chan string, 10)
	port, calls := answering(t, func(conn net.Conn) {
		b, _, account := overTLS(conn, web)
		entered <- account
		if account != "" {
			b.Send(&pgproto3.ErrorResponse{Severity: "FATAL", SeverityUnlocalized: "FATAL", Code: "28P01", Message: "no"})
			_ = b.Flush()
		}
	})
	for _, c := range []struct {
		host, account string
		why           error
	}{{"example.com", who, errLogin}, {"other.invalid", "", errTalk}} {
		t.Run("log/S29 "+c.host, func(t *testing.T) {
			named(t, c.host, port)
			calls.Store(0)
			screen, _ := tried(t, "serve", "postgres://"+who+":"+left+"@"+c.host+"/shop?sslmode=verify-full&sslrootcert="+url.QueryEscape(file))
			if !strings.Contains(screen, "(failed to connect): "+c.why.Error()+" ") || calls.Load() != 1 {
				t.Error(calls.Load(), screen)
			}
			if account := soon.From(t, "the connection to "+c.host, entered); account != c.account {
				t.Errorf("the account %q was sent", account)
			}
		})
	}
}

// PostgreSQL lets us in and answers, and then one of the questions at the start gets no answer.
func TestSilentWhileTheServerStarts(t *testing.T) {
	old := starting
	defer func() { starting = old }()
	conf := dbtest.New(t).Owner.Config().ConnConfig
	ours := asServer(t, conf.Database)
	for _, question := range []string{"IsTooStrong", "goose_db_version", "river_job"} {
		t.Run("log/S25 "+question, func(t *testing.T) {
			starting = 2 * time.Second
			asked := &atomic.Bool{}
			port, _ := answering(t, func(conn net.Conn) {
				leadsTo(conf)(quietAfter{conn, question, asked})
			})
			around, _ := cutServers(ours)
			begin := time.Now()
			screen, logged := tried(t, "serve", around[0]+"127.0.0.1:"+port+around[1])
			if took := time.Since(begin); took > 10*time.Second || !asked.Load() || !strings.Contains(screen, "(failed to connect): "+errLate.Error()+" ") || !strings.Contains(logged, "database: no answer in time") {
				t.Error(took, asked.Load(), screen, logged)
			}
		})
	}
}

// quietAfter passes nothing on any more once somebody asks the question.
type quietAfter struct {
	net.Conn
	question string
	asked    *atomic.Bool
}

func (q quietAfter) Read(p []byte) (int, error) {
	for {
		n, err := q.Conn.Read(p)
		if bytes.Contains(p[:n], []byte(q.question)) {
			q.asked.Store(true)
		}
		if err != nil || !q.asked.Load() {
			return n, err
		}
	}
}

// PostgreSQL can have rules for TLS that it has not without, and the other way round.
func TestAnswersWithAndWithoutTLS(t *testing.T) {
	web := httptest.NewTLSServer(nil)
	defer web.Close()
	for name, c := range map[string]struct {
		with, without, code string
		why                 error
	}{
		"only without TLS it looks for the database": {"28000", "3D000", "3D000", errNoDatabase},
		"it is full, and wants TLS":                  {"53300", "28000", "53300", errBusy},
		"nobody may enter in either way":             {"28000", "28000", "28000", errLogin},
		"it is full, and silent without TLS":         {"53300", "", "53300", errBusy},
	} {
		t.Run("log/S25 "+name, func(t *testing.T) {
			port, _ := answering(t, func(conn net.Conn) {
				b, secret, _ := overTLS(conn, web)
				code := c.without
				if secret {
					code = c.with
				}
				if code == "" {
					_, _ = io.Copy(io.Discard, conn)
					return
				}
				b.Send(&pgproto3.ErrorResponse{Severity: "FATAL", SeverityUnlocalized: "FATAL", Code: code, Message: "no"})
				_ = b.Flush()
			})
			screen, logged := tried(t, "serve", "postgres://"+who+":"+left+"@127.0.0.1:"+port+"/shop?connect_timeout=1")
			if !strings.Contains(screen, "(failed to connect): "+c.why.Error()+" (รหัส "+c.code+")") || !strings.Contains(logged, `"code":"`+c.code+`"`) {
				t.Error(screen, logged)
			}
		})
	}
}

// The address does not say how long to wait, so the first host may not take the time of the others.
func TestTheFirstHostIsSilent(t *testing.T) {
	old := reach
	defer func() { reach = old }()
	reach = time.Second
	ours := asServer(t, dbtest.New(t).Owner.Config().ConnConfig.Database) // before answering, which sets PGPORT
	quiet, _ := answering(t, func(conn net.Conn) { _, _ = io.Copy(io.Discard, conn) })
	no, _ := answering(t, refusing("28P01", "no"))
	for name, c := range map[string]struct {
		hosts string
		why   error
	}{
		"it may not enter the second":                   {"127.0.0.1:" + quiet + ",127.0.0.1:" + no, errLogin},
		"the second is closed":                          {"127.0.0.1:" + quiet + ",127.0.0.1:1", errNoAnswer},
		"two are silent, and it may not enter the last": {"127.0.0.1:" + quiet + ",localhost:" + quiet + ",127.0.0.1:" + no, errLogin},
	} {
		for command := range commands {
			t.Run("log/S25 "+command+" "+name, func(t *testing.T) {
				screen, _ := tried(t, command, "postgres://"+who+":"+left+"@"+c.hosts+"/shop")
				if !strings.Contains(screen, "(failed to connect): "+c.why.Error()+" ") {
					t.Error(screen)
				}
			})
		}
	}
	t.Run("log/S25 the second lets us in", func(t *testing.T) {
		reach = 3 * time.Second
		address := strings.Replace(ours, "@", "@127.0.0.1:"+quiet+",", 1)
		t.Setenv("PF_DATABASE_URL", address)
		if err := within(t.Context(), "PF_DATABASE_URL", func(pool *pgxpool.Pool) error { return pool.Ping(t.Context()) }); err != nil {
			t.Error(explain(err))
		}
	})
	t.Run("log/S25 the address says to wait longer", func(t *testing.T) {
		reach = 100 * time.Millisecond
		slow, _ := answering(t, func(conn net.Conn) { time.Sleep(time.Second); refusing("28P01", "no")(conn) })
		if screen, _ := tried(t, "migrate", "postgres://"+who+":"+left+"@127.0.0.1:"+slow+"/shop?connect_timeout=5"); !strings.Contains(screen, errLogin.Error()) {
			t.Error(screen)
		}
	})
	t.Run("log/S25 the first host is one that is not shown", func(t *testing.T) {
		if screen, _ := tried(t, "migrate", "postgres://"+who+":"+left+"@%2Fno%2Fa+b,127.0.0.1:"+quiet+"/shop"); !strings.Contains(screen, errNoAnswer.Error()) {
			t.Error(screen)
		}
	})
}

func TestHostsThatAnswerDifferently(t *testing.T) {
	starting, _ := answering(t, refusing("57P03", "starting"))
	no, _ := answering(t, refusing("28000", "no"))
	other, _ := answering(t, refusing("XX000", "other"))
	for name, c := range map[string]struct {
		first, second, code string
		why                 error
	}{
		"one is starting, and it may not enter the other": {starting, no, "28000", errLogin},
		"it may not enter the first":                      {no, starting, "28000", errLogin},
		"the first of two that do not get better":         {other, no, "XX000", errOther},
		"both are starting":                               {starting, starting, "57P03", errBusy},
	} {
		t.Run("log/S25 "+name, func(t *testing.T) {
			screen, logged := tried(t, "serve", "postgres://"+who+":"+left+"@127.0.0.1:"+c.first+",127.0.0.1:"+c.second+"/shop")
			if !strings.Contains(screen, "(failed to connect): "+c.why.Error()+" (รหัส "+c.code+")") || !strings.Contains(logged, `"code":"`+c.code+`"`) {
				t.Error(screen, logged)
			}
		})
	}
}

func saysNoTLS(conn net.Conn) {
	if _, err := pgproto3.NewBackend(conn, conn).ReceiveStartupMessage(); err == nil {
		_, _ = conn.Write([]byte("N"))
		_, _ = io.Copy(io.Discard, conn)
	}
}

// PostgreSQL without TLS says so, and then something in it takes too long.
func TestSilentAfterItSaysThatItHasNoTLS(t *testing.T) {
	port, calls := answering(t, saysNoTLS)
	for command := range commands {
		for more, why := range map[string]error{"": errLate, "&sslmode=prefer": errLate, "&sslmode=require": errTalk} {
			t.Run("log/S26 "+command+" "+more, func(t *testing.T) {
				calls.Store(0)
				screen, _ := tried(t, command, "postgres://"+who+":"+left+"@127.0.0.1:"+port+"/shop?connect_timeout=1"+more)
				if !strings.Contains(screen, "(failed to connect): "+why.Error()+" ") || calls.Load() == 0 {
					t.Error(screen)
				}
			})
		}
	}
}

// leadsTo passes everything on to the PostgreSQL of the tests.
func leadsTo(at *pgx.ConnConfig) func(net.Conn) {
	network, address := pgconn.NetworkAddress(at.Host, at.Port)
	return func(conn net.Conn) {
		to, err := net.Dial(network, address)
		if err != nil {
			return
		}
		go func() { _, _ = io.Copy(to, conn); _ = to.Close() }()
		_, _ = io.Copy(conn, to)
	}
}

// The database of the tests is behind a real socket here, whatever make test was given.
func TestDatabaseBehindASocket(t *testing.T) {
	conf := dbtest.Empty(t).Owner.Config().ConnConfig
	short := "/tmp" // the name of a socket may have about 100 characters, and the temporary folder of this machine can use them up
	if runtime.GOOS == "windows" {
		short = ""
	}
	dir, err := os.MkdirTemp(short, "pf")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	l, err := net.Listen(pgconn.NetworkAddress(dir, 5432))
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	var calls atomic.Int32
	go func() {
		for {
			conn, err := l.Accept()
			if err != nil {
				return
			}
			calls.Add(1)
			go func() { defer conn.Close(); leadsTo(conf)(conn) }()
		}
	}()
	at, _ := cutServers(os.Getenv("PF_TEST_DATABASE_URL"))
	t.Setenv("PF_TEST_DATABASE_URL", at[0]+url.QueryEscape(dir)+at[1])
	t.Run("log/S28 the server and migrate", func(t *testing.T) {
		name := dbtest.New(t).Owner.Config().ConnConfig.Database
		t.Setenv("PF_DATABASE_URL", asServer(t, name))
		if err := within(t.Context(), "PF_DATABASE_URL", func(pool *pgxpool.Pool) error { return db.Check(t.Context(), pool) }); err != nil {
			t.Error(explain(err))
		}
	})
	t.Run("log/S28 a test that needs a host", TestPostgreSQLOnOneOfTwoAddresses)
	if calls.Load() == 0 {
		t.Error("log/S28 nobody used the socket")
	}
}

// PostgreSQL itself is there, and cannot give the TLS that the address asks for.
func TestPostgreSQLOnOneOfTwoAddresses(t *testing.T) {
	at := dbtest.Empty(t).Owner.Config().ConnConfig
	port := fmt.Sprint(at.Port)
	if strings.HasPrefix(at.Host, "/") { // the addresses below are for a host, so one leads to the same PostgreSQL
		port, _ = answering(t, leadsTo(at))
		at.Host = "127.0.0.1"
	}
	for name, hosts := range map[string]string{
		"localhost":                          "localhost:" + port,
		"IPv6 is closed":                     "[::1]:1," + net.JoinHostPort(at.Host, port),
		"IPv6 is closed, and it is the last": net.JoinHostPort(at.Host, port) + ",[::1]:1",
	} {
		for command := range commands {
			t.Run("log/S16 "+command+" "+name, func(t *testing.T) {
				screen, _ := tried(t, command, "postgres://"+who+":"+left+"@"+hosts+"/shop?connect_timeout=5&sslmode=verify-full")
				if !strings.Contains(screen, errTalk.Error()) {
					t.Error(screen)
				}
			})
		}
	}
}

func TestHostOfAnotherKind(t *testing.T) {
	d := dbtest.New(t)
	address := asServer(t, d.Owner.Config().ConnConfig.Database)
	more := "?"
	if strings.Contains(address, "?") {
		more = "&"
	}
	for _, kind := range []string{"standby", "read-only"} {
		t.Run("log/S16 it is not "+kind, func(t *testing.T) {
			screen, logged := tried(t, "serve", address+more+"target_session_attrs="+kind)
			if !strings.Contains(screen, errKind.Error()) || !strings.Contains(screen, "ตัวแปรของเครื่องที่ขึ้นต้นด้วย PG") || !strings.Contains(logged, "database: no host of the kind that the address asks for") {
				t.Error(screen, logged)
			}
		})
	}
	for _, err := range []error{pgconn.ErrReadOnlyConnection, pgconn.ErrReadWriteConnection, pgconn.ErrPrimaryConnection, pgconn.ErrStandbyConnection} {
		t.Run("log/S16 "+err.Error(), func(t *testing.T) {
			if got := reason(fmt.Errorf("ValidateConnect failed: %w", err), false); !errors.Is(got, errKind) {
				t.Error(got)
			}
		})
	}
}

func TestHostThatIsNotFound(t *testing.T) {
	t.Run("log/S16 no such host", func(t *testing.T) { // without asking the network
		err := fmt.Errorf("lookup: %w", &net.DNSError{Err: "no such host", Name: left, IsNotFound: true})
		got := explain(&refused{setting: "PF_DATABASE_URL", at: dbaddress.Place{Hosts: "db.local:5433"}, why: reason(err, false), cause: err})
		if !strings.Contains(got, errNoHost.Error()+" · เครื่อง db.local:5433") || strings.Contains(got, left) {
			t.Error(got)
		}
	})
}

func TestHostThatDoesNotEvenRefuse(t *testing.T) {
	t.Run("log/S16 it is late, and not a refusal", func(t *testing.T) {
		if got := reason(fmt.Errorf("dial error: %w", &net.OpError{Op: "dial", Err: os.ErrDeadlineExceeded}), false); !errors.Is(got, errLate) {
			t.Error(got)
		}
	})
	t.Run("log/S16 a connection that breaks later is not a refusal", func(t *testing.T) {
		if got := reason(fmt.Errorf("receive message failed: %w", &net.OpError{Op: "read", Err: errors.New("connection reset by peer")}), false); !errors.Is(got, errTalk) {
			t.Error(got)
		}
	})
}

func TestStoppedWhileItWaits(t *testing.T) {
	port, calls := answering(t, func(conn net.Conn) { _, _ = io.Copy(io.Discard, conn) })
	t.Run("log/S16 it does not say that no answer came in time", func(t *testing.T) {
		t.Setenv("PF_OWNER_DATABASE_URL", "postgres://"+who+":"+left+"@127.0.0.1:"+port+"/shop")
		ctx, stop := context.WithCancel(t.Context())
		go func() {
			for calls.Load() == 0 {
				time.Sleep(10 * time.Millisecond)
			}
			stop()
		}()
		var screen bytes.Buffer
		if code := run(ctx, []string{"migrate"}, io.Discard, &screen); code != 1 || strings.Contains(screen.String(), "madeup") || strings.Contains(screen.String(), errLate.Error()) {
			t.Error(code, screen.String())
		}
	})
}

// The variables of the machine give what an address does not say.
func TestSettingOfTheMachine(t *testing.T) {
	for _, c := range []struct {
		variable string
		why      error
	}{{"PGSSLMODE", dbaddress.ErrOption}, {"PGSSLROOTCERT", dbaddress.ErrOption}, {"PGCONNECT_TIMEOUT", dbaddress.ErrOption}, {"PGPORT", dbaddress.ErrPort}, {"PGTARGETSESSIONATTRS", dbaddress.ErrOption}} {
		t.Run("log/S16 "+c.variable, func(t *testing.T) {
			_, calls := answering(t, func(net.Conn) {})
			t.Setenv(c.variable, right)
			screen, _ := tried(t, "serve", "postgres://"+who+":"+left+"@127.0.0.1/shop")
			if !strings.Contains(screen, c.why.Error()) || !strings.Contains(screen, "ตัวแปรของเครื่องที่ขึ้นต้นด้วย PG") || calls.Load() > 0 {
				t.Error(screen)
			}
		})
	}
	t.Run("log/S16 PGAPPNAME, PGTZ and PGOPTIONS may be there", func(t *testing.T) {
		t.Setenv("PGAPPNAME", "madeup")
		t.Setenv("PGTZ", "Asia/Bangkok")
		t.Setenv("PGOPTIONS", "-c work_mem=1MB")
		if _, why := dbaddress.Check("PF_DATABASE_URL", "postgres://"+who+"@127.0.0.1:1/shop"); why != nil {
			t.Error(why)
		}
	})
	t.Run("log/S16 PGDATABASE with a character that a name may not have", func(t *testing.T) {
		_, calls := answering(t, func(net.Conn) {})
		t.Setenv("PGDATABASE", left+"="+right)
		screen, _ := tried(t, "serve", "postgres://"+who+":"+left+"@127.0.0.1")
		if !strings.Contains(screen, dbaddress.ErrDatabase.Error()) || !strings.Contains(screen, "ตัวแปรของเครื่องที่ขึ้นต้นด้วย PG") || calls.Load() > 0 {
			t.Error(screen)
		}
	})
	t.Run("log/S16 PGPORT with more ports than hosts", func(t *testing.T) {
		_, calls := answering(t, func(net.Conn) {})
		t.Setenv("PGPORT", "1,2")
		screen, _ := tried(t, "serve", "postgres://"+who+":"+left+"@127.0.0.1/shop")
		if !strings.Contains(screen, dbaddress.ErrCount.Error()) || !strings.Contains(screen, "ตัวแปรของเครื่องที่ขึ้นต้นด้วย PG") || calls.Load() > 0 {
			t.Error(screen)
		}
	})
	t.Run("log/S16 the file of PGSERVICE is looked at too", func(t *testing.T) {
		port, calls := answering(t, func(net.Conn) {})
		file := t.TempDir() + "/service"
		if err := os.WriteFile(file, []byte("[shop]\npasword="+left+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("PGSERVICEFILE", file)
		t.Setenv("PGSERVICE", "shop")
		screen, _ := tried(t, "serve", "postgres://"+who+":"+left+"@127.0.0.1:"+port+"/shop")
		if !strings.Contains(screen, dbaddress.ErrName.Error()) || !strings.Contains(screen, "ตัวแปรของเครื่องที่ขึ้นต้นด้วย PG") || calls.Load() > 0 {
			t.Error(screen)
		}
	})
}

func TestConnectionThatIsLost(t *testing.T) {
	address, _, _ := prepared(t)
	t.Run("log/S16 it cannot be opened again", func(t *testing.T) {
		t.Setenv("PF_OWNER_DATABASE_URL", address)
		err := within(t.Context(), "PF_OWNER_DATABASE_URL", func(*pgxpool.Pool) error {
			_, err := pgx.Connect(t.Context(), "postgres://"+who+":"+left+"@127.0.0.1:1/"+right)
			return fmt.Errorf("partial migration: %w", err)
		})
		if _, ok := errors.AsType[*pgconn.ConnectError](err); !ok {
			t.Fatal(err)
		}
		if got := explain(err); strings.Contains(got, "madeup") || !strings.Contains(got, errNoAnswer.Error()) || !strings.Contains(got, "PF_OWNER_DATABASE_URL") {
			t.Error(got)
		}
	})
}

// asServer is the address of a database of ours for the account of the server.
func asServer(t *testing.T, name string) string {
	t.Helper()
	return changed(t, addressOf(t, os.Getenv("PF_TEST_DATABASE_URL"), name), func(at *url.URL) {
		more := at.Query()
		more.Del("user")
		more.Del("password")
		at.User, at.RawQuery = url.UserPassword("pharmaflow_app", "dev"), more.Encode()
	})
}

func TestWorkThatTakesTooLong(t *testing.T) {
	address, _, _ := prepared(t)
	t.Run("log/S16 it does not say that the account cannot enter", func(t *testing.T) {
		t.Setenv("PF_OWNER_DATABASE_URL", address)
		late := fmt.Errorf("check: %w", context.DeadlineExceeded)
		if err := within(t.Context(), "PF_OWNER_DATABASE_URL", func(*pgxpool.Pool) error { return late }); !errors.Is(err, late) || strings.Contains(explain(err), errLate.Error()) {
			t.Error(err)
		}
	})
}

func TestServeAfterARestore(t *testing.T) {
	d := dbtest.New(t)
	name := d.Owner.Config().ConnConfig.Database
	do := func(sql string) {
		t.Helper()
		if _, err := d.Owner.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	const older, reopened, both = "db: the structure is older than this program, run migrate", "db: the account may create temporary things, as after a restore, run migrate", "db: the structure is older than this program and the account may create temporary things, run migrate"
	t.Run("log/S17 the account may create temporary things", func(t *testing.T) {
		do("grant temporary on database " + name + " to public")
		screen, logged := tried(t, "serve", asServer(t, name))
		if !strings.Contains(screen, "สร้างของชั่วคราว") || !strings.Contains(screen, "pharmaflow migrate") || !strings.Contains(logged, reopened) || strings.Contains(logged, older) {
			t.Error(screen, logged)
		}
	})
	t.Run("log/S17 the structure is older", func(t *testing.T) {
		do("revoke temporary on database " + name + " from public")
		do("delete from goose_db_version where version_id = (select max(version_id) from goose_db_version)")
		screen, logged := tried(t, "serve", asServer(t, name))
		if strings.Contains(screen, "สร้างของชั่วคราว") || !strings.Contains(screen, "pharmaflow migrate") || !strings.Contains(logged, older) || strings.Contains(logged, reopened) {
			t.Error(screen, logged)
		}
	})
	t.Run("log/S17 both", func(t *testing.T) {
		do("grant temporary on database " + name + " to public")
		screen, logged := tried(t, "serve", asServer(t, name))
		if !strings.Contains(screen, "เก่ากว่าโปรแกรม") || !strings.Contains(screen, "สร้างของชั่วคราว") || !strings.Contains(screen, "pharmaflow migrate") || !strings.Contains(logged, both) {
			t.Error(screen, logged)
		}
	})
	yes, no := func() (bool, error) { return true, nil }, func() (bool, error) { return false, nil }
	unknown := func() (bool, error) { return true, errors.New("no answer") }
	for _, c := range []struct {
		name            string
		reopened, older func() (bool, error)
		want            error
	}{
		{"nobody can tell about the right", unknown, yes, db.ErrBehind},
		{"nobody can tell about the structure", yes, unknown, errReopened},
		{"only the right", yes, no, errReopened},
	} {
		t.Run("log/S17 "+c.name, func(t *testing.T) {
			if got := behind(db.ErrBehind, c.reopened, c.older); !errors.Is(got, c.want) {
				t.Error(got)
			}
		})
	}
}

func TestMigrateThatCannotClose(t *testing.T) {
	if os.Getenv("PF_TEST_DATABASE_URL") == "" {
		t.Fatal("PF_TEST_DATABASE_URL is not set: run make test") // an empty address is the PostgreSQL of this machine
	}
	giver := "pf_test_giver_" + strings.ToLower(rand.Text())
	dbtest.Account(t, giver, "nologin")
	address, do, _ := prepared(t)
	t.Run("log/S19 another account gave the right", func(t *testing.T) {
		do(`do $$ begin execute format('grant temporary on database %I to ` + giver + ` with grant option', current_database()); end $$`)
		do(`set role ` + giver)
		do(`do $$ begin execute format('grant temporary on database %I to pharmaflow_app', current_database()); end $$`)
		do(`reset role`)
		screen, _ := tried(t, "migrate", address)
		for _, want := range []string{"ถอนสิทธิ์สร้างของชั่วคราวของบัญชี pharmaflow_app ไม่สำเร็จ", "PF_OWNER_DATABASE_URL", "TEMPORARY", "ต้องไม่อยู่ในกลุ่มของบัญชีอื่น"} {
			if !strings.Contains(screen, want) {
				t.Errorf("%s is not in %s", want, screen)
			}
		}
	})
	t.Run("log/S19 the revoke itself fails", func(t *testing.T) {
		do(`do $$ begin execute format('revoke temporary on database %I from ` + giver + ` cascade', current_database()); end $$`)
		do(`do $$ begin execute format('grant temporary on database %I to pharmaflow_app with grant option', current_database()); end $$`)
		do(`set role pharmaflow_app`)
		do(`do $$ begin execute format('grant temporary on database %I to ` + giver + `', current_database()); end $$`)
		do(`reset role`)
		screen, _ := tried(t, "migrate", address)
		if !strings.Contains(screen, "ถอนสิทธิ์สร้างของชั่วคราวของบัญชี pharmaflow_app ไม่สำเร็จ (รหัส 2BP01)") {
			t.Error(screen)
		}
	})
	const advice = "TEMPORARY"
	t.Run("log/S19 the database can only be read", func(t *testing.T) {
		do(`do $$ begin execute format('revoke temporary on database %I from pharmaflow_app cascade', current_database()); end $$`)
		t.Setenv("PF_OWNER_DATABASE_URL", address)
		var screen bytes.Buffer
		if code := run(t.Context(), []string{"migrate"}, io.Discard, &screen); code != 0 { // so only the revoke is left to do
			t.Fatal(screen.String())
		}
		do(`do $$ begin execute format('alter database %I set default_transaction_read_only = on', current_database()); end $$`)
		defer do(`do $$ begin execute format('alter database %I set default_transaction_read_only = off', current_database()); end $$`)
		if got, _ := tried(t, "migrate", address); !strings.Contains(got, "cannot execute REVOKE in a read-only transaction") || strings.Contains(got, advice) {
			t.Error(got)
		}
	})
	t.Run("log/S19 the database is shut down", func(t *testing.T) {
		t.Setenv("PF_OWNER_DATABASE_URL", address)
		do(`begin`)
		do(`do $$ begin execute format('grant connect on database %I to ` + giver + `', current_database()); end $$`) // the revoke waits for this
		defer do(`rollback`)
		done := make(chan string, 1)
		go func() {
			var screen bytes.Buffer
			_ = run(t.Context(), []string{"migrate"}, io.Discard, &screen)
			done <- screen.String()
		}()
		for tries := 0; ; tries++ {
			select {
			case got := <-done:
				if !strings.Contains(got, "terminating connection due to administrator command") || strings.Contains(got, advice) {
					t.Error(got)
				}
				return
			case <-time.After(50 * time.Millisecond):
				do(`select pg_stat_clear_snapshot()`) // the first look counts for the whole transaction
				do(`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and query like '%close_database%' and wait_event_type = 'Lock'`)
			}
			if tries == 200 {
				t.Fatal("migrate does not wait")
			}
		}
	})
	t.Run("log/S19 the disk is full", func(t *testing.T) {
		pg := &pgconn.PgError{Code: "53100", Message: `could not extend file "global/1262": No space left on device`, Where: "SQL statement \"revoke\"\nPL/pgSQL function platform.close_database() line 3 at EXECUTE"}
		if got := explain(pg); !strings.Contains(got, pg.Message) || strings.Contains(got, advice) {
			t.Error(got)
		}
	})
	t.Run("log/S19 the account may not call it", func(t *testing.T) {
		if got := explain(&pgconn.PgError{Code: "42501", Message: "permission denied for function close_database"}); !strings.Contains(got, "TEMPORARY") {
			t.Error(got)
		}
	})
	t.Run("log/S19 no right to the database", func(t *testing.T) { // its own message may be shown, but does not help
		if got := explain(&pgconn.PgError{Code: "42501", Message: "permission denied for database shop", Where: "SQL statement \"revoke\"\nPL/pgSQL function platform.close_database() line 3 at EXECUTE"}); !strings.Contains(got, "TEMPORARY") {
			t.Error(got)
		}
	})
	t.Run("log/S19 a raise somewhere else", func(t *testing.T) {
		pg := &pgconn.PgError{Code: "P0001", Message: customer, Routine: "exec_stmt_raise", Where: "PL/pgSQL function stock.close_database() line 5 at RAISE"}
		if got := explain(pg); strings.Contains(got, "TEMPORARY") || strings.Contains(got, customer) {
			t.Error(got)
		}
	})
}

func TestServerThatCannotCloseItsPort(t *testing.T) {
	t.Run("log/S21 every request is finished, and something else is wrong", func(t *testing.T) {
		dir := t.TempDir()
		t.Setenv("PF_LOG_DIR", dir)
		_ = serve(t.Context(), func(ctx context.Context) error { stopped(ctx, net.ErrClosed); return nil })
		if text := read(t, dir); !strings.Contains(text, "every request was finished") || !strings.Contains(text, "the server could not close its port") || strings.Contains(text, "was not finished") {
			t.Error(text)
		}
	})
}

func TestPatience(t *testing.T) {
	t.Run("log/S21 longer than Fiber keeps a connection without a request, shorter than Docker waits", func(t *testing.T) {
		if patience <= 6*time.Second || patience > 8*time.Second {
			t.Error(patience)
		}
	})
}

// send opens a connection, writes the text and leaves it open.
func send(t *testing.T, listen, text string) net.Conn {
	t.Helper()
	conn, err := net.Dial("tcp", listen)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	_ = conn.SetDeadline(time.Now().Add(time.Minute)) // no test waits for ever for an answer
	if _, err := io.WriteString(conn, text); err != nil {
		t.Fatal(err)
	}
	return conn
}

func TestServerThatStops(t *testing.T) {
	address, do, _ := prepared(t)
	t.Setenv("PF_OWNER_DATABASE_URL", address)
	if code := run(t.Context(), []string{"migrate"}, io.Discard, io.Discard); code != 0 {
		t.Fatal("migrate failed")
	}
	at, err := pgx.ParseConfig(address)
	if err != nil {
		t.Fatal("the address cannot be read")
	}
	t.Setenv("PF_DATABASE_URL", asServer(t, at.Database))
	old := patience
	defer func() { patience = old }()

	const finished, busy = "every request was finished when the server stopped", "a request was not finished when the server stopped"
	const begun = "GET /api/health HTTP/1.1\r\nHost: shop\r\n" // the empty line that ends it is not there
	for _, c := range []struct {
		name, want, not string
		patience        time.Duration
		before          func(t *testing.T, listen string, ask func() (int, error))
	}{
		{"every request is finished", finished, busy, 500 * time.Millisecond, func(*testing.T, string, func() (int, error)) {}},
		{"a request is still running", busy, finished, 500 * time.Millisecond, func(t *testing.T, _ string, ask func() (int, error)) {
			do("begin")
			do("lock table pg_catalog.pg_proc in access exclusive mode")
			t.Cleanup(func() { do("rollback") })
			// A new connection has to read that table, so the question of the page waits. The pool looks
			// whether a connection is still there when it was not used for a second.
			do("select pg_terminate_backend(pid) from pg_stat_activity where usename = 'pharmaflow_app' and datname = current_database()")
			time.Sleep(1100 * time.Millisecond)
			go func() { _, _ = ask() }()
		}},
		// The server closes this one 5 seconds after it came, so it needs the real time.
		{"half a header is the first of a connection", finished, busy, old, func(t *testing.T, listen string, _ func() (int, error)) {
			send(t, listen, begun)
		}},
		{"half a header after an answer", busy, finished, 500 * time.Millisecond, func(t *testing.T, listen string, _ func() (int, error)) {
			conn := send(t, listen, begun+"\r\n")
			answer, err := http.ReadResponse(bufio.NewReader(conn), nil)
			if err != nil || answer.StatusCode != http.StatusOK {
				t.Fatal("no answer: ", err)
			}
			_, _ = io.Copy(io.Discard, answer.Body)
			_ = answer.Body.Close()
			if _, err := io.WriteString(conn, begun); err != nil {
				t.Fatal(err)
			}
		}},
	} {
		t.Run("log/S21 "+c.name, func(t *testing.T) {
			patience = c.patience
			dir := t.TempDir()
			t.Setenv("PF_LOG_DIR", dir)
			l, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			listen := l.Addr().String()
			_ = l.Close()
			t.Setenv("PF_LISTEN", listen)
			ctx, stop := context.WithCancel(t.Context())
			defer stop()
			ended := make(chan int, 1)
			go func() { ended <- run(ctx, []string{"serve"}, io.Discard, io.Discard) }()
			ask := func() (int, error) {
				answer, err := browser.Get("http://" + listen + "/api/health")
				if err != nil {
					return 0, err
				}
				return answer.StatusCode, answer.Body.Close()
			}
			for tries := 0; ; tries++ {
				if code, err := ask(); err == nil && code == http.StatusOK {
					break
				} else if tries == 100 {
					t.Fatal("the server does not start: ", code, err)
				}
				time.Sleep(50 * time.Millisecond)
			}
			c.before(t, listen, ask)
			time.Sleep(300 * time.Millisecond)
			stop()
			if code := soon.From(t, "the end of the server", ended); code != 0 {
				t.Error("exit code", code)
			}
			text := read(t, dir)
			if !strings.Contains(text, c.want) || strings.Contains(text, c.not) || !strings.Contains(text, `"server stopped"`) {
				t.Error(text)
			}
		})
	}
}
