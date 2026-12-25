package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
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
	if code := run(t.Context(), []string{command}, &stdout, &stderr); code != 1 || stdout.Len() > 0 {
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
		{"@ in the password", "postgres://" + who + ":" + left + "@" + right + "@" + at + "/shop", errAt},
		{"/ in the password", "postgres://" + who + ":" + left + "/" + right + "@" + at + "/shop", errAt},
		{"/ in a password that begins as a number", "postgres://" + who + ":12/" + right + "@" + at + "/shop", errAt},
		{"% in the password", "postgres://" + who + ":" + left + "%" + right + "@" + at + "/shop", errForm},
		{"@ in the account", "postgres://" + who + "@" + left + ":" + right + "@" + at + "/shop", errAt},
		// A part of the password names the host here, and it would have been asked.
		{"@ and ? and = in the password", "postgres://" + who + ":" + left + "@" + at + "?wo=" + right + "@db.invalid/shop", errAt},
		{"@ and / and ? and = in the password", "postgres://" + who + ":" + left + "@" + at + "/" + right + "?wo=" + right + "@db.invalid/shop", errAt},
		{"/ and ? and = in the password", "postgres://" + at + "/" + left + "?wo=" + right + "@db.invalid/shop", errAt},
		{"@ and a known option in the password", "postgres://" + who + ":" + left + "@" + at + "?options=" + right + "@db.invalid/shop", errAt},
		{"@ and an option without = in the password", "postgres://" + who + ":" + left + "@" + at + "?" + right + "@db.invalid/shop", errAt},
		{"/ and ?user= in the password", "postgres://" + at + "/" + left + "?user=" + right + "@db.invalid/shop", errAt},
		{"@ and ?user= in the password", "postgres://" + who + ":" + left + "@" + at + "/x?user=" + right + "@db.invalid/shop", errAt},
		{"@ and ?password= in the password", "postgres://" + who + ":" + left + "@" + at + "/x?password=" + right + "@db.invalid/shop", errAt},
		{"@ in the name of an option", good + "?" + right + "@user=x", errAt},
		{"@ in the password as an option", "postgres://" + at + "/shop?user=" + who + "&password=" + left + "@" + right, errAt},
		{"? in the password", "postgres://" + who + ":" + left + "?" + right + "@" + at + "/shop", errAt},
		{"@ in the account as an option", "postgres://db.invalid?user=" + who + "@" + at, errAt},

		{"another scheme", "postgre://" + who + ":" + left + "@" + at + "/shop", errScheme},
		{"another scheme with an option", "postgre://" + who + ":" + left + "@" + at + "/shop?sslmode=disable", errScheme},
		{"capital letters", "Postgres://" + who + ":" + left + "@" + at + "/shop", errScheme},
		{"a space before it", " " + good, errScheme},
		{"a quotation mark before it", `"` + good + `"`, errScheme},
		{"the name of the setting before it", "PF_DATABASE_URL=" + good + "?sslmode=disable", errScheme},
		{"only words", who + " " + left, errScheme},
		{"the other form", words + "user=" + who + " password=" + left + " dbname=shop", errScheme},
		{"the other form with quotation marks", words + "user=" + who + " password='" + left + "' dbname=shop", errScheme},
		{"the other form with a URL in it", words + "user=" + who + " password=postgres://" + left, errScheme},
		{"the other form, a space in the password", words + "user=" + who + " password = " + left + " " + right + " dbname=shop", errScheme},
		{"the other form, PASSWORD=", words + "user=" + who + " PASSWORD=" + left + " dbname=shop", errScheme},
		{"the other form, no account", words + "user= password=" + left + " dbname=shop", errScheme},
		{"the other form, an account that ends in a backslash", words + "user=" + who + `\ password=` + left + " dbname=shop", errScheme},
		{"the other form, no name of the program", words + "application_name= sslmode=verify-full user=" + who + " password=" + left, errScheme},
		{"the other form, no name of the program before the password", words + "user=" + who + " application_name= password=" + left, errScheme},
		{"the other form, no database before the account", words + "dbname= user=" + who + " password=" + left, errScheme},
		{"the other form, no database before the password", words + "user=" + who + " dbname= password=" + left, errScheme},
		{"the other form, no host", "user=" + who + " host= password=" + left, errScheme},
		{"the other form, no password", "user=" + who + " password= host=db.invalid port=" + port, errScheme},
		{"the other form, a host in the password", "host=db.invalid port=" + port + " user=" + who + " password=" + left + " host=127.0.0.1", errScheme},

		{"a space in the password", "postgres://" + who + ":" + left + " " + right + "@" + at + "/shop", errBlank},
		{"a space at the end", good + " ", errBlank},
		{"a new line at the end", good + "\n", errBlank},
		{"a new line of Windows at the end", good + "?sslmode=disable\r\n", errBlank},
		{"a tab in an option", good + "?sslmode=\tdisable", errBlank},
		{"a character that does nothing", good + "\x7f", errBlank},
		{"a space that does not break", good + "\u00a0", errBlank},
		{"a space without width", good + "\u200b", errBlank},

		{"an option twice", good + "?sslmode=disable&sslmode=disable", errTwice},
		{"an option twice, once in code", good + "?sslmode=disable&%73slmode=disable", errTwice},
		{"both names of the database", "postgres://" + who + ":" + left + "@" + at + "?dbname=shop&database=shop", errTwice},
		{"both names of TLS", good + "?sslmode=verify-full&ssl=true", errTwice},
		{"the host twice", "postgres://" + who + ":" + left + "@db.invalid/shop?host=127.0.0.1&port=" + port, errTwice},
		{"the first of two hosts twice", "postgres://" + who + ":" + left + "@db.invalid,/shop?host=127.0.0.1", errTwice},
		{"the second of two hosts twice", "postgres://" + who + ":" + left + "@,db.invalid/shop?host=127.0.0.1", errTwice},
		{"the port of the first of two hosts twice", "postgres://" + who + ":" + left + "@127.0.0.1:1,127.0.0.1/shop?port=" + port, errTwice},
		{"the port twice", good + "?port=" + port, errTwice},
		{"the port twice, after IPv6", "postgres://" + who + ":" + left + "@[::1]:1/shop?port=" + port, errTwice},
		{"the port twice, without a host", "postgres://" + who + ":" + left + "@:1/shop?host=127.0.0.1&port=" + port, errTwice},
		{"the account twice", good + "?user=" + right, errTwice},
		{"the password twice", good + "?password=" + right, errTwice},
		{"the password twice, once in code", good + "?pass%77ord=" + right, errTwice},

		{"a host after the password", "postgres://db.invalid/shop?user=" + who + "&password=" + left + "&host=127.0.0.1&port=" + port, errLast},
		{"a known option after the password", "postgres://" + at + "/shop?user=" + who + "&password=" + left + "&application_name=" + right, errLast},
		{"& at the end of the password", "postgres://" + at + "/shop?user=" + who + "&password=" + left + "&", errLast},
		{"a known option after the password in code", "postgres://" + at + "/shop?user=" + who + "&pass%77ord=" + left + "&options=" + right, errLast},
		{"a known option after the password of a key", good + "?sslpassword=" + right + "&application_name=" + right, errLast},

		{"the database twice", good + "?dbname=" + right, errTwice},
		{"the database twice, by its other name", good + "?database=" + right, errTwice},

		{"an account without a value", "postgres://" + at + "/shop?user=&password=" + left, errEmpty},
		{"a password without a value", "postgres://" + at + "/shop?user=" + who + "&password=", errEmpty},
		{"a host without a value", "postgres://" + who + ":" + left + "@/shop?host=", errEmpty},
		{"an option without a value", good + "?application_name=&sslmode=disable", errEmpty},
		{"an option without =", good + "?" + right, errForm},

		{"Password=", "postgres://" + who + "@" + at + "/shop?Password=" + left, errName},
		{"PGPASSWORD=", "postgres://" + who + "@" + at + "/shop?PGPASSWORD=" + left, errName},
		{"pw=", "postgres://" + who + "@" + at + "/shop?pw=" + left, errName},
		{"pasword=", "postgres://" + who + "@" + at + "/shop?pasword=" + left, errName},
		{"passwor=", "postgres://" + who + "@" + at + "/shop?passwor=" + left, errName},
		{"a part of the account as an option", "postgres://" + at + "/shop?user=" + who + "&" + right + "=x&password=" + left, errName},
		{"an option that PostgreSQL knows and we do not", good + "?work_mem=1MB", errName},
		{"ssl=false", good + "?ssl=false", errName},
		{"hostaddr", "postgres://" + who + ":" + left + "@/shop?hostaddr=127.0.0.1", errName},

		{"a port that is a word", "postgres://" + who + ":" + left + "@127.0.0.1:" + right + "/shop", errPort},
		{"a port that is too high", "postgres://" + who + ":" + left + "@127.0.0.1:99999/shop", errPort},
		{"more ports than hosts", "postgres://" + who + ":" + left + "@127.0.0.1/shop?port=" + port + ",2", errCount},
		{"a bad option", good + "?sslmode=" + right, errOption},
		{"a bad option of the pool", good + "?pool_max_conns=" + right, errOption},
		{"a file that is not there", good + "?sslrootcert=/no/" + right, errOption},
	} {
		for command, setting := range commands {
			t.Run("log/S16 "+command+" "+c.name, func(t *testing.T) {
				screen, logged := tried(t, command, c.address)
				if want := "ผิดพลาด: ที่อยู่ฐานข้อมูลใน " + setting + " ใช้ไม่ได้: " + c.why.Error() + format + "\n"; screen != want {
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
		{"something else", "", "", refusing("XX000", who), errTalk, "XX000"},
	} {
		for command, setting := range commands {
			t.Run("log/S16 "+command+" "+c.name, func(t *testing.T) {
				port, _ := answering(t, c.answer)
				host := c.host
				if host == "" {
					host = "127.0.0.1:" + port
				}
				screen, logged := tried(t, command, "postgres://"+who+":"+left+"%40"+right+"@"+host+"/shop"+c.more)
				for _, want := range []string{"เข้าฐานข้อมูลที่ตั้งใน " + setting + " ไม่ได้", c.why.Error(), " · เครื่อง " + host + " · ฐาน shop", format} {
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
			if want := "ผิดพลาด: เข้าฐานข้อมูลที่ตั้งใน " + setting + " ไม่ได้ (failed to connect): " + errLate.Error() + " · เครื่อง 127.0.0.1:" + port + " · ฐาน shop" + format + "\n"; screen != want {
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
				want := "ผิดพลาด: เข้าฐานข้อมูลที่ตั้งใน " + setting + " ไม่ได้ (failed to connect): " + errLogin.Error() + " (รหัส 28P01)" + strings.ReplaceAll(c.place, "%s", port) + format + "\n"
				if screen != want || calls.Load() == 0 {
					t.Errorf("got %s, want %s, %d calls", screen, want, calls.Load())
				}
			})
		}
	}
}

func TestFormat(t *testing.T) {
	for _, char := range `%@/:#? ` {
		t.Run(fmt.Sprintf("log/S16 the screen tells how to write %q", char), func(t *testing.T) {
			if !strings.Contains(format, fmt.Sprintf("เป็น %%%02X", char)) {
				t.Error(format)
			}
		})
	}
}

func TestOneHostAnswersAndOneDoesNot(t *testing.T) {
	quiet, _ := answering(t, func(conn net.Conn) { _, _ = io.Copy(io.Discard, conn) })
	no, _ := answering(t, refusing("28P01", `password authentication failed for user "`+who+`"`))
	for _, c := range []struct {
		name, hosts string
		why         error
	}{
		{"it may not enter the second", "127.0.0.1:" + quiet + ",127.0.0.1:" + no, errLogin},
		{"the second is closed", "127.0.0.1:" + quiet + ",127.0.0.1:1", errNoAnswer},
		{"the first is closed", "127.0.0.1:1,127.0.0.1:" + quiet, errNoAnswer},
	} {
		for command := range commands {
			t.Run("log/S16 "+command+" "+c.name, func(t *testing.T) {
				screen, _ := tried(t, command, "postgres://"+who+":"+left+"@"+c.hosts+"/shop?connect_timeout=1&sslmode=disable")
				if !strings.Contains(screen, c.why.Error()) || strings.Contains(screen, errLate.Error()) {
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
			if got := reason(fmt.Errorf("ValidateConnect failed: %w", err)); !errors.Is(got, errKind) {
				t.Error(got)
			}
		})
	}
}

func TestHostThatIsNotFound(t *testing.T) {
	t.Run("log/S16 no such host", func(t *testing.T) { // without asking the network
		err := fmt.Errorf("lookup: %w", &net.DNSError{Err: "no such host", Name: left, IsNotFound: true})
		got := explain(&refused{setting: "PF_DATABASE_URL", at: place{hosts: "db.local:5433"}, why: reason(err), cause: err, tried: true})
		if !strings.Contains(got, errNoHost.Error()+" · เครื่อง db.local:5433") || strings.Contains(got, left) {
			t.Error(got)
		}
	})
}

func TestHostThatDoesNotEvenRefuse(t *testing.T) {
	t.Run("log/S16 it is late, and not a refusal", func(t *testing.T) {
		if got := reason(fmt.Errorf("dial error: %w", &net.OpError{Op: "dial", Err: os.ErrDeadlineExceeded})); !errors.Is(got, errLate) {
			t.Error(got)
		}
	})
	t.Run("log/S16 a connection that breaks later is not a refusal", func(t *testing.T) {
		if got := reason(fmt.Errorf("receive message failed: %w", &net.OpError{Op: "read", Err: errors.New("connection reset by peer")})); !errors.Is(got, errTalk) {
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
	}{{"PGSSLMODE", errOption}, {"PGSSLROOTCERT", errOption}, {"PGCONNECT_TIMEOUT", errOption}, {"PGPORT", errPort}, {"PGTARGETSESSIONATTRS", errOption}} {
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
		if _, why, _ := inspect("postgres://" + who + "@127.0.0.1:1/shop"); why != nil {
			t.Error(why)
		}
	})
	t.Run("log/S16 PGPORT with more ports than hosts", func(t *testing.T) {
		_, calls := answering(t, func(net.Conn) {})
		t.Setenv("PGPORT", "1,2")
		screen, _ := tried(t, "serve", "postgres://"+who+":"+left+"@127.0.0.1/shop")
		if !strings.Contains(screen, errCount.Error()) || !strings.Contains(screen, "ตัวแปรของเครื่องที่ขึ้นต้นด้วย PG") || calls.Load() > 0 {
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
		if !strings.Contains(screen, errName.Error()) || !strings.Contains(screen, "ตัวแปรของเครื่องที่ขึ้นต้นด้วย PG") || calls.Load() > 0 {
			t.Error(screen)
		}
	})
}

// What a shop may need.
func TestOptionsThatAreKnown(t *testing.T) {
	answering(t, func(net.Conn) {})
	for _, option := range []string{
		"sslmode=require", "connect_timeout=5", "target_session_attrs=read-write", "channel_binding=prefer", "require_auth=scram-sha-256",
		"pool_max_conns=4", "pool_min_conns=1", "pool_max_conn_idle_time=5m", "default_query_exec_mode=exec", "statement_cache_capacity=0",
		"application_name=pharmaflow", "timezone=Asia/Bangkok", "options=-csearch_path%3Dpublic", "ssl=true",
	} {
		t.Run("log/S16 "+option, func(t *testing.T) {
			if _, why, _ := inspect("postgres://" + who + ":" + left + "@127.0.0.1/shop?" + option); why != nil {
				t.Error(why)
			}
		})
	}
	for name, address := range map[string]string{
		"everything as options":        "postgresql://?host=127.0.0.1&port=1&user=" + who + "&dbname=shop&password=" + left + "%40" + right,
		"the port as an option":        "postgres://" + who + ":" + left + "@127.0.0.1,127.0.0.1/shop?port=1",
		"the port as an option, IPv6":  "postgres://" + who + ":" + left + "@[::1]/shop?port=1",
		"nothing after the ?":          "postgres://" + who + ":" + left + "@127.0.0.1/shop?",
		"an empty password in front":   "postgres://" + who + ":@127.0.0.1/shop?password=" + left,
		"no database in front":         "postgres://" + who + ":" + left + "@127.0.0.1/?dbname=shop",
		"letters that are not English": "postgres://" + who + ":" + left + "รหัส@127.0.0.1/shop",
	} {
		t.Run("log/S16 "+name, func(t *testing.T) {
			if _, why, _ := inspect(address); why != nil {
				t.Error(why)
			}
		})
	}
}

func TestPlace(t *testing.T) {
	answering(t, func(net.Conn) {}) // what is not in the address comes from PGHOST and PGPORT
	secret := who + ":" + left
	for _, c := range []struct{ name, address, hosts, database string }{
		{"a URL", "postgres://" + secret + "@db.local:5433/shop", "db.local:5433", "shop"},
		{"more than one host", "postgresql://" + secret + "@db.local,127.0.0.1:5433/shop", "db.local:5432, 127.0.0.1:5433", "shop"},
		{"_ in the host", "postgres://" + secret + "@pharma_db:5433/shop", "pharma_db:5433", "shop"},
		{"IPv6", "postgres://" + secret + "@[::1]:5433/shop", "[::1]:5433", "shop"},
		{"a socket", "postgres:///shop?host=/run/postgresql&port=5432&user=" + who, "/run/postgresql:5432", "shop"},
		{"# in the password", "postgres://" + secret + "#" + right + "@db.local:5433/shop", "db.local:5433", "shop"},
		{": in the password", "postgres://" + secret + ":" + right + "@db.local:5433/shop", "db.local:5433", "shop"},
		{"an account as an option", "postgres://db.local:5433/shop?user=" + who, "db.local:5433", "shop"},
		{"a password as an option", "postgres://db.local:5433/shop?user=" + who + "&password=" + left, "db.local:5433", "shop"},

		{"no account, so the host may be it", "postgres://" + who + ":5433/" + left, "", ""},
		{"a host that does not look like one", "postgres://" + secret + "@db_" + right + "!/shop", "", "shop"},
		{"a database that does not look like one", "postgres://" + secret + "@db.local:5433/" + right + "%2F1", "db.local:5433", ""},
	} {
		t.Run("log/S16 "+c.name, func(t *testing.T) {
			at, why, _ := inspect(c.address)
			if why != nil || at.hosts != c.hosts || at.database != c.database {
				t.Errorf("%q, %q, %v", at.hosts, at.database, why)
			}
		})
	}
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
	address := addressOf(t, os.Getenv("PF_TEST_DATABASE_URL"), name)
	at, err := url.Parse(address)
	if err != nil {
		t.Fatal("PF_TEST_DATABASE_URL cannot be read")
	}
	more := at.Query()
	more.Del("user")
	more.Del("password")
	at.User, at.RawQuery = url.UserPassword("pharmaflow_app", "dev"), more.Encode()
	return at.String()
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
		for _, want := range []string{"ถอนสิทธิ์สร้างของชั่วคราวของบัญชี pharmaflow_app ไม่สำเร็จ", "PF_OWNER_DATABASE_URL", "TEMPORARY"} {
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
				answer, err := http.Get("http://" + listen + "/api/health")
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
			if code := <-ended; code != 0 {
				t.Error("exit code", code)
			}
			text := read(t, dir)
			if !strings.Contains(text, c.want) || strings.Contains(text, c.not) || !strings.Contains(text, `"server stopped"`) {
				t.Error(text)
			}
		})
	}
}
