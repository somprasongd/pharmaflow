package app

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/lan"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/store"
)

func TestOtherCountersOverHTTPS(t *testing.T) {
	a, _ := newApp(t, store.SQLite) // the network rules are the same for both engines
	must(t, claim(ctx, a.db.Load()))
	tc, ca, err := lan.Certs(t.TempDir(), "localhost")
	must(t, err)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	must(t, err)
	a.lan.Store(&lanState{ca: ca})
	a.conf.LanHost, a.conf.LanPort, a.conf.HelperToken = "localhost", ln.Addr().(*net.TCPAddr).Port, "server-helper-token"
	s := a.routes()
	go s.Listener(tls.NewListener(ln, tc), fiber.ListenConfig{DisableStartupMessage: true})
	t.Cleanup(func() { s.Shutdown() })
	pool := x509.NewCertPool()
	pool.AddCert(ca)
	client := http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool}}}
	post := func(path, origin, body string) (int, string) {
		r, _ := http.NewRequest("POST", a.lanOrigin()+path, strings.NewReader(body))
		r.Header.Set("Origin", origin)
		r.Header.Set("Content-Type", "application/json")
		res, err := client.Do(r)
		must(t, err)
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(b)
	}
	for _, p := range []string{"/api/backup", "/api/restore", "/api/switch", "/api/claim", "/api/join-code", "/API/backup", "/api/backup/"} {
		if c, b := post(p, a.lanOrigin(), "{}"); c == 200 {
			t.Fatal("a counter may not do owner work: ", p, b)
		}
	}
	if c, _ := post("/api/enroll", a.lanOrigin(), "{}"); c != 403 {
		t.Fatal("enrolled without a code:", c)
	}
	a.joinSecret, a.joinUntil = "ABCDEFGH", farFuture
	if c, _ := post("/api/enroll", "https://example.com", `{"join":"ABCDEFGH"}`); c != 403 {
		t.Fatal("another web site was accepted:", c)
	}
	c, b := post("/api/enroll", a.lanOrigin(), `{"join":"ABCDEFGH"}`)
	if c != 200 || strings.Contains(b, "server-helper-token") {
		t.Fatal(c, b)
	}
	var d struct{ DeviceID, Code string }
	must(t, json.Unmarshal([]byte(b), &d))
	a.joinSecret = ""
	if c, b := post("/api/enroll", a.lanOrigin(), `{"deviceId":"`+d.DeviceID+`","deviceCode":"`+d.Code+`"}`); c != 200 || !strings.Contains(b, d.Code) {
		t.Fatal("a known machine must not need a new code:", c, b)
	}
	a.joinSecret = "ABCDEFGH"
	for range 10 {
		post("/api/enroll", a.lanOrigin(), `{"join":"WRONGONE"}`)
	}
	if c, _ := post("/api/enroll", a.lanOrigin(), `{"join":"ABCDEFGH"}`); c != 403 {
		t.Fatal("codes can be guessed without limit")
	}
}

var farFuture = time.Now().AddDate(1, 0, 0)
