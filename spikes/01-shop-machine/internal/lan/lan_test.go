package lan

import (
	"crypto/ecdsa"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"net"
	"net/http"
	"os"
	"testing"
	"time"
)

func TestJoin(t *testing.T) {
	dir := t.TempDir()
	conf, ca, err := Certs(dir, "localhost")
	if err != nil {
		t.Fatal(err)
	}
	_, again, err := Certs(dir, "localhost")
	if err != nil || !again.Equal(ca) {
		t.Fatal("the authority must stay the same after a restart", err)
	}
	ln, err := tls.Listen("tcp", "127.0.0.1:0", conf)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go http.Serve(ln, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write(ca.Raw) }))
	_, port, _ := net.SplitHostPort(ln.Addr().String())
	secret := NewSecret()
	code := Code(ca, secret)
	der, s, err := Join("localhost:"+port, code)
	if err != nil || s != secret || string(der) != string(ca.Raw) {
		t.Fatal(err, s)
	}
	_, other, _ := Certs(t.TempDir(), "localhost")
	if _, _, err := Join("localhost:"+port, Code(other, secret)); err == nil {
		t.Fatal("a server with another authority was accepted")
	}
	if _, _, err := Join("localhost:"+port, "ABCD"); err == nil {
		t.Fatal("short code accepted")
	}
}

func TestAuthorityIsLimitedToTheServer(t *testing.T) {
	dir := t.TempDir()
	_, ca, err := Certs(dir, "shop-pc")
	if err != nil {
		t.Fatal(err)
	}
	_, key, _ := load(dir, "ca")
	pool := x509.NewCertPool()
	pool.AddCert(ca)
	for name, want := range map[string]bool{"shop-pc": true, "bank.example.com": false} {
		var signer *ecdsa.PrivateKey = key
		c, _, err := issue(t.TempDir(), "x", &x509.Certificate{Subject: pkix.Name{CommonName: name}, NotAfter: time.Now().AddDate(0, 1, 0), DNSNames: []string{name},
			ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}, ca, signer)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := c.Verify(x509.VerifyOptions{Roots: pool, DNSName: name}); (err == nil) != want {
			t.Fatalf("%s: %v", name, err)
		}
	}
}

// Opens the mDNS port, so it runs only in Windows Sandbox (sandbox/lan.ps1).
func TestOneServerPerName(t *testing.T) {
	if os.Getenv("USERNAME") != "WDAGUtilityAccount" {
		t.Skip("only in Windows Sandbox")
	}
	h := NewHost()
	stop, err := Announce(h)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Announce(h); err == nil {
		t.Fatal("two servers with one name")
	}
	other, err := Announce(NewHost())
	if err != nil {
		t.Fatal(err)
	}
	other()
	stop()
	stop, err = Announce(h) // free again after the first one has gone
	if err != nil {
		t.Fatal(err)
	}
	stop()
}
