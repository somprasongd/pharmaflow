package dbaddress

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The account and the two halves of the password of no database at all. The addresses that are refused are
// tested with the program itself, in cmd/pharmaflow, as nobody may be asked.
const who, left, right, setting = "madeupwho", "madeupleft", "madeupright", "PF_DATABASE_URL"

func TestFormat(t *testing.T) {
	for _, char := range `%@/:#?=& ` {
		t.Run(fmt.Sprintf("log/S16 the screen tells how to write %q", char), func(t *testing.T) {
			if !strings.Contains(Format, fmt.Sprintf("เป็น %%%02X", char)) {
				t.Error(Format)
			}
		})
	}
}

// What a shop may need.
func TestOptionsThatAreKnown(t *testing.T) {
	for _, option := range []string{
		"sslmode=require", "connect_timeout=5", "target_session_attrs=read-write", "channel_binding=prefer", "require_auth=scram-sha-256",
		"pool_max_conns=4", "pool_min_conns=1", "pool_max_conn_idle_time=5m", "default_query_exec_mode=exec", "statement_cache_capacity=0",
		"application_name=pharmaflow", "timezone=Asia/Bangkok", "options=-csearch_path%3Dpublic", "ssl=true",
	} {
		t.Run("log/S16 "+option, func(t *testing.T) {
			if _, why := Check(setting, "postgres://"+who+":"+left+"@127.0.0.1/shop?"+option); why != nil {
				t.Error(why)
			}
		})
	}
	for name, address := range map[string]string{
		"nothing after the ?":             "postgres://" + who + ":" + left + "@127.0.0.1/shop?",
		"no password":                     "postgres://" + who + "@127.0.0.1/shop",
		"letters that are not English":    "postgres://" + who + ":" + left + "รหัส@127.0.0.1/shop",
		"every sign that a name may have": "postgres://Ab_c-9.d:" + left + "@127.0.0.1/Ab_c-9.d",
		"no database":                     "postgres://" + who + "@127.0.0.1",
	} {
		t.Run("log/S16 "+name, func(t *testing.T) {
			if _, why := Check(setting, address); why != nil {
				t.Error(why)
			}
		})
	}
}

func TestPlace(t *testing.T) {
	t.Setenv("PGHOST", "db.local") // what is not in the address comes from here
	t.Setenv("PGPORT", "5433")
	secret := who + ":" + left
	for _, c := range []struct{ name, address, hosts, database string }{
		{"a URL", "postgres://" + secret + "@db.local:5433/shop", "db.local:5433", "shop"},
		{"more than one host", "postgresql://" + secret + "@db.local,127.0.0.1:5433/shop", "db.local:5432, 127.0.0.1:5433", "shop"},
		{"_ in the host", "postgres://" + secret + "@pharma_db:5433/shop", "pharma_db:5433", "shop"},
		{"IPv6", "postgres://" + secret + "@[::1]:5433/shop", "[::1]:5433", "shop"},
		{"a socket", "postgres://" + secret + "@%2Frun%2Fpostgresql:5432/shop", "/run/postgresql:5432", "shop"},
		{"# in the password", "postgres://" + secret + "#" + right + "@db.local:5433/shop", "db.local:5433", "shop"},
		{": in the password", "postgres://" + secret + ":" + right + "@db.local:5433/shop", "db.local:5433", "shop"},

		{"no host", "postgres://" + secret + "@/shop", "db.local:5433", "shop"},
	} {
		t.Run("log/S16 "+c.name, func(t *testing.T) {
			at, why := Check(setting, c.address)
			if why != nil || at.Hosts != c.hosts || at.Database != c.database {
				t.Errorf("%q, %q, %v", at.Hosts, at.Database, why)
			}
		})
	}
}

// The driver knows these, and they are not names that somebody is asked for.
func TestHostsThatAreNotShown(t *testing.T) {
	for _, host := range []string{"[fe80::1%25lo0]", "%2Frun%2Fa+b", "db.local,%2Frun%2Fa+b", "%2Frun%2Fpg%5B1%5D", "%2Frun%2F%5B"} {
		t.Run("log/S24 "+host, func(t *testing.T) {
			at, why := Check(setting, "postgres://"+who+":"+left+"@"+host+":5432/shop")
			if why != nil || at.Hosts != "" || at.Count != strings.Count(host, ",")+1 {
				t.Error(at, why)
			}
		})
	}
}

func TestCharactersOfAHost(t *testing.T) {
	for _, char := range "!\"#$%&'()*+;<=>?@[\\]^`{|}~ร\u00e9 " {
		want := ErrHost
		if strings.ContainsRune("[]", char) {
			want = ErrBrackets
		}
		t.Run(fmt.Sprintf("log/S24 %q", char), func(t *testing.T) {
			if _, why := Check(setting, "postgres://"+who+":"+left+"@db"+strings.ReplaceAll(url.QueryEscape(string(char)), "+", "%20")+"x.local/shop"); !errors.Is(why, want) {
				t.Error(why)
			}
			t.Setenv("PGHOST", "db"+string(char)+"x")
			if _, why := Check(setting, "postgres://"+who+":"+left+"@/shop"); !errors.Is(why, ErrHost) {
				t.Error(why)
			}
		})
	}
	for _, host := range []string{"db", "DB-1.shop_a.local.", "xn--42c.example", "10.0.0.2", "[2001:db8::1]"} {
		t.Run("log/S24 "+host, func(t *testing.T) {
			if _, why := Check(setting, "postgres://"+who+":"+left+"@"+host+"/shop"); why != nil {
				t.Error(why)
			}
		})
	}
}

func TestTimeForAHost(t *testing.T) {
	at := "postgres://" + who + ":" + left + "@a/shop"
	file := filepath.Join(t.TempDir(), "service")
	for seconds, want := range map[string]error{
		"9223372036": nil, "9223372037": ErrOption, "18446744074": ErrOption, "36893488148": ErrOption, "36028797018963968": ErrOption, "9223372036854775808": ErrOption,
	} {
		check := func(t *testing.T, address string) {
			t.Helper()
			if got, why := Check(setting, address); !errors.Is(why, want) || want == nil && got.Wait != 9223372036*time.Second {
				t.Error(got.Wait, why)
			}
		}
		t.Run("log/S25 in the address "+seconds, func(t *testing.T) {
			check(t, at+"?connect_timeout="+seconds)
			check(t, at+"?connect%5Ftimeout=%3"+seconds[:1]+seconds[1:])
		})
		t.Run("log/S25 of the machine "+seconds, func(t *testing.T) {
			t.Setenv("PGCONNECT_TIMEOUT", seconds)
			check(t, at)
			if got, why := Check(setting, at+"?connect_timeout=5"); why != nil || got.Wait != 5*time.Second {
				t.Error("the address wins: ", got.Wait, why)
			}
		})
		t.Run("log/S25 in the file of PGSERVICE "+seconds, func(t *testing.T) {
			if err := os.WriteFile(file, []byte("[shop]\nconnect_timeout="+seconds+"\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			t.Setenv("PGSERVICEFILE", file)
			t.Setenv("PGSERVICE", "shop")
			t.Setenv("PGCONNECT_TIMEOUT", "5")
			check(t, at)
		})
	}
	for more, want := range map[string]time.Duration{"": 0, "?connect_timeout=0": 0, "?connect_timeout=30": 30 * time.Second} {
		t.Run("log/S25 "+more, func(t *testing.T) {
			at, why := Check(setting, "postgres://"+who+":"+left+"@a,b,a/shop"+more)
			if why != nil || at.Wait != want || at.Count != 2 {
				t.Error(at, why)
			}
		})
	}
}
