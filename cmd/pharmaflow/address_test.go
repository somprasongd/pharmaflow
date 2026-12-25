package main

import (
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
		{"@ in the name of an option", "postgres://" + who + ":" + left + "@" + at + "/shop?" + right + "@user=x", errAt},
		{"? in the password", "postgres://" + who + ":" + left + "?" + right + "@" + at + "/shop", errAt},
		{"@ in the account as an option", "postgres://db.invalid?user=" + who + "@" + at, errAt},
		{"a password with a space", "host=127.0.0.1 port=" + port + " user=" + who + " password = " + left + " " + right + " dbname=shop", errForm},
		{"PASSWORD=", "host=127.0.0.1 port=" + port + " user=" + who + " PASSWORD=" + left + " dbname=shop", errName},
		{"PGPASSWORD=", "host=127.0.0.1 port=" + port + " user=" + who + " PGPASSWORD=" + left + " dbname=shop", errName},
		{"Password in a URL", "postgres://" + who + "@" + at + "/shop?Password=" + left, errName},
		{"a password that ends in a backslash", "user=" + who + " password=" + left + `\ host=db.invalid port=` + port, errForm},
		{"no password", "user=" + who + " password= host=db.invalid port=" + port, errForm},
		{"a backslash before the port", "host=127.0.0.1 user=" + who + " password=" + left + `\ port=1`, errForm},
		{"another scheme", "postgre://" + who + ":" + left + "@" + at + "/shop", errForm},
		{"another scheme with an option", "postgre://" + who + ":" + left + "@" + at + "/shop?sslmode=disable", errForm},
		{"a space before it", " postgres://" + who + ":" + left + "@" + at + "/shop?sslmode=disable", errForm},
		{"a quotation mark before it", `"postgres://` + who + ":" + left + "@" + at + `/shop?sslmode=disable"`, errForm},
		{"the name of the setting before it", "PF_DATABASE_URL=postgres://" + who + ":" + left + "@" + at + "/shop?sslmode=disable", errName},
		{"pw=", "host=127.0.0.1 port=" + port + " user=" + who + " pw=" + left + " sslmode=disable", errName},
		{"passwrd=", "host=127.0.0.1 port=" + port + " user=" + who + " passwrd=" + left, errName},
		{"passwort=", "host=127.0.0.1 port=" + port + " user=" + who + " passwort=" + left, errName},
		{"pasword= in a URL", "postgres://" + who + "@" + at + "/shop?pasword=" + left, errName},
		{"passwor= in a URL", "postgres://" + who + "@" + at + "/shop?passwor=" + left, errName},
		{"a part of the password as an option", "host=127.0.0.1 port=" + port + " user=" + who + " password=" + left + " " + right + "=x", errName},
		{"an option that PostgreSQL knows and we do not", "postgres://" + who + ":" + left + "@" + at + "/shop?work_mem=1MB", errName},
		{"ssl=false", "postgres://" + who + ":" + left + "@" + at + "/shop?ssl=false", errName},
		{"hostaddr", "hostaddr=127.0.0.1 port=" + port + " user=" + who + " password=" + left, errName},
		{"a space in the password", "postgres://" + who + ":" + left + " " + right + "@" + at + "/shop", errForm},
		{"only words", who + " " + left, errForm},
		{"a port that is a word", "postgres://" + who + ":" + left + "@127.0.0.1:" + right + "/shop", errPort},
		{"a port that is too high", "postgres://" + who + ":" + left + "@127.0.0.1:99999/shop", errPort},
		{"a port that is a word, without URL", "host=127.0.0.1 port=" + right + " user=" + who + " password=" + left, errPort},
		{"a bad option", "postgres://" + who + ":" + left + "@" + at + "/shop?sslmode=" + right, errOption},
		{"a bad option of the pool", "postgres://" + who + ":" + left + "@" + at + "/shop?pool_max_conns=" + right, errOption},
		{"a file that is not there", "postgres://" + who + ":" + left + "@" + at + "/shop?sslrootcert=/no/" + right, errOption},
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
			screen, logged := tried(t, command, "postgres://"+who+":"+left+"@127.0.0.1:"+port+"/shop")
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
		{"password = x", "host=127.0.0.1 port=%s dbname=shop user=" + who + " password = " + left, " · เครื่อง 127.0.0.1:%s · ฐาน shop"},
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
	for command := range commands {
		t.Run("log/S16 "+command, func(t *testing.T) {
			port, _ := answering(t, refusing("28P01", `password authentication failed for user "`+who+`"`))
			screen, _ := tried(t, command, "postgres://"+who+":"+left+"@127.0.0.1:"+quiet+",127.0.0.1:"+port+"/shop?connect_timeout=1&sslmode=disable")
			if !strings.Contains(screen, errLogin.Error()+" (รหัส 28P01)") || strings.Contains(screen, errLate.Error()) {
				t.Error(screen)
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
	}{{"PGSSLMODE", errOption}, {"PGSSLROOTCERT", errOption}, {"PGCONNECT_TIMEOUT", errOption}, {"PGPORT", errPort}} {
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
	t.Run("log/S16 a service file is looked at too", func(t *testing.T) {
		file := t.TempDir() + "/service"
		if err := os.WriteFile(file, []byte("[shop]\nhost=127.0.0.1\npasword="+left+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, why, _ := inspect("service=shop servicefile=" + file); !errors.Is(why, errName) {
			t.Error(why)
		}
	})
}

// What a shop may need works in both forms.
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
			if _, why, _ := inspect("host=127.0.0.1 dbname=shop " + option); why != nil && option != "ssl=true" { // the driver knows that one in a URL only
				t.Error(why)
			}
		})
	}
	t.Run("log/S16 a password may hold :// and @", func(t *testing.T) {
		for _, address := range []string{"host=127.0.0.1 password=" + left + "://" + right, "postgres://127.0.0.1/shop?user=" + who + "@" + left + "&password=" + left + "@" + right} {
			if _, why, _ := inspect(address); why != nil {
				t.Error(why)
			}
		}
	})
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
		{"without URL", "host=db.local port=5433 dbname=shop user=" + who + " password = " + left, "db.local:5433", "shop"},
		{"without a password", "host=db.local port=5433 dbname=shop user=" + who, "db.local:5433", "shop"},

		{"no account, so the host may be it", "postgres://" + who + ":5433/" + left, "", ""},
		{"two hosts", "postgres://" + who + ":" + left + "@" + right + "/" + right + "?host=db.local&dbname=shop", "", ""},
		{"@ in an option", "postgres://db.local/shop?user=" + who + "@" + left, "", ""},
		{"what follows a password", "host=db.local port=5433 user=" + who + " password=" + left + " dbname=" + right, "db.local:5433", ""},
		{"a host that follows a password", "user=" + who + " password=" + left + " host=" + right + " port=5433", "", ""},
		{"a password in an option", "postgres://db.local:5433/shop?user=" + who + "&password=" + left + "&dbname=" + right, "", ""},
		{"a host in the account", "host=db.local port=5433 dbname=shop user=" + who + " host=" + left + " password=" + right, "", ""},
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
	if !strings.HasPrefix(address, "postgres://") && !strings.HasPrefix(address, "postgresql://") {
		return address + " user=pharmaflow_app password=dev"
	}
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
	patience = 500 * time.Millisecond
	defer func() { patience = old }()

	const finished, busy = "every request was finished when the server stopped", "a request was not finished when the server stopped"
	for _, c := range []struct {
		name, want, not string
		busy            bool
	}{
		{"log/S21 every request is finished", finished, busy, false},
		{"log/S21 a request is still running", busy, finished, true},
	} {
		t.Run(c.name, func(t *testing.T) {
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
			if c.busy {
				do("begin")
				do("lock table pg_catalog.pg_proc in access exclusive mode")
				defer do("rollback")
				// A new connection has to read that table, so the question of the page waits. The pool looks
				// whether a connection is still there when it was not used for a second.
				do("select pg_terminate_backend(pid) from pg_stat_activity where usename = 'pharmaflow_app' and datname = current_database()")
				time.Sleep(1100 * time.Millisecond)
				go func() { _, _ = ask() }()
				time.Sleep(300 * time.Millisecond)
			}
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
